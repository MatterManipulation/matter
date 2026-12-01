import { useEffect, useRef } from "react";

/** Runs `act` each time `shown` becomes true, and only then. `act` is read as
 * it is at that moment, so a caller that passes a new function on every
 * render doesn't run it again: Settings asked main for updates on every
 * render that way, and each answer drew it again. */
export function useWhenShown(shown: boolean, act: () => void): void {
  const latest = useRef(act);
  latest.current = act;
  useEffect(() => {
    if (shown) latest.current();
  }, [shown]);
}
