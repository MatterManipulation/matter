import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";

/**
 * Work under a key that every caller meanwhile shares: a caller joins the run
 * of its key already going, else starts it in `map`'s scope, so one caller's
 * interruption ends only its own wait. Not `FiberMap.run` with
 * `onlyIfMissing`, which answers a second caller with an interrupted fiber
 * rather than the running one. Finding and starting are one step, so no other
 * caller comes between them.
 */
export const sharedRuns = <K, A, E>(map: FiberMap.FiberMap<K, A, E>) =>
  Effect.map(
    FiberMap.runtime(map)<never>(),
    (start) => (key: K, work: Effect.Effect<A, E>) =>
      Effect.flatMap(
        Effect.sync(() => Option.getOrElse(FiberMap.getUnsafe(map, key), () => start(key, work))),
        Fiber.join,
      ),
  );
