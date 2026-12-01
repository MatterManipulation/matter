import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { afterEach, expect, vi } from "vitest";
import type { Launched } from "../src/agent/drivers/engine.ts";
import { EngineLauncher } from "../src/agent/drivers/engine.ts";
import { engineLauncherLayer } from "../src/agent/engine-process.ts";
import * as tree from "../src/agent/process-tree.ts";
import * as processes from "../src/home/processes.ts";
import { waitForExit } from "../src/process-exit.ts";
import * as groups from "../src/process-group.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { isSignallable } from "./pids.ts";

const started: number[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const pid of started.splice(0).filter(isSignallable))
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* Ended already. */
    }
});
const ended = (pid: number) => {
  try {
    return execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .startsWith("Z");
  } catch {
    return true;
  }
};
function records() {
  const owned: (tree.ProcessIdentity & { group: boolean })[] = [];
  const released: tree.ProcessIdentity[] = [];
  return {
    owned,
    released,
    launcher: {
      launch: (launch: import("../src/agent/drivers/engine.ts").Launch) =>
        EngineLauncher.use((service) => service.launch(launch)).pipe(
          Effect.provide(
            engineLauncherLayer({
              owned: (identity, group) => {
                owned.push({ ...identity, group });
                started.push(identity.pid);
              },
              released: (identities) => {
                expect(identities.every((identity) => ended(identity.pid))).toBe(true);
                released.push(...identities);
              },
            }),
          ),
        ),
    },
  };
}
const lines = Effect.fn("Test.lines")(function* (engine: Launched) {
  const queue = yield* Queue.unbounded<string>();
  yield* engine.output.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) => Queue.offer(queue, line)),
    Effect.forkScoped,
  );
  return Queue.take(queue);
});
const launch = {
  command: process.execPath,
  args: [resolve("tests/fixtures/detaching-engine.mjs")],
  env: Object.fromEntries(
    Object.entries(process.env).filter((pair): pair is [string, string] => pair[1] !== undefined),
  ),
  cwd: process.cwd(),
};

it.live.skipIf(process.platform === "win32")(
  "scope cleanup ends recorded escapees and their later descendants",
  () =>
    Effect.gen(function* () {
      const registry = records();
      const scope = yield* Scope.fork(yield* Effect.scope);
      const engine = yield* registry.launcher.launch(launch).pipe(Scope.provide(scope));
      const line = yield* lines(engine);
      const worker = Number(yield* line);
      started.push(worker);
      yield* engine.track;
      expect(registry.owned.some((record) => record.pid === worker && !record.group)).toBe(true);
      process.kill(worker, "SIGUSR2");
      const server = Number(yield* line);
      started.push(server);
      const leader = registry.owned[0];
      if (!leader) throw new Error("The launcher did not record its leader");
      process.kill(leader.pid, "SIGKILL");
      expect(yield* engine.exited).toEqual({ code: null, signal: "SIGKILL" });
      yield* Scope.close(scope, Exit.void);
      expect(ended(worker)).toBe(true);
      expect(ended(server)).toBe(true);
      expect(registry.released.map((record) => record.pid)).toEqual(
        registry.owned.map((record) => record.pid),
      );
    }),
);

it.live.skipIf(process.platform === "win32")(
  "main's recorded cleanup ends what workers started after the last look",
  () =>
    Effect.gen(function* () {
      const registry = records();
      const engine = yield* registry.launcher.launch(launch);
      const line = yield* lines(engine);
      const worker = Number(yield* line);
      started.push(worker);
      yield* engine.track;
      process.kill(worker, "SIGUSR2");
      const server = Number(yield* line);
      started.push(server);
      yield* Effect.promise(() => tree.endRecorded(registry.owned, 0));
      for (const pid of [...registry.owned.map((record) => record.pid), server]) {
        yield* Effect.promise(() => waitForExit(`test process ${pid}`, () => ended(pid)));
        expect(ended(pid)).toBe(true);
      }
    }),
);

it.live("a missing executable fails without recording or leaving a process", () =>
  Effect.gen(function* () {
    const registry = records();
    const failure = yield* registry.launcher
      .launch({ ...launch, command: resolve("missing-engine") })
      .pipe(Effect.flip);
    expect(failure._tag).toBe("ENGINE_START_FAILED");
    expect(failure.detail?.report).toContain("it couldn't start:");
    expect(registry.owned).toEqual([]);
    expect(registry.released).toEqual([]);
  }),
);

