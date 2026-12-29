// A finger held on a thing opens its menu, as a right click does at the desk.
import type { TouchEvent as ReactTouchEvent } from "react";

/** A little under a browser's own long press, which selects words. */
const HOLD_MS = 450;
/** A finger that moves this far scrolls or drags. */
const HOLD_SLOP = 10;

/** Touches a thing has taken: one in another opens the inner one's menu alone. */
const taken = new WeakSet<Event>();

/** From a touch's start on a thing: calls `held` once the finger has rested
 * there. That touch then clicks, scrolls and selects nothing. */
export function holdFrom(event: ReactTouchEvent<HTMLElement>, held: () => void): void {
  const { nativeEvent, currentTarget: thing, target } = event;
  const [first] = nativeEvent.touches;
  if (taken.has(nativeEvent) || nativeEvent.touches.length !== 1 || !first) return;
  taken.add(nativeEvent);
  const { clientX: x, clientY: y } = first;
  let opened = false;
  thing.dataset.holding = "";
  const over = () => {
    clearTimeout(timer);
    delete thing.dataset.holding;
    target.removeEventListener("touchmove", moved);
    target.removeEventListener("touchend", ended);
    target.removeEventListener("touchcancel", ended);
  };
  const timer = setTimeout(() => {
    opened = true;
    held();
  }, HOLD_MS);
  const moved = (move: Event) => {
    if (opened) return move.cancelable ? move.preventDefault() : undefined;
    const { touches } = move as TouchEvent;
    const [at] = touches;
    if (!at || touches.length > 1 || Math.hypot(at.clientX - x, at.clientY - y) >= HOLD_SLOP)
      over();
  };
  const ended = (end: Event) => {
    if (opened && end.cancelable) end.preventDefault();
    over();
  };
  // On what was touched, which hears its touch to the end even once it is gone.
  target.addEventListener("touchmove", moved, { passive: false });
  target.addEventListener("touchend", ended, { passive: false });
  target.addEventListener("touchcancel", ended);
}
