import { KEYBOARD_LEAST, keyboardGoes } from "@matter/ui/host";

declare global {
  interface Window {
    /** A phone's keyboard as the shell sees it: how high its top is over the
     * page's foot, and how tall the page is without it. The heights are evenly
     * spread over `ms` from `start` (as `Date.now()`); with no `ms`, the one it
     * rests at. `end` is where it comes to rest, where that isn't the last of
     * the heights: told one at a time, or under a finger that drags it.
     * Answers whether the page makes its room itself: it does while
     * the field with the focus stands at its foot. Else the shell takes the
     * room off the page's height, at once. */
    matterKeyboard?: (
      heights: readonly number[],
      page: number,
      ms?: number,
      start?: number,
      end?: number,
    ) => boolean;
  }
}

/** What stands at the page's foot in the hand, and so on the keyboard: a card too. */
const AT_FOOT = '.matter-dock-foot, .conversation-dock, .nucleus[data-place="bar"], .hand-card';
/** "Scroll to end", over a conversation's box, which it goes with. */
const OVER_BOX = ".conversation-latest";
/** Of those, what a window or a page out of sight has isn't moved. */
const IN_SIGHT = `:is(${AT_FOOT}, ${OVER_BOX}):not([hidden], [hidden] *, [inert], [inert] *)`;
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
  /** The field whose caret is out of sight: an iPhone draws it behind its field while that moves. */
  let careted: HTMLElement | undefined;
  const caret = (shows: boolean) => {
    if (shows) careted?.style.removeProperty("caret-color");
    else if (document.activeElement instanceof HTMLElement) {
      careted = document.activeElement;
      careted.style.setProperty("caret-color", "transparent");
    }
  };
  window.matterKeyboard = (heights, page, ms = 0, start, end) => {
    const last = heights.at(-1) ?? 0;
    const comes = end ?? last;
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
      const ways = (over.length === 1 ? [...over, ...over] : over).map(
        (height) => `calc(var(--safe-bottom) - max(var(--system-bottom), ${height}px))`,
      );
      moving = [...document.querySelectorAll(IN_SIGHT)].map((each) => {
        // It stands in the middle by a translation of its own (conversation.css).
        const across = each.matches(OVER_BOX) ? "-50%" : "0";
        const translate = ways.map((way) => `${across} ${way}`);
        const motion = each.animate({ translate }, { duration: ms, fill: "both" });
        if (start !== undefined) motion.startTime = start - Date.now() + performance.now();
        return motion;
      });
    };
    place();
    if (ms === 0 || follows) caret(ms === 0);
    // It goes by moving, or is gone, over the page it rested over: as a phone turns, one that
    // rests lower is another one, and none is said for a moment.
    const goes = rested.page === page && (ms > 0 || last < 1);
    if (goes && rested.height - comes > KEYBOARD_LEAST) {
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
    caret(true);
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

/** A finger that rests longer holds, and one that goes further than this scrolls or drags. */
const TAP_MS = 450;
const TAP_SLOP = 10;
/** How long after a finger lifts the mouse's press it stands for may come. */
const PRESS_MS = 150;

/**
 * Lets a field's focus go, and the keyboard with it, at a tap on the page
 * beside it, until the returned stop: an iPhone does neither itself. A part
 * that keeps the focus where it is, as a terminal's screen does, says so at
 * the mouse's press, which a tap ends in. An iPhone leaves that press out when
 * the tap changed what the page shows, a button's hover too: the finger's own
 * tap counts then, unless a part answers that itself, which it says at the
 * finger's press or its touch's end (`preventDefault`). A tap that gave a field
 * the focus, as on a slide's words, is no tap beside it.
 */
export function closesKeyboardByTap(): () => void {
  let down: { id: number; at: number; x: number; y: number } | undefined;
  let owed: ReturnType<typeof setTimeout> | undefined;
  /** What had the focus as the press came, and what a part may have answered of it. */
  let before: { held: Element | null; told: Event[] } | undefined;
  const beside = (target: EventTarget | null) => {
    if (before && before.held !== document.activeElement) return;
    if (target instanceof Element && !target.closest(OWN_TAP)) leaveField();
  };
  const tappedBeside = (target: EventTarget | null) => {
    if (!before?.told.some((event) => event.defaultPrevented)) beside(target);
  };
  // Heard on its way down too: a part may keep it to itself, as a terminal does.
  const pressed = () => clearTimeout(owed);
  const press = (event: MouseEvent) => {
    if (!event.defaultPrevented) beside(event.target);
  };
  const touch = (event: PointerEvent) => {
    const { pointerId: id, pointerType, isPrimary, timeStamp: at, clientX: x, clientY: y } = event;
    clearTimeout(owed);
    before = { held: document.activeElement, told: [event] };
    down = pointerType === "touch" && isPrimary ? { id, at, x, y } : undefined;
  };
  const lift = ({ pointerId, timeStamp, clientX, clientY, target }: PointerEvent) => {
    const tapped =
      down?.id === pointerId &&
      timeStamp - down.at < TAP_MS &&
      Math.hypot(clientX - down.x, clientY - down.y) < TAP_SLOP;
    down = undefined;
    if (tapped) owed = setTimeout(tappedBeside, PRESS_MS, target);
  };
  // One that scrolls is cancelled, and never lifts.
  const heard = new AbortController();
  const { signal } = heard;
  window.addEventListener("mousedown", pressed, { capture: true, signal });
  window.addEventListener("mousedown", press, { signal });
  window.addEventListener("pointerdown", touch, { capture: true, signal });
  window.addEventListener("pointerup", lift, { capture: true, signal });
  window.addEventListener("touchend", (event) => before?.told.push(event), {
    capture: true,
    passive: true,
    signal,
  });
  return () => {
    clearTimeout(owed);
    heard.abort();
  };
}
