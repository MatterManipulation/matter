// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/client-runtime/src/delayedStatus.ts
import { useEffect, useState } from "react";

/** How long a wait lasts before its line shows: a wait shorter than this,
 * as most are, shows nothing, and what it waited for arrives in its place. */
export const WAIT_SHOWN_AFTER_MS = 400;
/** How long a line that showed stays at least, though its wait has ended:
 * no line flashes. What it waited for replaces it at once all the same,
 * since that draws in its place (`useShownWait`). */
export const WAIT_HELD_MS = 400;

/** Where one wait's line is: not waiting, waiting but not shown yet, or
 * shown with its words. Each step to another place is a new object, which
 * its timer is for. */
export type ShownWait<A> =
  | { readonly phase: "idle" }
  | { readonly phase: "pending" }
  | { readonly phase: "shown"; readonly value: A };

/** How long the line stays where it is before `passed` may move it on:
 * waiting, its delay; shown, its minimum; idle, for ever. */
export const shownWaitFor = <A>(state: ShownWait<A>, after: number): number | null =>
  state.phase === "pending" ? after : state.phase === "shown" ? WAIT_HELD_MS : null;

/**
 * The line's next place, given what its wait says now (`value`, null once it
 * ended), whether the line has stayed where it is its time (`shownWaitFor`),
 * and its delay. Returns `state` itself when nothing changes, so a render can
 * step it every time. A delay of 0 shows at once, also a wait already in its
 * delay: a line that goes on from one already on screen, or a press.
 */
export function stepShownWait<A>(
  state: ShownWait<A>,
  value: A | null,
  passed: boolean,
  after: number,
): ShownWait<A> {
  switch (state.phase) {
    case "idle":
      if (value === null) return state;
      return after <= 0 ? { phase: "shown", value } : { phase: "pending" };
    case "pending":
      if (value === null) return { phase: "idle" };
      // A delay that became 0 (a press asked for it) ends now.
      return passed || after <= 0 ? { phase: "shown", value } : state;
    case "shown":
      if (value === null) return passed ? { phase: "idle" } : state;
      return value === state.value ? state : { phase: "shown", value };
  }
}

/** What the line shows: its words, or null while it shows nothing. */
export const shownOf = <A>(state: ShownWait<A>): A | null =>
  state.phase === "shown" ? state.value : null;

/**
 * What a wait's line shows now, by the one rule (`stepShownWait`): null
 * through the delay, then the wait's words, held their minimum once the wait
 * ends while this stays drawn. A part that stops drawing it as what it waited
 * for arrives holds nothing back. `value` is compared by identity: words.
 * Its time is a timer per place, started as the line gets there: the timer
 * firing is the signal, and no clock is read.
 */
export function useShownWait<A>(value: A | null, after = WAIT_SHOWN_AFTER_MS): A | null {
  const [state, setState] = useState<ShownWait<A>>(() =>
    stepShownWait<A>({ phase: "idle" }, value, false, after),
  );
  const [passedFor, setPassedFor] = useState<ShownWait<A> | null>(null);
  const wait = shownWaitFor(state, after);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one timer per place, started as the line gets there
  useEffect(() => {
    if (wait === null) return;
    const timer = setTimeout(() => setPassedFor(state), wait);
    return () => clearTimeout(timer);
  }, [state]);
  const next = stepShownWait(state, value, passedFor === state, after);
  if (next !== state) setState(next);
  return shownOf(next);
}
