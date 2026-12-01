import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { pollerOf } from "../src/quark-host/poller.ts";
import { Poller } from "../src/sdk/backend/services.ts";
import { NotListed } from "../src/sdk/failures.ts";

const GAP = "10 seconds";

for (const starter of ["checkNow", "pace"] as const) {
  it.effect(`an interrupted check logs no failure when started by ${starter}`, () => {
    const logged: Cause.Cause<unknown>[] = [];
    return Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const seen = yield* SubscriptionRef.make(starter === "pace");
          const started = yield* Deferred.make<void>();
          const check = Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
          const checkNow = yield* pollerOf(seen).every(GAP, check, undefined);
          const asked = starter === "checkNow" ? yield* Effect.forkScoped(checkNow) : undefined;
          yield* Deferred.await(started);
          if (asked) yield* Fiber.interrupt(asked);
        }),
      );
      expect(logged).toEqual([]);
    }).pipe(Effect.provide(Logger.layer([Logger.make(({ cause }) => void logged.push(cause))])));
  });
}

for (const kind of ["failure", "defect"] as const) {
  for (const heard of [
    "pace alone",
    "checkNow alone",
    "caller joins pace",
    "pace joins caller",
    "joining caller interrupted",
    "tell",
  ] as const) {
    it.effect(`a ${kind} is owned by its hearer: ${heard}`, () => {
      const logged: Cause.Cause<unknown>[] = [];
      return Effect.gen(function* () {
        const seen = yield* SubscriptionRef.make(false);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const checks = yield* Ref.make(0);
        const cause =
          kind === "failure"
            ? Cause.fail(new NotListed({ field: "settings", key: "opening" }))
            : Cause.die(new Error("The opening read broke."));
        const told: Exit.Exit<never, NotListed>[] = [];
        const check = Effect.gen(function* () {
          yield* Ref.update(checks, (n) => n + 1);
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          return yield* Effect.failCause(cause);
        });
        const checkNow = yield* pollerOf(seen).every(
          GAP,
          check,
          heard === "tell" ? (exit) => Effect.sync(() => void told.push(exit)) : undefined,
        );
        const callerFirst = heard === "checkNow alone" || heard === "pace joins caller";
        if (!callerFirst && heard !== "tell") yield* SubscriptionRef.set(seen, true);
        const asked = callerFirst ? yield* Effect.forkScoped(Effect.exit(checkNow)) : undefined;
        yield* Deferred.await(started);
        const joined =
          heard === "caller joins pace" || heard === "joining caller interrupted"
            ? yield* Effect.forkScoped(Effect.exit(checkNow))
            : undefined;
        if (heard === "pace joins caller") yield* SubscriptionRef.set(seen, true);
        yield* TestClock.adjust("1 millis");
        if (heard === "joining caller interrupted" && joined) {
          yield* Fiber.interrupt(joined);
          const stopped = yield* Fiber.await(joined);
          expect(Exit.isFailure(stopped) && Cause.hasInterruptsOnly(stopped.cause)).toBe(true);
        }
        yield* Deferred.succeed(release, undefined);
        for (const caller of [asked, heard === "joining caller interrupted" ? undefined : joined]) {
          if (caller) expect(yield* Fiber.join(caller)).toEqual(Exit.failCause(cause));
        }
        yield* TestClock.adjust("1 millis");
        expect(yield* Ref.get(checks)).toBe(1);
        expect(logged).toEqual(
          heard === "pace alone" || heard === "joining caller interrupted" ? [cause] : [],
        );
        expect(told).toEqual(heard === "tell" ? [Exit.failCause(cause)] : []);
      }).pipe(
        Effect.scoped,
        Effect.provide(Logger.layer([Logger.make(({ cause }) => void logged.push(cause))])),
      );
    });
  }
}

