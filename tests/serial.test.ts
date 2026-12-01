import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { serial } from "../src/sdk/serial.ts";

it.effect("tasks run in order and a failure releases the next turn", () =>
  Effect.gen(function* () {
    const turn = yield* serial;
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const ran: string[] = [];
    const first = yield* turn(
      Effect.gen(function* () {
        ran.push("first");
        yield* Deferred.succeed(started, undefined);
        yield* Deferred.await(release);
        return yield* Effect.fail("first failed");
      }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(started);
    const second = yield* turn(
      Effect.sync(() => {
        ran.push("second");
        return 2;
      }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    const third = yield* turn(
      Effect.sync(() => {
        ran.push("third");
        return 3;
      }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
    expect(ran).toEqual(["first"]);
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.await(first)).toEqual(Exit.fail("first failed"));
    expect(yield* Fiber.join(second)).toBe(2);
    expect(yield* Fiber.join(third)).toBe(3);
    expect(ran).toEqual(["first", "second", "third"]);
  }),
);

it.effect("interrupting a queued caller removes its task and leaves the queue usable", () =>
  Effect.gen(function* () {
    const turn = yield* serial;
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const running = yield* turn(
      Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(started);
    let ran = false;
    const waiting = yield* turn(
      Effect.sync(() => {
        ran = true;
      }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
    yield* Fiber.interrupt(waiting);
    const exit = yield* Fiber.await(waiting);
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(running);
    expect(yield* turn(Effect.succeed("next"))).toBe("next");
    expect(ran).toBe(false);
  }),
);

it.effect("a running task finishes before cancellation releases the next turn", () =>
  Effect.gen(function* () {
    const turn = yield* serial;
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const ran: string[] = [];
    const running = yield* turn(
      Effect.gen(function* () {
        yield* Deferred.succeed(started, undefined);
        yield* Deferred.await(release);
        ran.push("finished");
      }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.await(started);
    yield* Effect.sync(() => running.interruptUnsafe());
    const next = yield* turn(
      Effect.sync(() => {
        ran.push("next");
      }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
    expect(ran).toEqual([]);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.await(running);
    yield* Fiber.join(next);
    expect(ran).toEqual(["finished", "next"]);
  }),
);

it.effect("a caller already interrupted never starts its task", () =>
  Effect.gen(function* () {
    const turn = yield* serial;
    let ran = false;
    const caller = yield* Effect.interrupt.pipe(
      Effect.andThen(
        turn(
          Effect.sync(() => {
            ran = true;
          }),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    const exit = yield* Fiber.await(caller);
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    expect(ran).toBe(false);
  }),
);
