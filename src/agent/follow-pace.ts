import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

// The pace of what this computer follows on another (`AGENTS.md`, Upstream
// load): its helpers there (`helpers-elsewhere.ts`) and the tasks its
// agents' quark calls became there (`matter-tools/there.ts`).

/** The least time between two reads of one thing there whose answer
 * brought nothing new: a held read takes far longer. */
export const FOLLOW_GAP_MS = 1_000;

/** The pace of a read after a failure: exponential from 2 s, jittered,
 * never under 1 s nor over 5 minutes. */
export const FOLLOW_BACKOFF = Schedule.exponential(Duration.seconds(2)).pipe(
  Schedule.jittered,
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(
      Duration.clamp(duration, { minimum: Duration.seconds(1), maximum: Duration.minutes(5) }),
    ),
  ),
);
