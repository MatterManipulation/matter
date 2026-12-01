import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, watch } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { processRecords } from "../src/home/processes.ts";
import { makeCommandBroker } from "../src/quark-host/command-broker.ts";
import { COMMAND_LIMIT } from "../src/quark-host/command-protocol.ts";
import { processesOf, wholeCharacters } from "../src/quark-host/processes.ts";
import { underRosetta } from "../src/rosetta.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { hostedHome } from "../src/testing/hosted-home.ts";
import { runQuark } from "../src/testing/index.ts";
import { Probe } from "./fixtures/processes/src/service.ts";
import { testHost, untilHost } from "./host-fixture.ts";

const folder = "tests/fixtures/processes";
it.live("a command pulls all stdout and stderr and preserves its nonzero exit", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    expect(
      yield* quark.call(Probe.run, {
        pty: false,
        code: "process.stdout.write('x'.repeat(300000)+'end');process.stderr.write('diagnostic');process.exitCode=7",
      }),
    ).toEqual({ stdout: `${"x".repeat(300000)}end`, stderr: "diagnostic", code: 7 });
  }),
);
it.live("a write reaches the command's stdin", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    expect(
      yield* quark.call(Probe.run, {
        pty: false,
        code: "process.stdin.once('data', data=>{process.stdout.write(data);process.exit(0)})",
        input: "hello🙂",
      }),
    ).toEqual({ stdout: "hello🙂", stderr: "", code: 0 });
  }),
);
it.live("closing a command's stdin lets it read to EOF and exit", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    expect(
      yield* quark.call(Probe.run, {
        pty: false,
        code: "let text='';process.stdin.on('data',d=>text+=d);process.stdin.on('end',()=>process.stdout.write(text+' EOF'))",
        input: "hello🙂",
        end: true,
      }),
    ).toEqual({ stdout: "hello🙂 EOF", stderr: "", code: 0 });
  }),
);
it.live("a PTY receives input and a resize and returns its output and exit", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    const result = yield* quark.call(Probe.run, {
      pty: true,
      code: "process.stdin.once('data',()=>{process.stdout.write('size:'+process.stdout.columns+'x'+process.stdout.rows);process.exitCode=6;process.stdin.pause()})",
      // Enter, as a terminal sends it: a Windows console ends a line only at "\r".
      input: "go\r",
      cols: 93,
    });
    expect(result.stdout).toContain("size:93x31");
    expect(result.code).toBe(6);
  }),
);
it.live("the command limit refuses another start with its broker code", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    expect(yield* quark.call(Probe.limit, { count: COMMAND_LIMIT })).toBe("COMMAND_BUSY");
  }),
);
it.live("ending a call's scope ends its command and PTY before answering", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    for (const pty of [false, true]) {
      const pid = yield* quark.call(Probe.scoped, { pty });
      expect(pid).toBeGreaterThan(0);
      expect(() => process.kill(pid, 0)).toThrow();
    }
  }),
);
it.live("a program that isn't there is its own reason; one that can't run is a failed start", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    const missing = yield* Effect.flip(quark.call(Probe.missing));
    expect(missing).toMatchObject({
      code: "PROCESS_FAILED",
      detail: { reason: "COMMAND_NOT_FOUND" },
    });
    expect(missing.message).toContain("matter-program-that-does-not-exist");
    expect(yield* Effect.flip(quark.call(Probe.unexecutable))).toMatchObject({
      code: "PROCESS_FAILED",
      detail: { reason: "COMMAND_START_FAILED" },
    });
  }),
);
it.effect("PTY input splits only between whole characters", () =>
  Effect.sync(() => {
    expect(wholeCharacters("aaaaaé漢🙂", 6)).toEqual(["aaaaa", "é漢", "🙂"]);
  }),
);

it.live("cancelling a call ends the program it acquired", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    const call = yield* Effect.forkScoped(quark.call(Probe.hold, { pty: false }));
    const { pid } = yield* quark.until(Probe.held, (state) => state.pid > 0);
    yield* Fiber.interrupt(call);
    // The fixture publishes this only after its program scope has closed.
    yield* quark.until(Probe.held, (state) => state.pid === 0);
    expect(() => process.kill(pid, 0)).toThrow();
  }),
);
it.live("restarting a quark ends its held program", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    const call = yield* Effect.forkScoped(
      quark.call(Probe.hold, { pty: false }).pipe(Effect.ignore),
    );
    const { pid } = yield* quark.until(Probe.held, (state) => state.pid > 0);
    yield* quark.restart;
    yield* Fiber.join(call);
    expect(() => process.kill(pid, 0)).toThrow();
  }),
);

