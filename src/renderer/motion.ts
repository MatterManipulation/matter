// Matter's motion tokens (tokens.css) read where the page animates from script.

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

/** Media query for reduced motion. */
export const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/** Whether the person asked for less motion right now. */
export const prefersStill = () =>
  typeof matchMedia === "function" && matchMedia(REDUCED_MOTION).matches;

/** No motion under reduced motion, none while Matter's window is hidden, and
 * none where the page can't animate an element, as in a test's document. */
export const motionStill = () =>
  typeof Element.prototype.animate !== "function" ||
  document.visibilityState !== "visible" ||
  (typeof matchMedia === "function" ? matchMedia(REDUCED_MOTION).matches : true);

/** A card hanging from the mark goes back into it: it rises a little and
 * fades, then `then` runs, which takes it away. It takes no second press on
 * its way. Still, or with no card, `then` runs at once; if the card is still
 * there after (its owner kept it), it shows again as it was. */
export function leaveToMark(card: HTMLElement | null, then: () => void) {
  if (!card || motionStill()) return then();
  card.inert = true;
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
    });
  };
  motion.finished.then(done, done);
}