it.live.skipIf(process.platform === "win32")(
  "overlapping looks include a walk begun after the concurrent request",
  () =>
    Effect.gen(function* () {
      const registry = records();
      const engine = yield* registry.launcher.launch(launch);
      const line = yield* lines(engine);
      const worker = Number(yield* line);
      started.push(worker);
      const entered = yield* Deferred.make<void>();
      let unblock!: () => void;
      const gate = new Promise<void>((resolve) => {
        unblock = resolve;
      });
      const original = tree.descendantsOf;
      let first = true;
      let active = 0;
      vi.spyOn(tree, "descendantsOf").mockImplementation(async (leader) => {
        expect(active++).toBe(0);
        try {
          if (first) {
            first = false;
            Deferred.doneUnsafe(entered, Exit.void);
            await gate;
            return [];
          }
          return await original(leader);
        } finally {
          active--;
        }
      });
      const initial = yield* engine.track.pipe(Effect.forkScoped);
      yield* Deferred.await(entered);
      const concurrent = yield* engine.track.pipe(Effect.forkScoped({ startImmediately: true }));
      unblock();
      yield* Fiber.join(initial);
      yield* Fiber.join(concurrent);
      expect(registry.owned.filter((record) => record.pid === worker)).toHaveLength(1);
    }),
);

it.live("stdout and stdin preserve bytes and drop Electron's Node mode", () =>
  Effect.gen(function* () {
    const registry = records();
    const engine = yield* registry.launcher.launch({
      ...launch,
      args: [
        "-e",
        "process.stdout.write(String(process.env.ELECTRON_RUN_AS_NODE)+'\\n');process.stdin.pipe(process.stdout)",
      ],
      env: { ...launch.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    const line = yield* lines(engine);
    expect(yield* line).toBe("undefined");
    yield* engine.write("hello\n");
    expect(yield* line).toBe("hello");
  }),
);

it.live("an unreadable identity fails launch only after ending the group", () =>
  Effect.gen(function* () {
    const registry = records();
    let pid: number | undefined;
    vi.spyOn(processes, "startTime").mockImplementation(async (found) => {
      pid = found;
      started.push(found);
      return undefined;
    });
    const failure = yield* registry.launcher
      .launch({ ...launch, args: ["-e", "setInterval(() => {}, 1 << 30)"] })
      .pipe(Effect.flip);
    expect(failure._tag).toBe("ENGINE_START_FAILED");
    expect(failure.detail?.report).toBe("Matter couldn't record its process");
    expect(pid).toBeDefined();
    if (pid === undefined) throw new Error("No process was started");
    expect(ended(pid)).toBe(true);
    expect(registry.owned).toEqual([]);
  }),
);

it.live.skipIf(process.platform === "win32")(
  "write waits for a full pipe and drops bytes after close",
  () =>
    Effect.gen(function* () {
      const registry = records();
      const scope = yield* Scope.fork(yield* Effect.scope);
      const size = 8 * 1024 * 1024;
      const engine = yield* registry.launcher
        .launch({
          ...launch,
          args: [
            "-e",
            `
      process.on('SIGUSR2', () => {
        let size = 0;
        process.stdin.on('data', chunk => {
          size += chunk.length;
          if (size === ${size}) process.stdout.write(String(size)+'\\n');
        });
      });
      process.stdout.write('ready\\n');
      setInterval(() => {}, 1 << 30);
    `,
          ],
        })
        .pipe(Scope.provide(scope));
      const line = yield* lines(engine);
      expect(yield* line).toBe("ready");
      const writer = yield* engine
        .write(new Uint8Array(size))
        .pipe(Effect.forkScoped({ startImmediately: true }));
      expect(writer.pollUnsafe()).toBeUndefined();
      const leader = registry.owned[0];
      if (!leader) throw new Error("No engine leader");
      process.kill(leader.pid, "SIGUSR2");
      yield* Fiber.join(writer);
      expect(yield* line).toBe(String(size));
      yield* Scope.close(scope, Exit.void);
      yield* engine.write("closed");
    }),
);

it.live("an engine's containment failure keeps its diagnosis in the start report", () =>
  Effect.gen(function* () {
    const failure = matterFailureOf({
      code: "PROCESS_NOT_CONTAINED",
      message: "Matter couldn't keep the program under its control.",
      agentGuidance: "Restart Matter. Job assignment refused: EACCES.",
    });
    vi.spyOn(groups, "groupOf").mockImplementation((child) => {
      if (child.pid) started.push(child.pid);
      throw failure;
    });
    const registry = records();
    const refused = yield* Effect.flip(
      registry.launcher.launch({
        ...launch,
        args: ["-e", "setInterval(() => {}, 1000)"],
      }),
    );
    expect(refused.detail?.report).toContain("Job assignment refused: EACCES.");
  }),
);
