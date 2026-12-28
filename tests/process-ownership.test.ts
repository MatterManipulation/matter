import { fork, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { build } from "esbuild";
import type * as NodePty from "node-pty";
import { processRecords } from "../src/home/processes.ts";
import { endSession, groupLeader, groupOf } from "../src/process-group.ts";
import { PTY_OUTPUT_WINDOW, type PtyHostMessage } from "../src/quark-host/command-protocol.ts";
import { type OwnedPty, startPty } from "../src/quark-host/owned-pty.ts";
import { underRosetta } from "../src/rosetta.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";

const posix = process.platform !== "win32";
const root = () =>
  Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "matter-ownership-"))),
    (folder) => removeTree(folder).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
  );
function alive(pid: number) {
  if (process.platform === "linux") {
    try {
      if (readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)?.startsWith("Z "))
        return false;
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
it.live.skipIf(!posix || underRosetta())(
  "the next start reaps a dead Matter's session and its separate job groups",
  () =>
    Effect.gen(function* () {
      const home = yield* root();
      const pty = createRequire(import.meta.url)("node-pty") as typeof NodePty;
      const shell = yield* Effect.acquireRelease(
        Effect.sync(() =>
          pty.spawn(
            "/bin/sh",
            [
              "-c",
              "set -m; sleep 1000 & echo job:$!; (trap '' HUP; exec sleep 1001) & echo deaf:$!; echo ready; wait",
            ],
            { cwd: home },
          ),
        ),
        (shell) =>
          Effect.sync(() => {
            try {
              shell.kill("SIGKILL");
            } catch {
              /* ended */
            }
          }),
      );
      const printed = yield* Effect.promise(
        () =>
          new Promise<string>((resolve) => {
            let text = "";
            const listener = shell.onData((chunk) => {
              text += chunk;
              if (text.includes("ready")) {
                listener.dispose();
                resolve(text);
              }
            });
          }),
      );
      const jobs = [...printed.matchAll(/(?:job|deaf):(\d+)/g)].map((m) => Number(m[1]));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const pid of jobs)
            if (pid > 1)
              try {
                process.kill(pid, "SIGKILL");
              } catch {
                /* ended */
              }
        }),
      );
      expect(jobs).toHaveLength(2);
      expect(jobs.every(alive)).toBe(true);
      processRecords(home).track(shell.pid, "session");
      expect(yield* Effect.promise(() => processRecords(home).reap())).toEqual([]);
      expect([shell.pid, ...jobs].some(alive)).toBe(false);
      expect(
        JSON.parse(yield* Effect.promise(() => readFile(join(home, "processes.json"), "utf8"))),
      ).toEqual([]);
    }),
);
it.live.skipIf(!posix)("a stop during PTY recording never releases its program", () =>
  Effect.gen(function* () {
    const home = yield* root();
    const marker = join(home, "ran");
    let leader = 0;
    const records = processRecords(home);
    const run = Effect.runForkWith(yield* Effect.context<never>());
    const pty: OwnedPty = yield* Effect.acquireRelease(
      startPty(
        { node: process.execPath, entry: resolve("artifacts/test/pty-host.mjs") },
        {
          action: "start-pty",
          command: "gate",
          file: process.execPath,
          args: [
            "-e",
            `require('node:fs').writeFileSync(${JSON.stringify(marker)},'ran');process.stdin.resume()`,
          ],
          options: { cwd: home },
          size: { cols: 80, rows: 24 },
        },
        {
          track(pid, ends) {
            const forget = records.track(pid, ends);
            if (ends === "session") {
              leader = pid;
              // A stop asked as the session is recorded.
              run(Effect.ignore(pty.end));
            }
            return forget;
          },
        },
      ),
      (pty) => Effect.ignore(pty.end),
    );
    expect(yield* Effect.flip(pty.started)).toBeDefined();
    yield* Effect.ignore(pty.end);
    expect(leader).toBeGreaterThan(1);
    expect(alive(leader)).toBe(false);
    expect(existsSync(marker)).toBe(false);
  }),
);
it.live.skipIf(!posix)("a command's whole tree ends when its Matter dies outright", () =>
  Effect.gen(function* () {
    const home = yield* root();
    const sockets: Socket[] = [];
    const pids: number[] = [];
    let ready!: () => void;
    const connected = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const server = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const server = createServer((socket) => {
          sockets.push(socket);
          socket.once("data", (data) => {
            pids.push(Number(data.toString().trim()));
            if (pids.length === 2) ready();
          });
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        return server;
      }),
      (server) =>
        Effect.promise(async () => {
          for (const socket of sockets) socket.destroy();
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No TCP address");
    const entry = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const entry = resolve(`artifacts/test/process-owner-${randomUUID()}.mjs`);
        await build({
          entryPoints: [resolve("tests/fixtures/process-owner.ts")],
          outfile: entry,
          bundle: true,
          platform: "node",
          format: "esm",
          packages: "external",
        });
        return entry;
      }),
      (entry) => Effect.promise(() => rm(entry, { force: true })),
    );
    const owner = yield* Effect.acquireRelease(
      Effect.sync(() =>
        spawn(process.execPath, [entry, home, String(address.port)], { stdio: "inherit" }),
      ),
      (owner) =>
        Effect.sync(() => {
          owner.kill("SIGKILL");
          for (const pid of pids) {
            if (pid > 1)
              try {
                process.kill(pid, "SIGKILL");
              } catch {
                /* ended */
              }
          }
        }),
    );
    yield* Effect.promise(() => connected);
    expect(pids.every(alive)).toBe(true);
    const closed = Promise.all(sockets.map((socket) => once(socket, "close")));
    owner.kill("SIGKILL");
    yield* Effect.promise(() => closed);
    // These programs keep their sockets open for their whole lives. Socket EOF
    // observes their death without racing the OS removal of their PID entries.
    expect(sockets.every((socket) => socket.closed)).toBe(true);
  }),
);

