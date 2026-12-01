import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { makeDeadlineWheel } from "../src/quark-host/deadline-wheel.ts";

/** Records the order deadlines run out in. */
const expiries = () => {
  const out: string[] = [];
  return { out, expire: (name: string) => Effect.sync(() => void out.push(name)) };
};

it.effect("deadlines run out at their own times, a later one made first", () =>
  Effect.gen(function* () {
    const wheel = yield* makeDeadlineWheel;
    const { out, expire } = expiries();
    yield* wheel.deadline(50, expire("later"));
    yield* wheel.deadline(30, expire("sooner"));
    yield* TestClock.adjust(29);
    expect(out).toEqual([]);
    yield* TestClock.adjust(1);
    expect(out).toEqual(["sooner"]);
    yield* TestClock.adjust(19);
    expect(out).toEqual(["sooner"]);
    yield* TestClock.adjust(1);
    expect(out).toEqual(["sooner", "later"]);
  }),
);

it.effect("a deadline stands still while it is held, and runs out its time left after", () =>
  Effect.gen(function* () {
    const wheel = yield* makeDeadlineWheel;
    const { out, expire } = expiries();
    const deadline = yield* wheel.deadline(100, expire("call"));
    yield* TestClock.adjust(40);
    const outer = yield* Deferred.make<void>();
    const inner = yield* Deferred.make<void>();
    const holding = yield* Effect.forkScoped(
      deadline.pausedWhile(
        Effect.andThen(
          Effect.forkScoped(deadline.pausedWhile(Deferred.await(inner))),
          Deferred.await(outer),
        ),
      ),
    );
    yield* TestClock.adjust(500);
    // The first holder lets go; the second still holds it.
    yield* Deferred.succeed(outer, undefined);
    yield* Fiber.join(holding);
    yield* TestClock.adjust(500);
    expect(out).toEqual([]);
    yield* Deferred.succeed(inner, undefined);
    yield* TestClock.adjust(59);
    expect(out).toEqual([]);
    yield* TestClock.adjust(1);
    expect(out).toEqual(["call"]);
  }),
);

it.effect("a deadline whose scope ended never runs out, and the next one still does", () =>
  Effect.gen(function* () {
    const wheel = yield* makeDeadlineWheel;
    const { out, expire } = expiries();
    const scope = yield* Scope.make();
    yield* wheel.deadline(10, expire("gone")).pipe(Scope.provide(scope));
    yield* wheel.deadline(20, expire("kept"));
    yield* Scope.close(scope, Exit.void);
    yield* TestClock.adjust(20);
    expect(out).toEqual(["kept"]);
  }),
);
