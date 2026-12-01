import { useEffect, useEffectEvent, useRef } from "react";
import { useOnScreen } from "../on-screen.ts";

/** Tells `caughtUp` once for each later entry the person has read to: while
 * the conversation is in view (a hidden window isn't), Matter's page is
 * shown, and they follow its end. */
export function useCaughtUp(
  section: HTMLElement | null,
  following: boolean,
  caughtUp: { at: number; onCaughtUp(at: number): void } | undefined,
) {
  const inView = useOnScreen(caughtUp ? section : null);
  const told = useRef(0);
  const tell = useEffectEvent((at: number) => caughtUp?.onCaughtUp(at));
  const at = caughtUp?.at ?? 0;
  useEffect(() => {
    const check = () => {
      if (!inView || !following || document.visibilityState !== "visible" || at <= told.current)
        return;
      told.current = at;
      tell(at);
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [inView, following, at]);
}
