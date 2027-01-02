// The one motion of a window's pages in the hand (`SidebarLayout`): the list,
// the item over it, the end panel over that. Where it stands is one number,
// 0 at the list, 1 at the item, 2 at the end panel, whatever moves it: a tap,
// a finger, the system's Back.

/** A tap's motion, and the least one let go of takes. */
const TAP_MS = 280;
const LEAST_MS = 120;
const EASE = "cubic-bezier(.32,.72,0,1)";
/** How much of its way that curve goes at first, for the time it takes: what
 * is let go of leaves at the finger's speed. */
const EASE_START = 0.72 / 0.32;
/** Reduced motion: a cross-fade. */
const FADE_MS = 160;
/** How far a page gives way to the one over it, and how dim it is there. */
const GIVES_WAY = 0.25;
const DIMMED = 0.5;

/** A page's elements: the box that moves and cuts, and in it what moves back
 * within the box, so a page under another ends where that one starts with
 * nothing painted between them. The end panel is under none. */
export interface PageParts {
  readonly box: HTMLElement;
  readonly words?: HTMLElement | undefined;
}

/** The pages held where they are, until let go or until something else moves them. */
export interface PageGrip {
  readonly at: number;
  /** The pages it is between: Back's way is to `low`. */
  readonly low: number;
  readonly high: number;
  follow(at: number): void;
  /** Lets go, to `low` or `high`, at `speed` (pages a millisecond). */
  release(to: number, speed?: number): void;
}

type Style = Partial<Record<"transform" | "opacity", string>>;
const slid = (share: number): string => `translate3d(${+(share * 100).toFixed(3)}%,0,0)`;

/** How page `index` stands with the motion `at`: its box, then its words. */
function pose(index: number, at: number, fade: boolean): readonly [Style, Style] {
  const off = Math.max(-1, Math.min(1, index - at));
  if (fade) return [{ opacity: `${1 - Math.abs(off)}` }, {}];
  const under = Math.max(0, -off);
  return [
    { transform: slid(off) },
    { transform: slid(under * (1 - GIVES_WAY)), opacity: `${1 - under * DIMMED}` },
  ];
}

/** The motion of `layout`'s pages, `parts` in their order. Moving, it says so
 * on the layout (`data-page-moving`) and each page in it (`data-in-motion`);
 * at rest it leaves nothing on them. `landed` hears where a grip let go. */
export function pageMotion(
  layout: () => HTMLElement | null,
  parts: () => readonly (PageParts | undefined)[],
  landed: (to: number, speed: number) => void,
) {
  let at = 0;
  let from = 0;
  let to = 0;
  let fade = false;
  let motions: Animation[] = [];
  let marked: readonly HTMLElement[] = [];
  let grip: PageGrip | undefined;

  const now = () => {
    const timing = motions[0]?.effect?.getComputedTiming();
    return timing ? from + (to - from) * (timing.progress ?? 0) : at;
  };
  const each = (visit: (element: HTMLElement, index: number, words: 0 | 1) => void) => {
    for (const [index, page] of parts().entries()) {
      if (!page || !marked.includes(page.box)) continue;
      visit(page.box, index, 0);
      if (page.words) visit(page.words, index, 1);
    }
  };
  const draw = () => {
    each((element, index, words) => Object.assign(element.style, pose(index, at, fade)[words]));
  };
  /** Draws the pages between `low` and `high`, which move from here on. */
  const start = (low: number, high: number) => {
    const moves = parts().flatMap((page, index) =>
      page && index >= Math.floor(low) && index <= Math.ceil(high) ? [page.box] : [],
    );
    if (marked.length === 0)
      fade = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    marked = [...new Set([...marked, ...moves])];
    for (const box of marked) box.dataset.inMotion = "";
    const element = layout();
    if (element) element.dataset.pageMoving = "";
  };
  /** Stops it where it is, drawn there. */
  const stop = () => {
    at = now();
    draw();
    for (const motion of motions) motion.cancel();
    motions = [];
    grip = undefined;
  };
  const put = (next: number) => {
    for (const motion of motions) motion.cancel();
    motions = [];
    grip = undefined;
    at = next;
    each((element) => {
      element.style.transform = "";
      element.style.opacity = "";
    });
    for (const box of marked) delete box.dataset.inMotion;
    marked = [];
    delete layout()?.dataset.pageMoving;
  };
  return {
    moving: () => marked.length > 0,
    /** At `next` at once. */
    put,
    /** From where it is to `next`, let go at `speed`. */
    settle(next: number, speed = 0) {
      if (marked.length > 0) stop();
      const way = Math.abs(next - at);
      // Past a whole page there is no one motion: the page is just there, as it
      // is where nothing animates (a quark's own tests, in jsdom).
      const animates = typeof Element.prototype.animate === "function";
      if (way === 0 || way > 1 || !animates) return put(next);
      start(Math.min(at, next), Math.max(at, next));
      from = at;
      to = next;
      const duration = fade
        ? FADE_MS
        : speed > 0
          ? Math.min(TAP_MS, Math.max(LEAST_MS, (EASE_START * way) / speed))
          : TAP_MS;
      each((element, index, words) => {
        const [first, last] = [pose(index, from, fade)[words], pose(index, to, fade)[words]];
        if (Object.keys(first).length === 0) return;
        motions.push(
          element.animate([first, last] as Keyframe[], {
            duration,
            easing: fade ? "linear" : EASE,
            fill: "both",
          }),
        );
      });
      const [motion] = motions;
      if (motion) motion.onfinish = () => put(next);
    },
    /** Takes hold of the pages where they are, moving or not. */
    hold(): PageGrip {
      // At rest, it is Back's way from the page shown.
      const ends = (
        motions.length > 0
          ? [Math.floor(Math.min(from, to)), Math.ceil(Math.max(from, to))]
          : [Math.ceil(at) - 1, Math.ceil(at)]
      ) as readonly [number, number];
      if (marked.length > 0) stop();
      start(...ends);
      const held: PageGrip = {
        at,
        low: ends[0],
        high: ends[1],
        follow(next) {
          if (grip !== held) return;
          at = Math.max(ends[0], Math.min(ends[1], next));
          draw();
        },
        release(next, speed = 0) {
          if (grip === held) landed(next, speed);
        },
      };
      grip = held;
      draw();
      return held;
    },
  };
}
