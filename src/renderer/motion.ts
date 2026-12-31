// Matter's motion tokens (tokens.css) read where the page animates from script.

import { markSeat, seatOf } from "./mark-seat.ts";

/** A motion token's value as the stylesheet sets it (`--matter-ease-in`, …). */
export const motionToken = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** A duration token in milliseconds; the stylesheet's build may write it in seconds. */
export function motionMs(name: string, fallback: number): number {
  const value = motionToken(name);
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return fallback;
  return value.endsWith("ms") ? amount : amount * 1000;
}

/** No motion under reduced motion, none while Matter's window is hidden, and
 * none where the page can't animate an element, as in a test's document. */
export const motionStill = () =>
  typeof Element.prototype.animate !== "function" ||
  document.visibilityState !== "visible" ||
  (typeof matchMedia === "function"
    ? matchMedia("(prefers-reduced-motion: reduce)").matches
    : true);

/** The small bar's card goes: the mark leaves it for its own place, and it
 * rises a little and fades, then `then` runs, which takes it away. It takes no
 * second press on its way. Still, or with no card, `then` runs at once; if the card is still
 * there after (its owner kept it), it shows again as it was. */
export function leaveToMark(card: HTMLElement | null, then: () => void) {
  if (!card || motionStill()) return then();
  card.inert = true;
  const seat = seatOf(card);
  markSeat.leave(seat);
  const motion = card.animate(
    [
      { opacity: 1, transform: "none" },
      { opacity: 0, transform: "translateY(-8px) scale(0.97)" },
    ],
    {
      duration: motionMs("--matter-motion-leave", 120),
      easing: motionToken("--matter-ease-in") || "ease-in",
      fill: "forwards",
    },
  );
  // A window hidden on the way doesn't draw the rest: it ends there.
  const hidden = () => motion.finish();
  document.addEventListener("visibilitychange", hidden, { once: true });
  const done = () => {
    document.removeEventListener("visibilitychange", hidden);
    then();
    requestAnimationFrame(() => {
      if (!card.isConnected) return;
      motion.cancel();
      card.inert = false;
      if (seat && markSeat.get() === null) markSeat.take(seat);
    });
  };
  motion.finished.then(done, done);
}
