// The one seam between Effect code and code not yet an Effect, in every tier:
// main, the quark host and home import it alike.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/** What code not yet an Effect threw or rejected with, kept whole for the edge
 * that answers for it. Only `unmoved` makes one: a handler can't fail with it
 * by hand and skip declaring its failure. */
class Thrown extends Data.TaggedError("Thrown")<{ readonly error: unknown }> {}

export type { Thrown };
export const isThrown = (value: unknown): value is Thrown => value instanceof Thrown;

/** Code not yet an Effect, called from code that is. Each use is a caller
 * waiting for its owner to move; none is left when the last owner has. Its
 * signal, where the owner takes one, aborts as the caller is interrupted. */
export const unmoved = <A>(work: (signal: AbortSignal) => Promise<A>): Effect.Effect<A, Thrown> =>
  Effect.tryPromise({ try: work, catch: (error) => new Thrown({ error }) });
