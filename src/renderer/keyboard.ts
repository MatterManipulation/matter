declare global {
  interface Window {
    /** A phone's keyboard as the shell sees it move: how high its top is over
     * the page's foot, and how tall the page is without it. The heights are
     * evenly spread over `ms` from `start` (as `Date.now()`), or the one it has
     * now. Answers whether the field with the focus goes with it: the page then
     * keeps its size until the keyboard is up, and has room at once where not. */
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
/** What answers a tap itself, and the bar and the box, which the field is part of. */
const OWN_TAP =
  'a, button, input, textarea, select, label, summary, [contenteditable], [role="button"], [role="tab"], [role="option"], [role="switch"], [role="slider"], [role^="menuitem"], canvas, .matter-dock, .conversation-dock';

/**
 * Moves what stands at the page's foot with the keyboard, until the returned
 * stop: by its own curve, off the page's main thread, which would come late.
 * The page itself takes its new size once: after the keyboard is up, and
 * before it goes. That size and what is left to move change in one frame, so
 * the bar stays where it is.
 */
export function followKeyboard(): () => void {
  let moving: readonly Animation[] = [];
  let place = () => {};
  const placed = () => place();
  const stop = () => {
    for (const each of moving) each.cancel();
    moving = [];
  };
  window.matterKeyboard = (heights, page, ms = 0, start) => {
    place = () => {
      stop();
      const taken = page - window.innerHeight;
      if (Math.max(...heights) - Math.max(taken, 0) < 1) return;
      // The keyboard covers the system's own bar, which the foot keeps clear of.
      const foot = `var(--safe-bottom) + ${taken}px`;
      const translate = heights.map((height) => `0 calc(${foot} - max(${foot}, ${height}px))`);
      moving = [...document.querySelectorAll(AT_FOOT)].map((each) => {
        const motion = each.animate({ translate }, { duration: ms, fill: "both" });
        if (start !== undefined) motion.startTime = start - Date.now() + performance.now();
        return motion;
      });
    };
    place();
    return document.activeElement?.closest(AT_FOOT) != null;
  };
  window.addEventListener("resize", placed);
  return () => {
    window.removeEventListener("resize", placed);
    delete window.matterKeyboard;
    stop();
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
