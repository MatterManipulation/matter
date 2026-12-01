import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** How long Matter starts before the person is told it is starting. */
export const STARTING_SHOWN_MS = 2_000;

/** What the starting window says during a normal slow start. */
export const STARTING_NOTICE = "Starting Matter…";

/** What the starting window says while Matter puts a home back from a failed
 * migration's snapshot, before the server listens. */
export const RESTORING_NOTICE =
  "Matter is putting your files back as they were. This can take a few minutes.";

/** What shows while Matter starts, from `show` (or `notice`) to `hide`. */
export interface StartingWait {
  readonly show: Effect.Effect<void>;
  /** Shows or updates the starting window with a specific notice at once,
   * without waiting for `STARTING_SHOWN_MS`. */
  readonly notice?: (text: string) => Effect.Effect<void>;
  readonly hide: Effect.Effect<void>;
}

/**
 * Matter's start, as the shell sees it from its first moment: the wait
 * shows if Matter's window hasn't opened two seconds after the shell began
 * starting — or at once when `notice` fires (as while a restore runs) — and
 * goes when it opens, or when the start ends without it. `opened` says the
 * window opened.
 */
export class Starting extends Context.Service<Starting, { readonly opened: Effect.Effect<void> }>()(
  "@matter/Starting",
) {
  static readonly layer = (wait: StartingWait, notice?: Effect.Effect<string>) =>
    Layer.effect(
      Starting,
      Effect.gen(function* () {
        const opened = yield* Deferred.make<void>();
        const waiting = Effect.scoped(
          Effect.gen(function* () {
            let shown = false;
            yield* Effect.addFinalizer(() => (shown ? wait.hide : Effect.void));
            yield* Effect.forkScoped(
              Effect.sleep(STARTING_SHOWN_MS).pipe(
                Effect.andThen(
                  Effect.suspend(() => {
                    if (shown) return Effect.void;
                    shown = true;
                    return wait.show;
                  }),
                ),
              ),
              { startImmediately: true },
            );
            if (notice)
              yield* Effect.forkScoped(
                notice.pipe(
                  Effect.flatMap((text) =>
                    Effect.suspend(() => {
                      shown = true;
                      return wait.notice ? wait.notice(text) : wait.show;
                    }),
                  ),
                ),
                { startImmediately: true },
              );
            return yield* Effect.never;
          }),
        );
        yield* Effect.forkScoped(Effect.raceFirst(waiting, Deferred.await(opened)), {
          startImmediately: true,
        });
        return Starting.of({ opened: Effect.asVoid(Deferred.succeed(opened, undefined)) });
      }),
    );
}
