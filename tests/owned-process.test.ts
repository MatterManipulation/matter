import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Logger from "effect/Logger";
import { vi } from "vitest";
import { processRecords } from "../src/home/processes.ts";
import { ledgerOf, ownProcess, ProcessLedger } from "../src/owned-process.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { isSignallable, pidIn, pidOf } from "./pids.ts";
import { tempFolder } from "./temp-folder.ts";

/** A /proc/<pid>/stat Linux refuses to read, as a hardened /proc does. */
const refusedStat = vi.hoisted(() => ({ pid: 0 }));
const stopFailure = vi.hoisted(() => ({ error: undefined as Error | undefined }));
vi.mock("../src/process-group.ts", async (actual) => {
  const original = await actual<typeof import("../src/process-group.ts")>();
  return {
    ...original,
    groupOf: (child: Parameters<typeof original.groupOf>[0]) =>
      stopFailure.error
        ? {
            kill: async () => {
              throw stopFailure.error;
            },
            release: () => {},
          }
        : original.groupOf(child),
  };
});
vi.mock("node:fs", async (actual) => {
  const fs = await actual<typeof import("node:fs")>();
  return {
    ...fs,
    readFileSync: ((path: string, ...rest: never[]) => {
      if (refusedStat.pid && path === `/proc/${refusedStat.pid}/stat`)
        throw Object.assign(new Error(`EACCES: permission denied, open '${path}'`), {
          code: "EACCES",
        });
      return (fs.readFileSync as (...args: unknown[]) => unknown)(path, ...rest);
    }) as typeof fs.readFileSync,
  };
});

/** Signal 0 only asks whether the process exists. */
function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
const left: number[] = [];
const endLeft = () => {
  for (const pid of left.splice(0).filter(isSignallable))
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Ended by the test.
    }
};

// Detached on Windows, where Node ends the children it started when it
// exits; a browser a tool opened outlives it, as this member then does.
const member = `require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: process.platform === "win32" })`;

/** A leader that starts a member and prints the member's ID, then exits or lives on. */
const leading = (exits: boolean) =>
  Effect.gen(function* () {
    const owned = yield* ownProcess((leader) =>
      spawn(
        process.execPath,
        [
          "-e",
          `const member = ${member};
           process.stdout.write(String(member.pid), () => ${exits ? "process.exit()" : "setInterval(() => {}, 1000)"});`,
        ],
        { ...leader, stdio: ["ignore", "pipe", "ignore"] },
      ),
    );
    const pid = yield* Effect.callback<number>((resume) => {
      owned.child.stdout.once("data", (data: Buffer) =>
        resume(Effect.sync(() => pidIn(String(data)))),
      );
    });
    left.push(pid, pidOf(owned.child));
    return { owned, member: pid, leader: pidOf(owned.child) };
  });

const recorded = async (home: string) =>
  JSON.parse(await readFile(join(home, "processes.json"), "utf8")) as { pid: number }[];

it.live(
  "a process ends whole with the scope that started it, and only then leaves the ledger",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("owned"));
      const records = processRecords(home);
      const ledger = ledgerOf((pid) => records.track(pid));
      const started = yield* Effect.scoped(
        Effect.gen(function* () {
          const run = yield* leading(false);
          expect(yield* Effect.promise(() => recorded(home))).toMatchObject([{ pid: run.leader }]);
          return run;
        }),
      ).pipe(Effect.provideService(ProcessLedger, ledger));
      // The scope waited for its end: nothing of it runs once it has closed.
      expect(alive(started.member)).toBe(false);
      expect(alive(started.leader)).toBe(false);
      expect(yield* Effect.promise(() => recorded(home))).toEqual([]);
    }).pipe(Effect.ensuring(Effect.sync(endLeft))),
);

it.live("a released process's group runs on past its scope, and leaves the ledger", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("owned"));
    const records = processRecords(home);
    const run = yield* Effect.scoped(
      Effect.gen(function* () {
        const run = yield* leading(true);
        yield* run.owned.closed;
        yield* run.owned.release;
        return run;
      }),
    ).pipe(
      Effect.provideService(
        ProcessLedger,
        ledgerOf((pid) => records.track(pid)),
      ),
    );
    expect(alive(run.member)).toBe(true);
    expect(yield* Effect.promise(() => recorded(home))).toEqual([]);
  }).pipe(Effect.ensuring(Effect.sync(endLeft))),
);

