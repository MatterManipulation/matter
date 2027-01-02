import { observePageMove } from "./observe-page-move.ts";
import { WINDOW_ARRIVAL } from "./pour.ts";
import { WINDOW_FLIGHT } from "./WindowMotion.tsx";
import { clipsOf, pageClip } from "./web-clip.ts";

/** A window's own motions, as it forms or flies back from the tray: a page
 * can't be faded or scaled along with it, so it shows once they end. */
const WINDOW_MOTIONS: readonly string[] = [WINDOW_ARRIVAL.id, WINDOW_FLIGHT];

/** Where a page no place draws rests: out of sight, where Chromium draws
 * none of it (its scripts run on), at the size it last had, so it lays
 * nothing out again when it is back. */
const PARKED = { left: "-100000px", top: "0px" };

/** The animations running on `slot` or an ancestor, which move it without a
 * layout: only those that end, as one that never does would wake every frame
 * for a slot it may not move. */
const motionsOver = (slot: HTMLElement): Animation[] =>
  slot.ownerDocument.getAnimations().filter((animation) => {
    const effect = animation.effect;
    return (
      animation.playState === "running" &&
      effect instanceof KeyframeEffect &&
      effect.getComputedTiming().endTime !== Infinity &&
      !!effect.target?.contains(slot)
    );
  });

/** Whether a place is drawn: not while its window is put away (minimized,
 * behind another's tab), nor hidden by a style of its own or an ancestor's. A
 * page is parked while its place isn't, and keeps no focus there. Nor while
 * its window's pages move (`SidebarLayout` in the hand): drawn above the
 * window, it would lie over the list. */
export const isDrawn = (slot: HTMLElement): boolean =>
  !slot.closest("[data-page-moving]") &&
  slot.checkVisibility({ visibilityProperty: true, opacityProperty: true });

/** A frame exactly over `slot`, clipped as the slot's ancestors clip it; or
 * parked, while none of the slot is drawn or its window is in a motion of its own. */
function placeOver(slot: HTMLElement, motions: readonly Animation[]): Record<string, string> {
  if (!isDrawn(slot)) return PARKED;
  if (motions.some((motion) => WINDOW_MOTIONS.includes(motion.id))) return PARKED;
  const box = slot.getBoundingClientRect();
  if (!box.width || !box.height) return PARKED;
  return {
    left: `${box.x}px`,
    top: `${box.y}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    clipPath: pageClip(box, clipsOf(slot)),
  };
}

/** The frame's style at `at`: over its slot in its layer, or parked. */
const styleAt = (at: Placed | undefined, motions: readonly Animation[]) => ({
  ...(at ? placeOver(at.slot, motions) : PARKED),
  zIndex: at ? `${at.layer}` : "",
  opacity: at?.outOfSight ? "0" : "",
  pointerEvents: at?.outOfSight ? "none" : "",
});

/** What sizes a page at `at`: its slot and the ancestors that clip it now. */
const sizedBy = (at: Placed | undefined): readonly Element[] =>
  at ? [at.slot, ...clipsOf(at.slot).map((clip) => clip.element)] : [];

const sameElements = (a: readonly Element[], b: readonly Element[]) =>
  a.length === b.length && a.every((each, at) => each === b[at]);

/** Where a page is drawn: over `slot`, in that layer of the windows' stacking.
 * Out of sight, it is drawn there fully transparent and takes no pointer, and
 * its page goes on drawing. */
export interface Placed {
  readonly slot: HTMLElement;
  readonly layer: number;
  readonly outOfSight: boolean;
}

/**
 * Keeps `frame` over the slot it was last put at, in that layer. It alone
 * writes the frame's geometry. The engine puts it
 * again at each change of the host's layout and each scroll around the slot;
 * between those it hears the slot's own size and its clipping ancestors'
 * (ResizeObserver), its position (`observePageMove`), and each frame of an
 * animation that ends on the slot or an ancestor. Nothing runs at rest.
 */
export function pagePlacement(frame: HTMLElement): {
  /** Draws the frame over a slot, or parks it with none. */
  put(at: Placed | undefined): void;
  stop(): void;
} {
  let at: Placed | undefined;
  let nextFrame: number | undefined;
  /** What the ResizeObserver watches: the slot and the ancestors that clip it now. */
  let watched: readonly Element[] = [];
  let stopMoves = () => {};
  const follow = () => {
    const motions = at ? motionsOver(at.slot) : [];
    // A style set to what it is changes nothing: Chromium records no write.
    Object.assign(frame.style, styleAt(at, motions));
    if (motions.length > 0 && nextFrame === undefined)
      nextFrame = requestAnimationFrame(() => {
        nextFrame = undefined;
        follow();
      });
  };
  const sizes = new ResizeObserver(() => {
    // A slot with no box had no position to watch: watch from where it is now.
    stopMoves();
    stopMoves = at ? observePageMove(at.slot, follow) : () => {};
    follow();
  });
  const unwatch = () => {
    sizes.disconnect();
    watched = [];
    stopMoves();
    stopMoves = () => {};
    if (nextFrame !== undefined) cancelAnimationFrame(nextFrame);
    nextFrame = undefined;
  };
  return {
    put(next) {
      const wanted = sizedBy(next);
      if (!sameElements(wanted, watched)) {
        unwatch();
        watched = wanted;
        for (const element of wanted) sizes.observe(element);
      }
      at = next;
      follow();
    },
    stop: unwatch,
  };
}
