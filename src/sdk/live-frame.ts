// A state member's frames, as a quark's process writes them for one
// subscription and Matter's window reads them: main forwards each as it
// came, and never decodes one.

import type { WireFailure } from "./errors.ts";

/** One frame of a subscription: the value whole first, then each commit as
 * its delta's operations (`Op`, `src/state/delta`). `seq` counts them from 0,
 * so a reader that misses one knows. */
export type LiveFrame = { seq: number; value: unknown } | { seq: number; ops: unknown };

/** What Matter's window hears of its subscription `watch`: a frame, or that
 * it is lost (the quark ended it, or stopped), after which nothing of it
 * arrives. */
export type LiveUpdate =
  | { quarkId: string; watch: string; frame: LiveFrame }
  | { quarkId: string; watch: string; lost: WireFailure };

/** Whether a failure says the quark lacks what was read: a state it doesn't
 * have (`UNKNOWN_STATE`, as main and its process answer a watch), or a
 * setting it doesn't list (`NOT_LISTED`, which the window's SDK makes of the
 * first, `NotListed`). Reading again, by binding again or drawing the view
 * again, only repeats it. */
export function quarkLacks(failure: object): boolean {
  const code = "code" in failure ? failure.code : undefined;
  return code === "UNKNOWN_STATE" || code === "NOT_LISTED";
}
