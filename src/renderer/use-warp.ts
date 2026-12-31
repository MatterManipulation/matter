import { type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { WarpLean } from "./mark-place.ts";
import { motionStill } from "./motion.ts";

/** Where the mark is drawn: at home in the title row, over the open bar, or
 * in the place a card keeps for it. */
export type MarkSpot = "home" | "bar" | "card";

/** Folding is quick; opening takes its time, so the mark is seen to settle. */
const FOLD_MS = 140;
const OPEN_MS = 300;

/** How many steps a warp is drawn from: its curve, not a few straight lines. */
const STEPS = Array.from({ length: 17 }, (_, step) => step / 16);
/** The mark as far open as `open` says, from a point (0) to whole (1), `x` to
 * the side of its spot: it flattens first, a little wider as it does, and
 * then draws in. */
const figureAt = (open: number, x: number): Keyframe => ({
  transform: `translateX(${x}px) scale(${open < 0.5 ? 2.2 * open : 1.1 - 0.2 * (open - 0.5)}, ${open ** 3})`,
});
/** The light it folds into: it gathers and brightens as the mark closes on
 * it, and stretches the way the mark goes. */
const flashAt = (open: number, x: number): Keyframe => {
  const light = open === 1 ? 0 : Math.exp(-(((open - 0.14) / 0.24) ** 2));
  const size = 0.55 + 0.45 * light;
  return { opacity: light, transform: `translateX(${x}px) scale(${size * (1 + light)}, ${size})` };
};
/** How far open it is, and how far to the side of its spot. */
interface Pose {
  open: number;
  x: number;
}
/** Folding, it gathers speed and leans to `x`, from as it is; opening, it settles from there. */
const folding = (at: typeof figureAt, from: Pose, x: number) =>
  STEPS.map((time) => at(from.open * (1 - time ** 2), from.x + (x - from.x) * time ** 2));
const opened = (time: number, x: number): Pose => ({
  open: 1 - (1 - time) ** 3,
  x: x * (1 - time) ** 3,
});
const opening = (at: typeof figureAt, x: number) =>
  STEPS.map((time) => {
    const pose = opened(time, x);
    return at(pose.open, pose.x);
  });

/**
 * The mark going from one spot to another without crossing the page: it folds
 * into a point of light, leaning a little towards where it goes, and opens
 * from one a little short of there (`lean`). Answers the spot it is drawn at
 * now, which is `to` once it has folded, and how many times it has opened out
 * of its point (`opened`). Turned back as it folds, it opens where it last was
 * told to be, out of the light where that is; as it opens, it folds from as
 * far open as it is. Where the two are one place to
 * the eye (no `lean`: a phone's card starts at the mark), and still (reduced
 * motion, a hidden window), it is simply there.
 */
export function useWarp(
  figure: RefObject<HTMLElement | null>,
  flash: RefObject<HTMLElement | null>,
  to: MarkSpot,
  lean: (from: MarkSpot, to: MarkSpot) => WarpLean | null,
): { at: MarkSpot; opened: number } {
  const [at, setAt] = useState(to);
  /** Ends the fold on its way, where it then is. */
  const fold = useRef<(() => void) | null>(null);
  const [openings, setOpenings] = useState(0);
  /** How far to the side of its spot its light is as it opens. */
  const light = useRef(0);
  /** Its opening, which may still be on its way. */
  const settling = useRef<Animation | null>(null);
  const leaning = useEffectEvent(lean);
  const folded = useEffectEvent((out: number) => {
    light.current = at === to ? out : -(lean(at, to)?.into ?? 0);
    // Opened in the frame the fold ends in: it never shows whole where it was.
    flushSync(() => {
      setAt(to);
      setOpenings((count) => count + 1);
    });
  });
  useLayoutEffect(() => {
    if (fold.current || at === to) return;
    const element = figure.current;
    const way = leaning(at, to);
    if (!element || motionStill() || !way) return setAt(to);
    const so = settling.current;
    const from =
      so?.playState === "running"
        ? opened(Math.min(Number(so.currentTime) / OPEN_MS, 1), light.current)
        : { open: 1, x: 0 };
    const fading = { duration: FOLD_MS, fill: "forwards" } as const;
    const going = element.animate(folding(figureAt, from, way.out), fading);
    const glow = flash.current?.animate(folding(flashAt, from, way.out), fading);
    // A window hidden on the way doesn't draw the rest: it ends there.
    const hidden = () => going.finish();
    document.addEventListener("visibilitychange", hidden, { once: true });
    fold.current = () => {
      document.removeEventListener("visibilitychange", hidden);
      going.cancel();
      glow?.cancel();
      fold.current = null;
    };
    going.onfinish = () => {
      const end = fold.current;
      fold.current = null;
      folded(way.out);
      // Opening there by now, or simply there.
      end?.();
    };
  }, [at, to, figure, flash]);
  useLayoutEffect(() => {
    if (openings === 0 || motionStill()) return;
    settling.current = figure.current?.animate(opening(figureAt, light.current), OPEN_MS) ?? null;
    flash.current?.animate(opening(flashAt, light.current), OPEN_MS);
  }, [openings, figure, flash]);
  // Gone with the page, it folds no more.
  useLayoutEffect(() => () => fold.current?.(), []);
  return { at, opened: openings };
}
