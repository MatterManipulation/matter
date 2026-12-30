import { useEffect, useEffectEvent } from "react";

/** How far along the bar a finger goes to switch windows, and how much more
 * across than up or down. */
const SWIPE_LEAST = 48;
const SWIPE_LEVEL = 2;

/** The bar's parts a swipe starts on: the mark, a page's field and act, home's,
 * and a conversation's box at rest. */
const BAR =
  '.nucleus[data-place="bar"], .matter-dock, .conversation-composer[data-rest]:not([hidden] *)';
/** What in the bar takes a finger's way across itself, or is no part of it. */
const OWN = 'input[type="range"], canvas, [role="listbox"], [role="menu"], [role="dialog"]';

/** Whether what is under a finger scrolls across, up to the bar's edge. */
function scrollsAcross(from: Element, bar: Element): boolean {
  for (let at: Element | null = from; at && at !== bar.parentElement; at = at.parentElement)
    if (at.scrollWidth > at.clientWidth && /auto|scroll/.test(getComputedStyle(at).overflowX))
      return true;
  return false;
}

/** Whether a swipe may start on `target`: on the bar, on nothing that takes
 * the finger's way itself, and not while the person types there. */
function swipes(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const bar = target.closest(BAR);
  // The bar's own part alone: the window round it is a dialog too.
  if (!bar || bar.contains(target.closest(OWN))) return false;
  const held = document.activeElement;
  if (held?.matches("input, textarea, [contenteditable]") && bar.contains(held)) return false;
  return !scrollsAcross(target, bar);
}

/** In the hand (`on`), a finger's way along the bar: `step` hears 1 for the next
 * window, as the finger goes to the left, and -1 for the one before. A browser
 * that takes the finger for a scroll cancels it. */
export function useBarSwipe(on: boolean, step: (way: 1 | -1) => void) {
  const stepped = useEffectEvent(step);
  useEffect(() => {
    if (!on) return;
    let from: { x: number; y: number } | undefined;
    const start = (event: TouchEvent) => {
      const touch = event.touches[0];
      from =
        touch && event.touches.length === 1 && swipes(event.target)
          ? { x: touch.clientX, y: touch.clientY }
          : undefined;
    };
    const end = (event: TouchEvent) => {
      const touch = event.changedTouches[0];
      const began = from;
      from = undefined;
      if (!began || !touch) return;
      const across = touch.clientX - began.x;
      const down = touch.clientY - began.y;
      if (Math.abs(across) <= SWIPE_LEAST) return;
      if (Math.abs(across) < Math.abs(down) * SWIPE_LEVEL) return;
      stepped(across < 0 ? 1 : -1);
    };
    const cancel = () => {
      from = undefined;
    };
    const passive = { passive: true } as const;
    document.addEventListener("touchstart", start, passive);
    document.addEventListener("touchend", end, passive);
    document.addEventListener("touchcancel", cancel, passive);
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", cancel);
    };
  }, [on]);
}
