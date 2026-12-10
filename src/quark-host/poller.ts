// `Poller.every`: Matter's pace for an upstream with no push signal
// (AGENTS.md, Upstream load), in a quark's process and in main, on Effect's
// clock so tests drive it with `TestClock`.

import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Poller } from "../sdk/backend/services.ts";

/** The shortest gap a quark may declare between checks of an upstream. */
const MIN_PACE_MS = 10_000;
/** The longest gap a timer keeps: past it, Node waits 1 ms instead. */
const MAX_PACE_MS = 2_147_483_647;
/** A failing upstream is checked at least this often, unless the pace is slower. */
const MAX_BACKOFF_MS = 60 * 60_000;

/**
 * Checks on a pace: `gap` after each check ends, so two never overlap;
 * after failures twice as long each time, with jitter, up to an hour. With
 * neither `tell` nor `unseen`, checks run only while something of the quark is on screen
 * (`seen`): a window, its Settings page or a drawn gluon. Showing one checks
 * once the gap since the last has passed (at once, the first time). `checkNow` joins the
 * check that runs, or starts one whatever is on screen. The loop lives in
 * the caller's scope, which the run's end closes.
 */
export const pollerOf = (
  seen: SubscriptionRef.SubscriptionRef<boolean>,
): typeof Poller.Service => ({
  every: <A, E>(
    gap: Duration.Input,
    check: Effect.Effect<A, E, Scope.Scope>,
    tell:
      | ((now: Exit.Exit<A, E>, before: Exit.Exit<A, E> | undefined) => Effect.Effect<void>)
      | undefined,
    unseen?: true,
  ) =>
    Effect.gen(function* () {
      const ms = Option.getOrUndefined(Option.map(Duration.fromInput(gap), Duration.toMillis));
      if (ms === undefined || !(ms >= MIN_PACE_MS && ms <= MAX_PACE_MS))
        return yield* Effect.die(
          new RangeError(
            // A defect either way: a gap JSON can't hold dies with JSON's own error.
            // @effect-diagnostics-next-line globalJsonInEffect:off
            `A pace is between ${MIN_PACE_MS} and ${MAX_PACE_MS} ms between checks, not ${JSON.stringify(gap)}`,
          ),
        );
      let running: { done: Deferred.Deferred<A, E>; waiters: number } | undefined;
      let before: Exit.Exit<A, E> | undefined;
      let failures = 0;
      /** When the last check ended; none has yet. */
      let ended: number | undefined;
      /** Wakes a long backoff sleep when an outside `checkNow` settles. */
      const woke = yield* Queue.sliding<void>(1);

      const runCheck = (outside: boolean): Effect.Effect<A, E> =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const joining = running !== undefined;
            const current = running ?? { done: yield* Deferred.make<A, E>(), waiters: 0 };
            running = current;
            if (outside) current.waiters++;
            const work = joining
              ? restore(Deferred.await(current.done))
              : Effect.gen(function* () {
                  const exit = yield* Effect.exit(restore(Effect.scoped(check)));
                  // A caller still waiting, or tell, owns the failure; only
                  // a check nobody hears belongs to the poller's log.
                  if (
                    !tell &&
                    current.waiters === 0 &&
                    Exit.isFailure(exit) &&
                    !Cause.hasInterruptsOnly(exit.cause)
                  )
                    yield* Effect.logWarning("A paced check failed", exit.cause);
                  failures = Exit.isSuccess(exit) ? 0 : failures + 1;
                  if (tell) yield* tell(exit, before);
                  before = exit;
                  ended = yield* Clock.currentTimeMillis;
                  running = undefined;
                  if (outside) yield* Queue.offer(woke, undefined);
                  yield* Deferred.done(current.done, exit);
                  return yield* exit;
                });
            return yield* outside
              ? work.pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      current.waiters--;
                    }),
                  ),
                )
              : work;
          }),
        );

      const wait = Effect.gen(function* () {
        if (ended === undefined) return 0;
        const pace =
          failures === 0
            ? ms
            : Math.min(
                ms * 2 ** failures * (1 + (yield* Random.next) / 2),
                Math.max(ms, MAX_BACKOFF_MS),
              );
        return Math.max(0, ended + pace - (yield* Clock.currentTimeMillis));
      });
      const onScreen = SubscriptionRef.changes(seen).pipe(
        Stream.filter((shown) => shown),
        Stream.runHead,
      );

      yield* Effect.gen(function* () {
        if (!tell && !unseen) yield* onScreen;
        yield* Queue.clear(woke);
        const left = yield* wait;
        // Waited out, it looks again: the quark may be off screen meanwhile.
        // An outside `checkNow` settling wakes a stale backoff sleep so normal pace resumes.
        if (left > 0)
          return yield* Effect.raceFirst(
            Effect.sleep(Duration.millis(left)),
            Effect.asVoid(Queue.take(woke)),
          );
        // The pace is no outside waiter; a failure never ends it.
        yield* Effect.exit(runCheck(false));
      }).pipe(Effect.forever, Effect.forkScoped);
      return runCheck(true);
    }),
});

/** Main's own pace: none of its checks is a quark's with windows to wait
 * for, so each runs whatever is on screen. */
export const mainPoller: Layer.Layer<Poller> = Layer.effect(
  Poller,
  Effect.map(SubscriptionRef.make(true), pollerOf),
);
