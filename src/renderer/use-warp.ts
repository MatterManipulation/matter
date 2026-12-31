import { type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { motionMs, motionStill } from "./motion.ts";

/** Where the mark is drawn: at home in the title row, over the open bar, or
 * in the place a card keeps for it. */
export type MarkSpot = "home" | "bar" | "card";

/** How many steps a warp is drawn from: its curve, not a few straight lines. */
const STEPS = Array.from({ length: 17 }, (_, step) => step / 16);
/** The mark as far open as `open` says, from a point (0) to whole (1): it
 * flattens first, a little wider as it does, and then draws in. */
const figureAt = (open: number): Keyframe => ({
  transform: `scale(${open < 0.5 ? 2.2 * open : 1.1 - 0.2 * (open - 0.5)}, ${open ** 3})`,
});
/** The light it folds into: it gathers and brightens as the mark closes on it. */
const flashAt = (open: number): Keyframe => {
  const light = open === 1 ? 0 : Math.exp(-(((open - 0.14) / 0.24) ** 2));
  return { opacity: light, transform: `scale(${0.55 + 0.45 * light})` };
};
/** Folding, it gathers speed; opening, it settles. */
const folding = (time: number) => 1 - time ** 2;
const opening = (time: number) => 1 - (1 - time) ** 3;

/**
 * The mark going from one spot to another without crossing the page: it folds
 * into a point of light where it is and opens from one where it goes. Answers
 * the spot it is drawn at now, which is `to` once it has folded, and how many
 * times it has opened out of its point (`opened`). Turned back
 * on the way, it opens where it last was told to be. `near`, where the two
 * are one place to the eye (a phone's card starts at the mark), and still
 * (reduced motion, a hidden window), it is simply there.
 */
export function useWarp(
  figure: RefObject<HTMLElement | null>,
  flash: RefObject<HTMLElement | null>,
  to: MarkSpot,
  near: (from: MarkSpot, to: MarkSpot) => boolean,
): { at: MarkSpot; opened: number } {
  const [at, setAt] = useState(to);
  /** Ends the fold on its way, where it then is. */
  const fold = useRef<(() => void) | null>(null);
  const [opened, setOpened] = useState(0);
  const folded = useEffectEvent(() => {
    // Opened in the frame the fold ends in: it never shows whole where it was.
    flushSync(() => {
      setAt(to);
      setOpened((count) => count + 1);
    });
  });
  const nearby = useEffectEvent(near);
  useLayoutEffect(() => {
    if (fold.current || at === to) return;
    const element = figure.current;
    if (!element || motionStill() || nearby(at, to)) return setAt(to);
    const duration = motionMs("--matter-motion-leave", 120);
    const going = element.animate(
      STEPS.map((time) => figureAt(folding(time))),
      { duration, fill: "forwards" },
    );
    const light = flash.current?.animate(
      STEPS.map((time) => flashAt(folding(time))),
      { duration, fill: "forwards" },
    );
    // A window hidden on the way doesn't draw the rest: it ends there.
    const hidden = () => going.finish();
    document.addEventListener("visibilitychange", hidden, { once: true });
    fold.current = () => {
      document.removeEventListener("visibilitychange", hidden);
      going.cancel();
      light?.cancel();
      fold.current = null;
    };
    going.onfinish = () => {
      const end = fold.current;
      fold.current = null;
      folded();
      // Opening there by now, or simply there.
      end?.();
    };
  }, [at, to, figure, flash]);
  useLayoutEffect(() => {
    if (opened === 0 || motionStill()) return;
    const duration = motionMs("--matter-motion-move", 220);
    figure.current?.animate(
      STEPS.map((time) => figureAt(opening(time))),
      { duration },
    );
    flash.current?.animate(
      STEPS.map((time) => flashAt(opening(time))),
      { duration },
    );
  }, [opened, figure, flash]);
  // Gone with the page, it folds no more.
  useLayoutEffect(() => () => fold.current?.(), []);
  return { at, opened };
}