it.effect("tell owns failed checks from both the pace and checkNow", () => {
  const logged: Cause.Cause<unknown>[] = [];
  return Effect.gen(function* () {
    const { poller, checks, check } = yield* setup(false, true);
    const told = yield* Ref.make<Exit.Exit<number, NotListed>[]>([]);
    const checkNow = yield* Poller.every(GAP, check, {
      tell: (exit) => Ref.update(told, (all) => [...all, exit]),
    }).pipe(Effect.provideService(Poller, poller));
    yield* TestClock.adjust("1 millis");
    expect(yield* Effect.flip(checkNow)).toEqual(new NotListed({ field: "settings", key: "n2" }));
    expect(yield* Ref.get(checks)).toBe(2);
    expect(yield* Ref.get(told)).toHaveLength(2);
    expect(logged).toEqual([]);
  }).pipe(
    Effect.scoped,
    Effect.provide(Logger.layer([Logger.make(({ cause }) => void logged.push(cause))])),
  );
});

it.effect("a failing tell owns its log while checkNow keeps the check's failure", () => {
  const logged: Cause.Cause<unknown>[] = [];
  return Effect.gen(function* () {
    const { poller, check } = yield* setup(false, true);
    const broken = new Error("Telling broke.");
    const checkNow = yield* Poller.every(GAP, check, {
      tell: () => Effect.die(broken),
    }).pipe(Effect.provideService(Poller, poller));
    yield* TestClock.adjust("1 millis");
    expect(logged).toHaveLength(1);
    expect(yield* Effect.flip(checkNow)).toEqual(new NotListed({ field: "settings", key: "n2" }));
    expect(logged).toHaveLength(2);
    for (const cause of logged)
      expect(cause.reasons).toEqual([expect.objectContaining({ _tag: "Die", defect: broken })]);
  }).pipe(
    Effect.scoped,
    Effect.provide(Logger.layer([Logger.make(({ cause }) => void logged.push(cause))])),
  );
});

/** A poller with its window on screen or not, and a check that counts itself. */
const setup = (shown: boolean, fails = false) =>
  Effect.gen(function* () {
    const seen = yield* SubscriptionRef.make(shown);
    const checks = yield* Ref.make(0);
    const check = Ref.updateAndGet(checks, (n) => n + 1).pipe(
      Effect.flatMap((n) =>
        fails ? Effect.fail(new NotListed({ field: "settings", key: `n${n}` })) : Effect.succeed(n),
      ),
    );
    return { seen, checks, check, poller: pollerOf(seen) };
  });

it.effect("checks at once, then a gap after each check ends", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { checks, check, poller } = yield* setup(true);
      yield* poller.every(GAP, check, undefined).pipe(Effect.asVoid);
      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(checks)).toBe(1);
      yield* TestClock.adjust("9 seconds");
      expect(yield* Ref.get(checks)).toBe(1);
      yield* TestClock.adjust("1 seconds");
      expect(yield* Ref.get(checks)).toBe(2);
    }),
  ),
);

it.effect("checks nothing while no window is on screen, and checks as one comes back", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { seen, checks, check, poller } = yield* setup(false);
      yield* poller.every(GAP, check, undefined).pipe(Effect.asVoid);
      yield* TestClock.adjust("1 minutes");
      expect(yield* Ref.get(checks)).toBe(0);
      yield* SubscriptionRef.set(seen, true);
      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(checks)).toBe(1);
    }),
  ),
);

it.effect("keeps checking off screen when it tells what changed, hearing each outcome", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { checks, check, poller } = yield* setup(false);
      const told = yield* Ref.make<number[]>([]);
      yield* poller
        .every(GAP, check, (now) =>
          Ref.update(told, (all) => [...all, Exit.isSuccess(now) ? now.value : -1]),
        )
        .pipe(Effect.asVoid);
      yield* TestClock.adjust("20 seconds");
      expect(yield* Ref.get(checks)).toBe(3);
      expect(yield* Ref.get(told)).toEqual([1, 2, 3]);
    }),
  ),
);

it.effect("backs off after each failure, and checkNow joins the check that runs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { checks, check, poller } = yield* setup(true, true);
      const checkNow = yield* poller.every(GAP, check, undefined);
      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(checks)).toBe(1);
      // Twice the gap at least after one failure.
      yield* TestClock.adjust("19 seconds");
      expect(yield* Ref.get(checks)).toBe(1);
      const asked = yield* Effect.forkChild(Effect.exit(checkNow));
      expect(Exit.isFailure(yield* Fiber.join(asked))).toBe(true);
      expect(yield* Ref.get(checks)).toBe(2);
    }),
  ),
);

