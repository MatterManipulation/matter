import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import type { EngineEvent } from "../drivers/engine.ts";

/** One start's resources. Closing its child scope interrupts every request
 * and ends every resource its driver acquired, including an unfinished open. */
export const makeLink = Effect.fn("SessionLink.make")(function* (parent: Scope.Scope) {
  const scope = yield* Scope.fork(parent);
  const early: EngineEvent[] = [];
  // Register ownership before starting: a request can close its connection
  // synchronously from its first callback.
  const scoped = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.acquireUseRelease(
      effect.pipe(Effect.forkIn(scope, { startImmediately: false })),
      Fiber.join,
      Fiber.interrupt,
    );
  return {
    scope,
    /** What the engine reported before its session was handed over. Its
     * session takes this up first; a start let go of drops it. */
    early,
    /** Its engine ended by itself: what it said before then, already read,
     * still applies in the lane, ahead of its end (`engineEnded`). */
    exited: false,
    get ended() {
      return scope.state._tag === "Closed";
    },
    scoped,
  };
});
export type Link = Effect.Success<ReturnType<typeof makeLink>>;
