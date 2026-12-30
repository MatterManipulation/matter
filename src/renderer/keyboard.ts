import { KEYBOARD_LEAST, keyboardGoes } from "@matter/ui/host";

declare global {
  interface Window {
    /** A phone's keyboard as the shell sees it: how high its top is over the
     * page's foot, and how tall the page is without it. The heights are evenly
     * spread over `ms` from `start` (as `Date.now()`); with no `ms`, the one it
     * rests at. Answers whether the page makes its room itself: it does while
     * the field with the focus stands at its foot. Else the shell takes the
     * room off the page's height, at once. */
    matterKeyboard?: (
      heights: readonly number[],
      page: number,
      ms?: number,
      start?: number,
    ) => boolean;
  }
}

/** What stands at the page's foot in the hand, and so on the keyboard. */
const AT_FOOT = '.matter-dock-foot, .conversation-dock, .nucleus[data-place="bar"]';
/** Of those, what a window or a page out of sight has isn't moved. */
const IN_SIGHT = `:is(${AT_FOOT}):not([hidden], [hidden] *, [inert], [inert] *)`;
/** What answers a tap itself, and the bar and the box, which the field is part of. */
const OWN_TAP =
  'a, button, input, textarea, select, label, summary, [contenteditable], [role="button"], [role="tab"], [role="option"], [role="switch"], [role="slider"], [role^="menuitem"], canvas, .matter-dock, .conversation-dock';

/** A page left shorter than this draws its short form, which asks its height (dock.css, compact.css). */
const SHORT_PAGE = 360;

/**
 * Moves what stands at the page's foot with the keyboard, until the returned
 * stop: by its own curve, off the page's main thread, which would come late.
 * The keyboard's room is the page's own bottom inset, taken once it is up and
 * given back once it is gone, in the frame that has nothing left to move. So
 * nothing is laid out while it moves.
 */
export function followKeyboard(): () => void {
  const root = document.documentElement.style;
  let moving: readonly Animation[] = [];
  /** How high it stood when it last rested, over a page how tall. */
  let rested = { height: 0, page: 0 };
  let place = () => {};
  const placed = () => place();
  const stop = () => {
    for (const each of moving) each.cancel();
    moving = [];
  };
  window.matterKeyboard = (heights, page, ms = 0, start) => {
    const last = heights.at(-1) ?? 0;
    const follows =
      document.activeElement?.closest(AT_FOOT) != null && page - Math.max(...heights) > SHORT_PAGE;
    place = () => {
      stop();
      // The shell may have taken the room off the page's height.
      const taken = Math.max(0, page - window.innerHeight);
      document.documentElement.toggleAttribute("data-keyboard-took", taken > KEYBOARD_LEAST);
      const over = heights.map((height) => height - taken);
      if (ms === 0) {
        if (last < 1 || (over[0] ?? 0) < 1) root.removeProperty("--safe-bottom");
        else if (follows) root.setProperty("--safe-bottom", `${over[0]}px`);
        return;
      }
      // Gone as it moves, it has its room until it rests.
      if (Math.max(...over) < 1 && !root.getPropertyValue("--safe-bottom")) return;
      // The keyboard covers the system's own bar, which the foot keeps clear of. One height
      // is both ends of its step: alone, it would set out from the page's foot.
      const translate = (over.length === 1 ? [...over, ...over] : over).map(
        (height) => `0 calc(var(--safe-bottom) - max(var(--system-bottom), ${height}px))`,
      );
      moving = [...document.querySelectorAll(IN_SIGHT)].map((each) => {
        const motion = each.animate({ translate }, { duration: ms, fill: "both" });
        if (start !== undefined) motion.startTime = start - Date.now() + performance.now();
        return motion;
      });
    };
    place();
    // It goes by moving, or is gone, over the page it rested over: as a phone turns, one that
    // rests lower is another one, and none is said for a moment.
    const goes = rested.page === page && (ms > 0 || last < 1);
    if (goes && rested.height - last > KEYBOARD_LEAST) {
      rested = { height: 0, page };
      // What the page does as it goes comes after its first step, not before.
      requestAnimationFrame(() => setTimeout(keyboardGoes));
    } else if (ms === 0) rested = { height: last, page };
    return follows;
  };
  window.addEventListener("resize", placed);
  return () => {
    window.removeEventListener("resize", placed);
    delete window.matterKeyboard;
    stop();
    root.removeProperty("--safe-bottom");
    document.documentElement.removeAttribute("data-keyboard-took");
  };
}

/** Lets the focus go where a field has it, a quark's own hidden one too. */
export function leaveField(): void {
  const held = document.activeElement;
  if (!(held instanceof HTMLElement)) return;
  if (held.isContentEditable || held.matches("input, textarea")) held.blur();
}

/**
 * Lets a field's focus go, and the keyboard with it, at a tap on the page
 * beside it, until the returned stop: an iPhone does neither itself. A finger
 * that scrolls, drags or holds presses no mouse button. A part that keeps the
 * focus where it is, as a terminal's screen does, says so itself.
 */
export function closesKeyboardByTap(): () => void {
  const tapped = (event: MouseEvent) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    if (!event.target.closest(OWN_TAP)) leaveField();
  };
  window.addEventListener("mousedown", tapped);
  return () => window.removeEventListener("mousedown", tapped);
}
