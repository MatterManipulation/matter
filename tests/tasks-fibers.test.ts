import { it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import * as Scope from "effect/Scope";
import { expect } from "vitest";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import { type Task, Tasks } from "../src/quark-host/tasks.ts";
import { codedFailureIn, jsonContent } from "../src/sdk/mcp-results.ts";

// Tasks as fibers, on the test clock: a call runs in Tasks' scope from its
// start, and the request stops waiting once it answers or becomes a task.

const AFTER_MS = 1_000;
/** A call whose own deadline is past AFTER_MS, so its time can make it a task. */
const LONG_MS = 60_000;
const call = {
  owner: { id: "fixture", title: "Fixture" },
  tool: "matter_fixture_get",
  caller: MATTER_AGENT,
};
const done = jsonContent({ done: true });

it.effect(
  "closing Tasks' scope ends each running task as interrupted, told to no one, and a call after answers MATTER_QUITTING",
  () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const tasks = Context.get(
        yield* Layer.buildWithScope(Tasks.layerAfter(AFTER_MS), scope),
        Tasks,
      );
      const told: Task[] = [];
      yield* tasks.heard((task) => told.push(task));
      const interrupted = yield* Deferred.make<void>();
      const outcome = yield* tasks.answer(
        call,
        (turns) =>
          Effect.sync(() => turns("asking")).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
        LONG_MS,
      );
      if (outcome.kind !== "task") return expect.unreachable("it asked the person");
      yield* Scope.close(scope, Exit.void);
      yield* Deferred.await(interrupted);
      expect(yield* tasks.status(outcome.task.id, MATTER_AGENT).pipe(Effect.flip)).toMatchObject({
        code: "TASK_INTERRUPTED",
      });
      expect(told).toEqual([]);
      const after = yield* tasks.answer(call, () => Effect.succeed(done), LONG_MS);
      if (after.kind !== "answer") return expect.unreachable("nothing runs after quit");
      expect(codedFailureIn(after.result)).toMatchObject({
        code: "MATTER_QUITTING",
        message: "Matter is quitting; nothing was run.",
      });
    }),
);

it.effect("a cancel interrupted once the task reads cancelled still ends its call", () =>
  Effect.gen(function* () {
    const tasks = yield* Tasks;
    const interrupted = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let wrote = false;
    const outcome = yield* tasks.answer(
      call,
      (turns) =>
        Effect.sync(() => turns("asking")).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(
            Effect.sync(() => {
              wrote = true;
            }),
          ),
          Effect.as(done),
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
        ),
      LONG_MS,
    );
    if (outcome.kind !== "task") return expect.unreachable("it asked the person");
    // A small operation budget lets the cancel be interrupted between its steps.
    const cancelling = yield* tasks
      .cancel(outcome.task.id, MATTER_AGENT)
      .pipe(Effect.provideService(References.MaxOpsBeforeYield, 16), Effect.forkScoped);
    yield* tasks.ended(outcome.task.id);
    yield* Fiber.interrupt(cancelling);
    // A cancelled task's reply may already have reached its agent: its call must end.
    yield* Deferred.succeed(release, undefined);
    for (let n = 0; n < 10; n++) yield* Effect.yieldNow;
    expect(wrote).toBe(false);
    expect(yield* Deferred.isDone(interrupted)).toBe(true);
  }).pipe(Effect.provide(Tasks.layerAfter(AFTER_MS))),
);

it.effect("a task whose call ends interrupted with no cancel or quit is ended interrupted", () =>
  Effect.gen(function* () {
    const tasks = yield* Tasks;
    const stop = yield* Deferred.make<void>();
    const outcome = yield* tasks.answer(
      call,
      (turns) =>
        Effect.sync(() => turns("asking")).pipe(
          Effect.andThen(Deferred.await(stop)),
          Effect.andThen(Effect.interrupt),
        ),
      LONG_MS,
    );
    if (outcome.kind !== "task") return expect.unreachable("it asked the person");
    yield* Deferred.succeed(stop, undefined);
    yield* tasks.ended(outcome.task.id);
    expect(yield* tasks.status(outcome.task.id, MATTER_AGENT).pipe(Effect.flip)).toMatchObject({
      code: "TASK_INTERRUPTED",
    });
  }).pipe(Effect.provide(Tasks.layerAfter(AFTER_MS))),
);
