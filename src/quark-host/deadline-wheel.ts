import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";

/** One deadline on a wheel: it runs out `ms` after it was made, counting
 * only the time no holder pauses it. */
export interface Deadline {
  /** Runs `effect` with this deadline stopped; it runs on with the time it
   * had left once the last holder ends. Holders nest: a pause can't be
   * written without its end. */
  readonly pausedWhile: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Stops this deadline at once, for a holder that can't run in an Effect,
   * until the end it returns is called, once. */
  readonly hold: () => () => void;
}

/** Many deadlines on one fiber on the Clock, armed for the earliest. */
export interface DeadlineWheel {
  /** A deadline of `ms` for the scope it is asked in: `expire` runs once,
   * in the wheel's fiber, when it runs out first; the scope's end takes it
   * off the wheel. `expire` must not wait. */
  readonly deadline: (
    ms: number,
    expire: Effect.Effect<void>,
  ) => Effect.Effect<Deadline, never, Scope.Scope>;
}

/** A deadline as the wheel holds it: due when running, the time it had left
 * while paused (`held` counts the holders). */
interface Entry {
  due: number | undefined;
  left: number;
  held: number;
  readonly expire: Effect.Effect<void>;
}

/** A wheel for the scope it is made in: one fiber, which ends with that
 * scope, sleeping until the earliest deadline due, or woken by one made due
 * sooner. A deadline paused or taken off meanwhile is passed over. */
export const makeDeadlineWheel: Effect.Effect<DeadlineWheel, never, Scope.Scope> = Effect.gen(
  function* () {
    const clock = yield* Clock.Clock;
    const now = () => clock.currentTimeMillisUnsafe();
    // A deadline is on the wheel while the scope it was asked in is open.
    const entries = new Set<Entry>();
    /** Wakes the wheel's fiber for a deadline due before the one it sleeps for. */
    const nudge = yield* Queue.sliding<void>(1);
    let armed = Number.POSITIVE_INFINITY;
    const arm = (due: number) => {
      if (due < armed) Queue.offerUnsafe(nudge, undefined);
    };
    const turn = Effect.gen(function* () {
      let next = Number.POSITIVE_INFINITY;
      for (const entry of entries) if (entry.due !== undefined) next = Math.min(next, entry.due);
      armed = next;
      yield* next === Number.POSITIVE_INFINITY
        ? Queue.take(nudge)
        : Effect.raceFirst(Effect.sleep(Math.max(0, next - now())), Queue.take(nudge));
      armed = Number.POSITIVE_INFINITY;
      const time = now();
      const expired: Entry[] = [];
      for (const entry of entries)
        if (entry.due !== undefined && entry.due <= time) expired.push(entry);
      for (const entry of expired) {
        entries.delete(entry);
        entry.due = undefined;
      }
      yield* Effect.forEach(expired, (entry) => entry.expire, { discard: true });
    });
    yield* Effect.forkScoped(Effect.forever(turn));
    const hold = (entry: Entry) => {
      entry.held += 1;
      if (entry.held === 1 && entry.due !== undefined) {
        entry.left = Math.max(0, entry.due - now());
        entry.due = undefined;
      }
      return () => {
        entry.held -= 1;
        if (entry.held > 0 || !entries.has(entry)) return;
        entry.due = now() + entry.left;
        arm(entry.due);
      };
    };
    return {
      deadline: (ms, expire) =>
        Effect.acquireRelease(
          Effect.sync((): Entry => {
            const entry: Entry = { due: now() + ms, left: ms, held: 0, expire };
            entries.add(entry);
            arm(entry.due as number);
            return entry;
          }),
          (entry) =>
            Effect.sync(() => {
              entries.delete(entry);
              entry.due = undefined;
            }),
        ).pipe(
          Effect.map(
            (entry): Deadline => ({
              pausedWhile: (effect) =>
                Effect.acquireUseRelease(
                  Effect.sync(() => hold(entry)),
                  () => effect,
                  (end) => Effect.sync(end),
                ),
              hold: () => hold(entry),
            }),
          ),
        ),
    };
  },
);

/** One shared deadline wheel for the host's quark processes and Matter's tools. */
export class HostDeadlineWheel extends Context.Service<HostDeadlineWheel, DeadlineWheel>()(
  "@matter/DeadlineWheel",
) {
  static readonly layer: Layer.Layer<HostDeadlineWheel> = Layer.effect(
    HostDeadlineWheel,
    makeDeadlineWheel,
  );
}