for (const pty of [false, true])
  for (const change of ["off", "remove", "replace", "quit", "crash"] as const)
    it.live(`${change} ends a run-owned ${pty ? "PTY" : "command"} without a cleanup warning`, () =>
      Effect.gen(function* () {
        const home = yield* hostedHome({ folder });
        const host = yield* Effect.acquireRelease(
          Effect.sync(() => testHost(home.installed, home.home, { launch: home.launch })),
          (host) => Effect.promise(() => host.runtime.dispose()),
        );
        yield* Effect.promise(() => host.start());
        const run = host.state.quarks[0]?.run ?? 0;
        const pid = Number(
          yield* Effect.promise(() =>
            host.call("processes", { service: "processes.probe", member: "keep", input: { pty } }),
          ),
        );
        expect(pid).toBeGreaterThan(1);
        expect(alive(pid)).toBe(true);
        if (change === "crash") {
          yield* Effect.promise(() =>
            host.call("processes", { service: "processes.probe", member: "crash" }).catch(() => {}),
          );
          yield* Effect.promise(() =>
            untilHost(host, (state) => state.quarks[0]?.status === "failed"),
          );
        } else if (change !== "quit") {
          expect(
            yield* Effect.promise(() =>
              host.apply(
                change === "remove"
                  ? []
                  : [
                      {
                        ...home.quark,
                        ...(change === "off" ? { enabled: false } : { revision: "replacement" }),
                      },
                    ],
              ),
            ),
          ).toBe(true);
          expect(alive(pid)).toBe(false);
          if (change === "replace") {
            expect(host.state.quarks[0]?.status).toBe("ready");
            expect(host.state.quarks[0]?.run).not.toBe(run);
          }
        }
        yield* Effect.promise(() => host.dispose());
        expect(alive(pid)).toBe(false);
        expect(
          JSON.parse(
            yield* Effect.promise(() => readFile(join(home.home, "processes.json"), "utf8")),
          ),
        ).toEqual([]);
        const log = yield* Effect.promise(() =>
          readFile(join(home.home, "logs", "processes.quark.log"), "utf8").catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return "";
              throw error;
            },
          ),
        );
        expect(log).not.toContain("Matter couldn't end a command");
      }),
    );

/** The broker uses the same launchers and persistent process records as main. */
const brokerOf = () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "matter-processes-"))),
      (root) => removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    const broker = yield* Effect.acquireRelease(
      makeCommandBroker(
        { node: process.execPath, entry: resolve("artifacts/test/command-launcher.mjs") },
        processRecords(root),
        () => Effect.void,
      ),
      (broker) => Effect.ignore(broker.close),
    );
    return { root, broker };
  });
it.live("a command leader's exit ends descendants and removes their process record", () =>
  Effect.gen(function* () {
    const { root, broker } = yield* brokerOf();
    const command = randomUUID();
    yield* Effect.orDie(
      broker.receive({
        action: "start",
        command,
        file: process.execPath,
        args: [
          "-e",
          "const p=require('node:child_process').spawn(process.execPath,['-e',\"process.stdout.write(String(process.pid));setInterval(()=>{},1000)\"],{stdio:['pipe','pipe','ignore']});p.stdout.once('data',data=>{process.stdout.write(data);process.exitCode=4;p.unref();p.stdout.destroy();p.stdin.destroy()})",
        ],
        options: {},
      }),
    );
    const data = yield* Effect.orDie(broker.receive({ action: "read", command, pipe: "stdout" }));
    const pid = Number(Buffer.from(data ?? "", "base64").toString());
    expect(pid).toBeGreaterThan(1);
    expect(yield* Effect.orDie(broker.exited(command))).toEqual({
      kind: "exited",
      code: 4,
    });
    expect(alive(pid)).toBe(false);
    expect(
      JSON.parse(yield* Effect.promise(() => readFile(join(root, "processes.json"), "utf8"))),
    ).toEqual([]);
  }),
);
for (const pty of [false, true])
  it.live(`an unrecordable ${pty ? "PTY" : "command"} never runs its program`, () =>
    Effect.gen(function* () {
      const { root } = yield* brokerOf();
      const broker = yield* Effect.acquireRelease(
        makeCommandBroker(
          { node: process.execPath, entry: resolve("artifacts/test/command-launcher.mjs") },
          {
            track() {
              throw new Error("record refused");
            },
          },
          () => Effect.void,
        ),
        (broker) => Effect.ignore(broker.close),
      );
      const command = randomUUID();
      const common = {
        command,
        file: process.execPath,
        args: [
          "-e",
          `require('node:fs').writeFileSync(${JSON.stringify(join(root, "ran"))},'ran')`,
        ],
        options: { cwd: root },
      };
      const error = yield* Effect.flip(
        broker.receive(
          pty
            ? { ...common, action: "start-pty", size: { cols: 80, rows: 24 } }
            : { ...common, action: "start" },
        ),
      );
      expect(error).toMatchObject({ code: "COMMAND_NOT_CONTAINED" });
      expect(existsSync(join(root, "ran"))).toBe(false);
    }),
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

for (const pty of [false, true]) {
  it.live(
    `a ${pty ? "PTY" : "command"} receives cwd and env without inheriting Electron's node flag`,
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({ folder });
        const result = yield* quark.call(Probe.run, {
          pty,
          cwd: quark.dataDir,
          env: { MATTER_PROCESS_PROBE: "chosen" },
          code: "process.stdout.write(JSON.stringify([process.cwd(),process.env.MATTER_PROCESS_PROBE,process.env.ELECTRON_RUN_AS_NODE??null]))",
        });
        // The program reports its folder's real path, which a temporary
        // folder behind a link (macOS's /var) isn't.
        const [cwd, ...rest] = JSON.parse(result.stdout.trim());
        expect([realpathSync(cwd), ...rest]).toEqual([realpathSync(quark.dataDir), "chosen", null]);
      }),
  );
}
for (const leftover of [false, true]) {
  it.live.skipIf(process.platform === "win32" || underRosetta())(
    leftover
      ? "a PTY ends the jobs its program left behind"
      : "ending a PTY ends every job in its session",
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({ folder });
        const printed = yield* quark.call(Probe.session, { leftover });
        const pids = [...printed.matchAll(/(?:job|deaf):(\d+)/g)].map((match) => Number(match[1]));
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const pid of pids)
              if (pid > 1)
                try {
                  process.kill(pid, "SIGKILL");
                } catch {
                  /* ended */
                }
          }),
        );
        expect(pids).toHaveLength(2);
        for (const pid of pids) expect(alive(pid)).toBe(false);
      }),
  );
}