const terminal = (home: string, code: string) =>
  Effect.acquireRelease(
    startPty(
      { node: process.execPath, entry: resolve("artifacts/test/pty-host.mjs") },
      {
        action: "start-pty",
        command: "io",
        file: process.execPath,
        args: ["-e", code],
        options: { cwd: home },
        size: { cols: 80, rows: 24 },
      },
      processRecords(home),
    ),
    (pty) => Effect.ignore(pty.end),
  );
it.live.skipIf(!posix)("a terminal whose program ignores the hang-up closes, and is gone", () =>
  Effect.gen(function* () {
    const home = yield* root();
    const pty = yield* terminal(
      home,
      `process.on('SIGHUP',()=>{});setInterval(()=>{},1000);process.stdout.write(String(process.pid))`,
    );
    yield* pty.started;
    const pid = Number(Buffer.from((yield* pty.read) ?? "", "base64").toString());
    expect(alive(pid)).toBe(true);
    yield* pty.end;
    expect(alive(pid)).toBe(false);
  }),
);
it.live("a second PTY write is PTY_BUSY while the first waits", () =>
  Effect.gen(function* () {
    const home = yield* root();
    const pty = yield* terminal(
      home,
      "process.stdin.setRawMode(true);process.stdout.write('ready');process.on('SIGINT',()=>{});setInterval(()=>{},1000)",
    );
    yield* pty.started;
    yield* pty.read;
    // A write holds its place before it sends anything to the helper.
    const first = yield* Effect.forkScoped(Effect.flip(pty.write("a".repeat(2 * 1024 * 1024))));
    yield* Effect.yieldNow;
    const second = yield* Effect.flip(pty.write("b"));
    expect(second).toMatchObject({ code: "PTY_BUSY" });
    yield* Effect.ignore(pty.end);
    expect(yield* Fiber.join(first)).toMatchObject({ code: "PTY_CLOSED" });
  }),
);
it.live("unread PTY output stays bounded until the consumer acknowledges it", () =>
  Effect.gen(function* () {
    const home = yield* root();
    let session: number | undefined;
    const { helper } = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const helper = fork(resolve("artifacts/test/pty-host.mjs"), {
          ...groupLeader,
          stdio: ["ignore", "ignore", "inherit", "ipc"],
          execArgv: [],
        });
        return { helper, group: groupOf(helper) };
      }),
      ({ helper, group }) =>
        Effect.promise(async () => {
          // Windows has no session to end: the helper's job holds the program.
          if (session !== undefined && process.platform !== "win32") await endSession(session);
          const exited =
            helper.exitCode === null && helper.signalCode === null
              ? once(helper, "exit")
              : Promise.resolve();
          await group.kill();
          await exited;
        }),
    );
    let pending = 0;
    let maximum = 0;
    let checking = false;
    let printed = "";
    yield* Effect.promise(
      () =>
        new Promise<void>((resolve, reject) => {
          helper.on("error", reject);
          helper.on("message", (message: PtyHostMessage) => {
            switch (message.type) {
              case "ready":
                helper.send({
                  type: "go",
                  file: process.execPath,
                  args: [
                    "-e",
                    "process.stdout._handle.setBlocking(false);process.stdin.setRawMode(true);process.stdin.on('data',()=>{});process.stdout.write('y'.repeat(8*1024*1024)+'done',()=>process.stdin.pause())",
                  ],
                  options: { cwd: home },
                  size: { cols: 80, rows: 24 },
                });
                break;
              case "started":
                session = message.pid;
                helper.send({ type: "release" });
                break;
              case "output": {
                const data = Buffer.from(message.data, "base64");
                pending += data.length;
                maximum = Math.max(maximum, pending);
                printed += data.toString();
                if (pending >= PTY_OUTPUT_WINDOW && !checking) {
                  checking = true;
                  // Let the helper answer another request before acknowledging output.
                  helper.send({ type: "input", data: "check" });
                }
                break;
              }
              case "written":
                helper.send({ type: "ack", bytes: pending });
                pending = 0;
                checking = false;
                break;
              case "exited":
                resolve();
                break;
              case "failed":
                reject(new Error(message.message));
                break;
            }
          });
        }),
    );
    expect(printed).toContain("done");
    expect(maximum).toBeGreaterThanOrEqual(PTY_OUTPUT_WINDOW);
    // node-pty may deliver one final read after pause, at most 64 KiB.
    expect(maximum).toBeLessThanOrEqual(PTY_OUTPUT_WINDOW + 65536);
  }),
);
