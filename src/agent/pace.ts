import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";

/** Work run only when it is due, for a read Matter makes on its own behind
 * what it already shows (`AGENTS.md`, Upstream load): one at a time, none
 * sooner than `gapMs` after the last ended, and after a failure a backoff
 * that doubles from `gapMs`, with jitter, up to `maxMs`. A call that isn't due
 * starts nothing. `work` answers whether it went well. The agent process has
 * no `Poller`, which is the quark host's loop, paused by what a quark shows:
 * these reads are asked for, not looped. */
export const makePace = Effect.fn("Pace.make")(function* (gapMs: number, maxMs: number) {
  const paced = yield* Ref.make({ next: 0, failures: 0 });
  return <E, R>(work: Effect.Effect<boolean, E, R>) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const { next, failures } = yield* Ref.get(paced);
      if (now < next) return;
      // Held until this one ends: a second meanwhile starts nothing.
      yield* Ref.set(paced, { next: Number.POSITIVE_INFINITY, failures });
      const well = yield* Ref.make(false);
      return yield* work.pipe(
        Effect.tap((ok) => Ref.set(well, ok)),
        Effect.asVoid,
        // However it ends, a failure, a bug or an interruption included.
        Effect.ensuring(
          Effect.gen(function* () {
            const ok = yield* Ref.get(well);
            const ended = yield* Clock.currentTimeMillis;
            const jitter = 1 + (yield* Random.next) / 2;
            const count = ok ? 0 : failures + 1;
            const wait = ok ? gapMs : Math.min(maxMs, gapMs * 2 ** (count - 1) * jitter);
            yield* Ref.set(paced, { next: ended + wait, failures: count });
          }),
        ),
      );
    });
});
