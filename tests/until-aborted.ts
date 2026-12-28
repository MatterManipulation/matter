import * as Effect from "effect/Effect";
import { callStopped } from "../src/quark-host/process-calls.ts";

/** Runs `call` until `signal` aborts, for a test that cancels with one: the
 * call is interrupted, and fails with `stopped`. */
export const untilAborted = <A, E, R>(
  call: Effect.Effect<A, E, R>,
  signal: AbortSignal | undefined,
  stopped: () => Error = callStopped,
): Effect.Effect<A, E | Error, R> =>
  signal
    ? Effect.raceFirst(
        call,
        Effect.callback<never, Error>((resume) => {
          const abort = () => resume(Effect.fail(stopped()));
          if (signal.aborted) return abort();
          signal.addEventListener("abort", abort, { once: true });
          return Effect.sync(() => signal.removeEventListener("abort", abort));
        }),
      )
    : call;
