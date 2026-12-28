import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import type { StopFailed } from "../src/owned-process.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { makeOwned, type Owned } from "../src/server/agent/owned.ts";

const ownedBy = (pid: number, installation: string): Owned => ({
  pid,
  started: `start-${pid}`,
  group: true,
  owner: { installation, key: "builder" },
});

/** The agent's owned processes, ending through a recorder: the first ending
 * holds its turn until `release`, every later one ends at once. */
const recorded = Effect.gen(function* () {
  const scope = yield* Scope.make();
  const ended: number[][] = [];
  const removed: number[] = [];
  const holding = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  const owned = yield* makeOwned(
    { add: () => {}, remove: (pid) => void removed.push(pid) },
    () => Effect.void,
    scope,
    (left) =>
      Effect.gen(function* () {
        ended.push(left.map(({ pid }) => pid));
        if (ended.length === 1) {
          yield* Deferred.succeed(holding, undefined);
          yield* Deferred.await(release);
        }
      }),
  );
  return { owned, ended, removed, holding, release, scope };
});

/** Interrupts `fiber` while it waits for its turn behind the held ending,
 * then lets that ending finish: the interrupt lands as the turn comes. */
const interruptWhileWaiting = <A, E>(fiber: Fiber.Fiber<A, E>, release: Deferred.Deferred<void>) =>
  Effect.gen(function* () {
    // Its turn is asked for: it waits behind the held ending.
    for (let step = 0; step < 10; step++) yield* Effect.yieldNow;
    const interrupting = yield* Effect.forkChild(Fiber.interrupt(fiber));
    yield* Effect.yieldNow;
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(interrupting);
  });

it.live(
  "a quark's stop cancelled while it waits for its turn still ends its agents' processes, and what waits for endings returns",
  () =>
    Effect.gen(function* () {
      const { owned, ended, removed, holding, release, scope } = yield* recorded;
      yield* owned.add(ownedBy(1, "first"));
      yield* owned.add(ownedBy(2, "second"));
      // The first quark's stop holds the turn while its ending runs.
      const first = yield* Effect.forkChild(owned.endOwnedBy("first"));
      yield* Deferred.await(holding);
      const second = yield* Effect.forkChild(owned.endOwnedBy("second"));
      yield* interruptWhileWaiting(second, release);
      yield* Fiber.join(first);
      // Nothing holds the turn for good.
      yield* owned.settled.pipe(Effect.timeout("2 seconds"));
      expect(ended).toEqual([[1], [2]]);
      expect(removed).toEqual([1, 2]);
      yield* Scope.close(scope, Exit.void);
    }),
);

it.live(
  "an agent process's end cancelled while it waits for its turn still ends what it ran, and what waits for endings returns",
  () =>
    Effect.gen(function* () {
      const { owned, ended, removed, holding, release, scope } = yield* recorded;
      yield* owned.add(ownedBy(1, "first"));
      yield* owned.add(ownedBy(2, "second"));
      const first = yield* Effect.forkChild(owned.endOwnedBy("first"));
      yield* Deferred.await(holding);
      // What it ran is taken from what runs: it must be ended, interrupted or not.
      const all = yield* Effect.forkChild(owned.endAll);
      yield* interruptWhileWaiting(all, release);
      yield* Fiber.join(first);
      yield* owned.settled.pipe(Effect.timeout("2 seconds"));
      expect(ended).toEqual([[1], [2]]);
      expect(removed).toEqual([1, 2]);
      yield* Scope.close(scope, Exit.void);
    }),
);

for (const path of ["add", "remove", "end"] as const) {
  it.effect(`an agent-owned process keeps the ${path} failure's diagnosis in its log`, () =>
    Effect.gen(function* () {
      const logs: string[] = [];
      const failure = matterFailureOf({
        code: path === "end" ? "PROCESS_STOP_FAILED" : "HOME_FILE_WRITE_FAILED",
        message: "The process could not be kept.",
        agentGuidance: "Check /recorded/processes.json: EACCES; engine 421 is unverified.",
      });
      const scope = yield* Scope.make();
      const owned = yield* makeOwned(
        {
          add: () => {
            if (path === "add") throw failure;
          },
          remove: () => {
            if (path === "remove") throw failure;
          },
        },
        (line) =>
          Effect.sync(() => {
            logs.push(line);
          }),
        scope,
        () => (path === "end" ? Effect.fail(failure as StopFailed) : Effect.void),
      );
      const record = ownedBy(421, "fixture");
      yield* owned.add(record);
      if (path === "remove") yield* owned.released([record]);
      if (path === "end") yield* owned.endAll;
      yield* owned.settled;
      expect(logs.join("\n")).toContain(
        "/recorded/processes.json: EACCES; engine 421 is unverified.",
      );
      yield* Scope.close(scope, Exit.void);
    }),
  );
}
