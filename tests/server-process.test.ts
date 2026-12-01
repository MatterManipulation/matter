// The server's program as the shell and a terminal start it: the built
// entry, on Node, with a home of its own. It waits on events alone: a
// message, a line, an exit, a file written.
import { type ChildProcess, fork, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest";
import { serverProgram } from "../scripts/build-steps.mjs";
import { deskClient } from "../src/contract/desk-client.ts";
import type { ServerSaid } from "../src/contract/server.ts";
import { holdSocket } from "../src/contract/start.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { startHome } from "../src/home/home-format.ts";
import { holdHome } from "../src/home/home-lock.ts";
import { compileCacheOf } from "../src/home/home-path.ts";
import { isRecorded, seen } from "../src/home/processes.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { STOP_BOUND, withinBound } from "../src/server/server-start.ts";
import { forkServer } from "../src/shell/server-child.ts";
import { fakeDesk } from "./desk-link-fake.ts";
import { fixture } from "./fixture.ts";
import { testStart, written } from "./main-owners.ts";
import { tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** The version of the release these tests' Matter is. */
const RELEASE = "2026.01.02.03";

/** Matter's own folder for these tests, with the program built in it as
 * `pnpm build` builds it: the tests' quark process, the themes, a version. */
const root = resolve("artifacts", `server-process-${randomUUID()}`);
const entry = join(root, "dist", "desktop", "server-process.mjs");
beforeAll(async () => {
  await mkdir(join(root, "dist"), { recursive: true });
  await symlink(resolve("src/themes"), join(root, "dist", "themes"));
  await symlink(resolve("artifacts/test"), join(root, "dist", "quark-host"));
  // As `pnpm package` stamps a release's.
  await writeFile(join(root, "package.json"), JSON.stringify({ version: RELEASE }));
  await build({
    ...serverProgram(entry, {
      __MATTER_BUILD__: JSON.stringify(__MATTER_BUILD__),
      __MATTER_RUNTIME__: JSON.stringify(__MATTER_RUNTIME__),
      __MATTER_TEST_SITE__: JSON.stringify(""),
    }),
    sourcemap: false,
    logLevel: "silent",
  });
});
afterAll(() =>
  Effect.runPromise(
    removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
  ),
);

/** A process this test started, ended by its own PID if the test left it running. */
function owned<C extends ChildProcess>(child: C) {
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  const output: string[] = [];
  child.stdout?.setEncoding("utf8").on("data", (text: string) => output.push(text));
  child.stderr?.setEncoding("utf8").on("data", (text: string) => output.push(text));
  return { child, output, exited: once(child, "exit") as Promise<[number | null, string | null]> };
}

/** The program as the shell forks it, its values its one argument. */
function forked(args: string[]) {
  const started = owned(
    fork(entry, args, { execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"] }),
  );
  return { ...started, said: once(started.child, "message").then(([said]) => said as ServerSaid) };
}

const valuesOf = (home: string) => JSON.stringify(testStart(home, root));

test("forked with its values, it answers listening, its desk connects with the ticket and gets its snapshot, and the channel's close stops it", async () => {
  const home = await tempFolder("program-home");
  const server = forked([valuesOf(home)]);
  const said = await server.said;
  if (said.type !== "listening") throw new Error(`It said ${JSON.stringify(said)}`);

  const scope = Effect.runSync(Scope.make());
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const desk = holdSocket(`ws://127.0.0.1:${said.port}/?ticket=${said.deskTicket}`);
  const client = await Effect.runPromise(Scope.provide(deskClient(desk), scope));
  // Done once the desk has answered the server's first frame, its snapshot.
  await Effect.runPromise(Scope.provide(client.serve(fakeDesk([])), scope));

  server.child.disconnect();
  expect(await server.exited).toEqual([0, null]);
  expect(server.output.join("")).not.toContain(said.secret);
});

/** The files in a compile cache, each with when it was last written. */
async function cacheFiles(cache: string) {
  const files = new Map<string, number>();
  for (const file of await readdir(cache, { recursive: true, withFileTypes: true }))
    if (file.isFile()) {
      const path = join(file.parentPath, file.name);
      files.set(path, (await stat(path)).mtimeMs);
    }
  return files;
}

test("forked by the shell, it keeps what Node compiled in its home's cache, and the next start reads it", async () => {
  const home = await tempFolder("program-cache");
  // Claimed as the shell claims it before the fork: Node makes the cache's
  // folder in the home as the process starts, before the server opens it.
  startHome(home);
  const startAndStop = async () => {
    const server = forkServer({ entry, node: process.execPath, values: testStart(home, root) });
    await Effect.runPromise(server.listening);
    expect((await Effect.runPromise(server.stop)).inOrder).toBe(true);
  };
  await startAndStop();
  const written = await cacheFiles(compileCacheOf(home));
  expect(written.size).toBeGreaterThan(0);
  await startAndStop();
  // Node writes again only what it compiled afresh: nothing, when the start
  // read every entry it had.
  expect(await cacheFiles(compileCacheOf(home))).toEqual(written);
});

test("forked with values its schema refuses, it answers failed with the coded problem and exits 1", async () => {
  const home = await tempFolder("program-unfit");
  const server = forked([JSON.stringify({ ...testStart(home, root), locale: 7 })]);
  expect(await server.said).toMatchObject({
    type: "failed",
    problem: { code: "SERVER_START_UNREADABLE" },
  });
  expect(await server.exited).toEqual([1, null]);
});

test("forked on a home another Matter holds, it waits for the lock, then answers failed HOME_IN_USE and exits 1", async () => {
  const home = await tempFolder("program-held");
  // Held, as another Matter holds it, by an earlier start of this program.
  const first = forked([valuesOf(home)]);
  expect((await first.said).type).toBe("listening");
  const second = forked([valuesOf(home)]);
  expect(await second.said).toMatchObject({
    type: "failed",
    problem: { code: "HOME_IN_USE", message: "Matter already runs on this home." },
  });
  expect(await second.exited).toEqual([1, null]);
  first.child.disconnect();
  await first.exited;
});

test("its shell killed, the server stops in order within its bound, its quark's process with it, and the next start opens the home", async () => {
  const folder = await tempFolder("program-orphan");
  const journal = join(folder, "journal.txt");
  const { home } = await fixture(folder, {
    marker: "orphan",
    journal: true,
    journalAt: journal,
    thisRuntime: true,
  });
  const shell = owned(
    fork(resolve("tests/fixtures/server-parent.mjs"), [entry, valuesOf(home)], {
      execArgv: [],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    }),
  );
  const said = (await once(shell.child, "message"))[0] as ServerSaid & { pid: number };
  expect(said.type).toBe("listening");
  onTestFinished(() => {
    // The server, by the PID its shell said, if the test left it running.
    try {
      process.kill(said.pid, "SIGKILL");
    } catch {
      // Ended.
    }
  });
  await written(journal, "start orphan");
  const running: { pid: number; started: string }[] = JSON.parse(
    await readFile(join(home, "processes.json"), "utf8"),
  );
  expect(running).toHaveLength(1);

  shell.child.kill("SIGKILL");
  // Its stdout and stderr close once the server, which holds them too, has exited.
  await once(shell.child, "close");
  if (process.platform !== "win32") {
    for (const record of running) expect(isRecorded(record, await seen(record.pid))).toBe(false);
    expect((await readFile(journal, "utf8")).split("\n")).toContain("stop orphan");
    expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);
  }
  const next = forked([valuesOf(home)]);
  expect((await next.said).type).toBe("listening");
  // On Windows the shell's job ends the server with it, which lets go of its
  // quark's job as it exits, after its streams close; else the next start ends it.
  for (const record of running) expect(isRecorded(record, await seen(record.pid))).toBe(false);
  next.child.disconnect();
  expect(await next.exited).toEqual([0, null]);
});

// A signal on Windows ends a process unasked.
test.skipIf(process.platform === "win32")(
  "from a terminal it starts from defaults, prints its line and how devices reach it, and SIGTERM stops it in order",
  async () => {
    const folder = await tempFolder("program-terminal");
    const journal = join(folder, "journal.txt");
    const { home } = await fixture(folder, {
      marker: "terminal",
      journal: true,
      journalAt: journal,
      thisRuntime: true,
    });
    // Signed in, with nothing served yet.
    await tailscaleIn(home);
    const server = owned(
      spawn(process.execPath, [entry], {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, MATTER_HOME: home },
      }),
    );
    const [line, serve] = await new Promise<string[]>((resolve) => {
      let text = "";
      server.child.stdout?.on("data", (chunk: string) => {
        text += chunk;
        const lines = text.split("\n");
        if (lines.length > 2) resolve(lines);
      });
    });
    expect(line).toBe(
      `Matter ${RELEASE} runs on ${home}. Agents reach it with ${join(home, "bin", "matter")} mcp. Ctrl-C stops it.`,
    );
    // No window shows Settings → Remote access here: what it would show is printed,
    // for the port this run keeps; into a pipe, nothing about Enter.
    const kept = JSON.parse(await readFile(join(home, "door.json"), "utf8"));
    expect(kept).toEqual({ door: expect.any(Number) });
    expect(serve).toBe(
      `Run this so your devices can reach Matter: tailscale serve --bg --https=${ADDRESS_PORT} http://127.0.0.1:${kept.door}`,
    );
    // Read from the home's own `tailscale`, never the machine's.
    expect(
      (await readFile(join(home, "bin", "tailscale.asked"), "utf8")).split("\n").sort(),
    ).toEqual(["", "serve status --json", "status --json"]);
    await written(journal, "start terminal");
    server.child.kill("SIGTERM");
    expect(await server.exited).toEqual([0, null]);
    expect((await readFile(journal, "utf8")).split("\n")).toContain("stop terminal");
    expect(JSON.parse(await readFile(join(home, "processes.json"), "utf8"))).toEqual([]);
  },
);

it.effect("a stop that stalls ends at the bound, and one that settles says so", () =>
  Effect.gen(function* () {
    const stalled = yield* Effect.forkChild(withinBound(Effect.never));
    yield* TestClock.adjust(Duration.subtract(STOP_BOUND, Duration.millis(1)));
    expect(stalled.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust(Duration.millis(1));
    expect(yield* Fiber.join(stalled)).toBe(false);
    expect(yield* withinBound(Effect.void)).toBe(true);
  }),
);

test("a start waits on the home's lock: a lock let go under two seconds later is taken", async () => {
  const home = await tempFolder("lock-wait");
  const holder = owned(
    fork(resolve("tests/fixtures/home-lock-holder.mjs"), [home], {
      execArgv: [],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    }),
  );
  await once(holder.child, "message");
  holder.child.send(500);
  const scope = Effect.runSync(Scope.make());
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  // Held by the other process as this asks: SQLite waits until it lets go.
  await Effect.runPromise(Scope.provide(holdHome(home), scope));
  await holder.exited;
});