for (const pty of [false, true]) {
  it.live(`a crashing quark takes its held ${pty ? "PTY" : "command"} with it`, () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder });
      const call = yield* Effect.forkScoped(quark.call(Probe.hold, { pty }).pipe(Effect.ignore));
      const { pid } = yield* quark.until(Probe.held, (state) => state.pid > 0);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (pid > 1)
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              /* ended */
            }
        }),
      );
      const records = join(dirname(dirname(quark.dataDir)), "processes.json");
      let watcher: ReturnType<typeof watch>;
      yield* Effect.addFinalizer(() => Effect.sync(() => watcher?.close()));
      const ended = new Promise<void>((resolve) => {
        watcher = watch(dirname(records), () => {
          if (JSON.parse(readFileSync(records, "utf8")).length === 0) {
            watcher.close();
            resolve();
          }
        });
      });
      expect(yield* quark.call(Probe.crash).pipe(Effect.flip)).toMatchObject({
        code: "QUARK_NOT_RUNNING",
      });
      yield* Fiber.join(call);
      yield* Effect.promise(() => ended);
      expect(alive(pid)).toBe(false);
    }),
  );
}

it.live("a program the quark starts directly does not inherit ELECTRON_RUN_AS_NODE", () =>
  Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const previous = process.env.ELECTRON_RUN_AS_NODE;
        process.env.ELECTRON_RUN_AS_NODE = "1";
        return previous;
      }),
      (previous) =>
        Effect.sync(() => {
          if (previous === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
          else process.env.ELECTRON_RUN_AS_NODE = previous;
        }),
    );
    const quark = yield* runQuark({ folder });
    expect(yield* quark.call(Probe.inherited)).toBe("absent");
  }),
);

it.effect("an end Matter couldn't verify fails coded even while its exit is awaited", () =>
  Effect.gen(function* () {
    const { root } = yield* brokerOf();
    // Its record can't be dropped, as processes.json says when it can't be written.
    const broker = yield* Effect.acquireRelease(
      makeCommandBroker(
        { node: process.execPath, entry: resolve("artifacts/test/command-launcher.mjs") },
        {
          track: () => () => {
            throw matterFailureOf({
              code: "HOME_FILE_WRITE_FAILED",
              message: "processes.json couldn't be saved",
            });
          },
        },
        () => Effect.void,
      ),
      (broker) => Effect.ignore(broker.close),
    );
    const command = randomUUID();
    yield* Effect.orDie(
      broker.receive({
        action: "start",
        command,
        file: process.execPath,
        args: ["-e", "process.stdin.resume()"],
        options: { cwd: root },
      }),
    );
    const exited = yield* Effect.forkScoped(Effect.flip(broker.exited(command)));
    const stopped = yield* Effect.forkScoped(
      broker.receive({ action: "end", command }).pipe(Effect.timeout("1 second")),
    );
    // The exit answer proves the real group is gone; the clock bounds only
    // the stop's completion after its failed record write.
    expect(yield* Fiber.join(exited)).toMatchObject({ code: "HOME_FILE_WRITE_FAILED" });
    yield* TestClock.adjust("1 second");
    expect(yield* Effect.flip(Fiber.join(stopped))).toMatchObject({
      code: "HOME_FILE_WRITE_FAILED",
    });
  }),
);

it.effect("a quark's stop of a command fails PROCESS_FAILED with main's reason", () =>
  Effect.gen(function* () {
    const native = {
      Command: ({ request }: { request: { action: string } }) =>
        request.action === "start"
          ? Effect.succeed({ value: "4242" })
          : request.action === "end"
            ? Effect.fail({ code: "COMMAND_NOT_ENDED", message: "It may still run." })
            : Effect.succeed({ value: null }),
      CommandExit: () => Effect.never,
    } as unknown as Parameters<typeof processesOf>[0];
    const command = yield* processesOf(native).command(process.execPath, []);
    expect(command.pid).toBe(4242);
    expect(yield* Effect.flip(command.stop)).toMatchObject({
      code: "PROCESS_FAILED",
      reason: "COMMAND_NOT_ENDED",
    });
  }).pipe(Effect.scoped),
);