it.live("a process whose record can't be written isn't left running", () =>
  Effect.gen(function* () {
    let pid = 0;
    const refused = matterFailureOf({
      code: "HOME_FILE_WRITE_FAILED",
      message: "The disk is full",
    });
    const exit = yield* Effect.exit(
      Effect.scoped(
        ownProcess((leader) => {
          const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
            ...leader,
            stdio: "ignore",
          });
          pid = pidOf(child);
          left.push(pid);
          return child;
        }),
      ).pipe(
        Effect.provideService(
          ProcessLedger,
          ledgerOf(() => {
            throw refused;
          }),
        ),
      ),
    );
    expect(exit).toEqual(Exit.fail(refused));
    expect(alive(pid)).toBe(false);
  }).pipe(Effect.ensuring(Effect.sync(endLeft))),
);

// Linux reads a process's identity from /proc; elsewhere the read is a
// system call this can't refuse.
describe.skipIf(process.platform !== "linux")("a process whose identity can't be read", () => {
  it.live("isn't left running, and the failure stays a defect", () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("owned"));
      const records = processRecords(home);
      let pid = 0;
      const exit = yield* Effect.exit(
        Effect.scoped(
          ownProcess((leader) => {
            const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
              ...leader,
              stdio: "ignore",
            });
            pid = pidOf(child);
            left.push(pid);
            refusedStat.pid = pid;
            return child;
          }),
        ).pipe(
          Effect.provideService(
            ProcessLedger,
            ledgerOf((pid) => records.track(pid)),
          ),
        ),
      );
      refusedStat.pid = 0;
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      expect(alive(pid)).toBe(false);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          refusedStat.pid = 0;
          endLeft();
        }),
      ),
    ),
  );
});

it.live("a command that isn't there fails as not started", () =>
  Effect.gen(function* () {
    const missing = join(yield* Effect.promise(() => tempFolder("owned")), "missing");
    const closed = yield* Effect.scoped(
      Effect.flatMap(
        ownProcess((leader) => spawn(missing, [], { ...leader, stdio: "ignore" })),
        (owned) => Effect.flip(owned.closed),
      ),
    ).pipe(
      Effect.provideService(
        ProcessLedger,
        ledgerOf(() => () => {}),
      ),
    );
    expect(closed).toMatchObject({ _tag: "NotStarted", error: { code: "ENOENT" } });
  }),
);

it.effect("dropping a process record keeps the coded diagnosis in the log", () => {
  const logged: string[] = [];
  return Effect.gen(function* () {
    const failure = matterFailureOf({
      code: "HOME_FILE_WRITE_FAILED",
      message: "The record couldn't be saved.",
      agentGuidance: "Check /home/matter/processes.json: EACCES.",
    });
    const ledger = ledgerOf(() => () => {
      throw failure;
    });
    const forget = yield* ledger.track(421);
    yield* forget;
    expect(logged.join("\n")).toContain("/home/matter/processes.json: EACCES.");
  }).pipe(
    Effect.provide(
      Logger.layer([
        Logger.make(({ message }) => {
          logged.push(String(message));
        }),
      ]),
    ),
  );
});

it.live("a scope's unverified process stop keeps the coded diagnosis in the log", () => {
  const logged: string[] = [];
  return Effect.gen(function* () {
    stopFailure.error = matterFailureOf({
      code: "PROCESS_STOP_FAILED",
      message: "The program's stop couldn't be confirmed.",
      agentGuidance: "Restart Matter. Engine 421 may hold /data/notes.db.",
    });
    yield* Effect.scoped(
      ownProcess((leader) => {
        const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          ...leader,
          stdio: "ignore",
        });
        left.push(pidOf(child));
        return child;
      }),
    );
    expect(logged.join("\n")).toContain("Engine 421 may hold /data/notes.db.");
  }).pipe(
    Effect.provideService(
      ProcessLedger,
      ledgerOf(() => () => {}),
    ),
    Effect.provide(
      Logger.layer([
        Logger.make(({ message }) => {
          logged.push(String(message));
        }),
      ]),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        stopFailure.error = undefined;
        endLeft();
      }),
    ),
  );
});
