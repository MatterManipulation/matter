// Matter's motion tokens (tokens.css) read where the page animates from script.

import { flushSync } from "react-dom";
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

/** A small bar's card leaving: it rises a little and fades, then `then` runs. */
function leaving(card: HTMLElement, then: () => void): Animation {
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
  };
  motion.finished.then(done, done);
  return motion;
}

/** The small bar's card goes: the mark leaves it for its own place, and it
 * rises a little and fades, then `then` runs, which takes it away. It takes no
 * second press on its way, and one gone meanwhile has nothing left to take away. Still, or with
 * no card, `then` runs at once; if the card is still there after (its owner kept it), it shows
 * again as it was. */
export function leaveToMark(card: HTMLElement | null, then: () => void) {
  if (!card || motionStill()) return then();
  if (card.inert) return;
  card.inert = true;
  const seat = seatOf(card);
  markSeat.leave(seat);
  const motion = leaving(card, () => {
    if (!card.isConnected) return;
    // Drawn at once: a card on its way out never shows again first.
    flushSync(then);
    if (!card.isConnected) return;
    motion.cancel();
    card.inert = false;
    if (seat && markSeat.get() === null) markSeat.take(seat);
  });
}

/** A question's card taken off the page, as its answer is taken: a picture of
 * it leaves where it was, as a card put away does (`leaveToMark`), with
 * nothing that was typed in it. Called as the card goes. One that left by
 * itself, or gave its place to another card, leaves nothing. */
export function leaveAnswered(card: HTMLElement) {
  if (card.inert || motionStill()) return;
  const picture = card.cloneNode(true) as HTMLElement;
  picture.inert = true;
  picture.ariaHidden = "true";
  picture.dataset.left = "";
  for (const name of ["id", "role", "aria-modal", "data-matter-overlay"])
    picture.removeAttribute(name);
  for (const field of picture.querySelectorAll<HTMLInputElement>("input, textarea")) {
    field.defaultValue = "";
    field.value = "";
  }
  for (const seat of picture.querySelectorAll("[data-mark-seat]"))
    seat.removeAttribute("data-mark-seat");
  // A long question stays scrolled to where the person read it.
  const parts = [...card.querySelectorAll("*")];
  const scrolled = parts.flatMap(({ scrollTop }, at) => (scrollTop > 0 ? [[at, scrollTop]] : []));
  // Once the page is drawn without it, and before the person sees that.
  queueMicrotask(() => {
    if (card.isConnected || markSeat.get() !== null) return;
    document.body.append(picture);
    const copies = picture.querySelectorAll("*");
    for (const [at = 0, top = 0] of scrolled) copies[at]?.scrollTo({ top, behavior: "instant" });
    leaving(picture, () => picture.remove());
  });
}
