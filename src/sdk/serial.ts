import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

/** Runs tasks one at a time in the order they acquire their turn. Waiting
 * is interruptible; once started, a task finishes before the next one starts,
 * whether it succeeds or fails. */
export const serial = Effect.map(
  Semaphore.make(1),
  (semaphore) =>
    <A, E, R>(task: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      semaphore.withPermit(Effect.uninterruptible(task)),
);