it.effect("a window back after the gap has passed checks at once", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { seen, checks, check, poller } = yield* setup(true);
      yield* poller.every(GAP, check, undefined).pipe(Effect.asVoid);
      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(checks)).toBe(1);
      yield* SubscriptionRef.set(seen, false);
      yield* TestClock.adjust("1 minutes");
      expect(yield* Ref.get(checks)).toBe(1);
      yield* SubscriptionRef.set(seen, true);
      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(checks)).toBe(2);
    }),
  ),
);

it.effect("a window back before the gap has passed waits out the rest of it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { seen, checks, check, poller } = yield* setup(true);
      yield* poller.every(GAP, check, undefined).pipe(Effect.asVoid);
      yield* TestClock.adjust("1 millis");
      yield* SubscriptionRef.set(seen, false);
      yield* TestClock.adjust("4 seconds");
      yield* SubscriptionRef.set(seen, true);
      yield* TestClock.adjust("5 seconds");
      expect(yield* Ref.get(checks)).toBe(1);
      yield* TestClock.adjust("1 seconds");
      expect(yield* Ref.get(checks)).toBe(2);
    }),
  ),
);

it.effect("checkNow while a check runs joins it: never two at once", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { poller } = yield* setup(true);
      const running = yield* Ref.make(0);
      const most = yield* Ref.make(0);
      // Each check takes a minute, longer than the gap.
      const slow = Effect.acquireUseRelease(
        Ref.updateAndGet(running, (n) => n + 1).pipe(
          Effect.tap((n) => Ref.update(most, (m) => Math.max(m, n))),
        ),
        () => Effect.sleep("1 minutes"),
        () => Ref.update(running, (n) => n - 1),
      );
      const checkNow = yield* poller.every(GAP, slow, undefined);
      yield* TestClock.adjust("1 millis");
      const asked = yield* Effect.forkChild(checkNow);
      yield* TestClock.adjust("2 minutes");
      expect(yield* Ref.get(most)).toBe(1);
      expect(Exit.isSuccess(yield* Fiber.await(asked))).toBe(true);
    }),
  ),
);

it.effect("a failure's backoff still holds when a window comes back", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { seen, checks, check, poller } = yield* setup(true, true);
      yield* poller.every(GAP, check, undefined).pipe(Effect.asVoid);
      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(checks)).toBe(1);
      yield* SubscriptionRef.set(seen, false);
      // Past the gap, short of the backoff after one failure (twice the gap at least).
      yield* TestClock.adjust("15 seconds");
      yield* SubscriptionRef.set(seen, true);
      yield* TestClock.adjust("4 seconds");
      expect(yield* Ref.get(checks)).toBe(1);
    }),
  ),
);

it.effect("refuses a pace under ten seconds", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { check, poller } = yield* setup(true);
      const exit = yield* Effect.exit(poller.every("1 seconds", check, undefined));
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  ),
);

it.effect("unseen keeps checking off screen through the public helper, with the same gap", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { checks, check, poller } = yield* setup(false);
      yield* Poller.every(GAP, check, { unseen: true }).pipe(
        Effect.provideService(Poller, poller),
        Effect.asVoid,
      );
      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(checks)).toBe(1);
      yield* TestClock.adjust("9 seconds");
      expect(yield* Ref.get(checks)).toBe(1);
      yield* TestClock.adjust("1 seconds");
      expect(yield* Ref.get(checks)).toBe(2);
    }),
  ),
);

it.effect("unseen still backs off after failure while no window is on screen", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { checks, check, poller } = yield* setup(false, true);
      yield* Poller.every(GAP, check, { unseen: true }).pipe(
        Effect.provideService(Poller, poller),
        Effect.asVoid,
      );
      yield* TestClock.adjust("1 millis");
      expect(yield* Ref.get(checks)).toBe(1);
      yield* TestClock.adjust("19 seconds");
      expect(yield* Ref.get(checks)).toBe(1);
      yield* TestClock.adjust("11 seconds");
      expect(yield* Ref.get(checks)).toBe(2);
    }),
  ),
);
