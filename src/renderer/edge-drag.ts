import type { PageGrip } from "@matter/ui/host";

/** How far in from the window's left edge a finger may start. */
const EDGE = 24;
/** How far it goes before its way is decided: across, or down the page. */
const LOCK = 8;
/** How far ahead its speed counts, and how long back that is read. */
const AHEAD_MS = 250;
const SPEED_MS = 80;

/** The window in front, in the hand, and its pages' motion where it has pages. */
interface Front {
  readonly frame: HTMLElement;
  readonly pages: { moving(): boolean; hold(): PageGrip } | undefined;
}

/** Whether what is under a finger, up to `frame`, was scrolled across: its way
 * back is the finger's first. */
function scrolledAcross(from: Element, frame: Element): boolean {
  for (let at: Element | null = from; at && at !== frame; at = at.parentElement)
    if (at.scrollLeft > 0 && /auto|scroll/.test(getComputedStyle(at).overflowX)) return true;
  return false;
}

/**
 * Back by a finger from the window's left edge: the page follows it across,
 * and let go, settles where its place and speed take it. Where Back's next
 * step is no page returning (a place over another, a view's parent, home) none
 * follows, and let go as far and as fast it goes `back`, once. Pages on their
 * way are caught anywhere in it. One that goes down the page first is a
 * scroll's, as is one on what was scrolled across; one on what lies over the
 * window (a sheet, the mark) is that's, and where the system owns the edge it
 * takes the finger itself: all is then as it was. Ends with the answer.
 */
export function followEdge({
  front,
  returns,
  back,
}: {
  front(): Front | undefined;
  /** Whether Back's next step is a page returning (`backStep`). */
  returns(): boolean;
  back(): void;
}): () => void {
  let end = () => {};
  const down = (event: PointerEvent) => {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const at = front();
    if (!at) return;
    const { left, width } = at.frame.getBoundingClientRect();
    const caught = at.pages?.moving() === true;
    const { target } = event;
    if (!(target instanceof Element) || !at.frame.contains(target)) return;
    // A slider at its start is under the finger there too, and is its own.
    const taker = target.closest("input[type='range']") ?? scrolledAcross(target, at.frame);
    if (!caught && (event.clientX - left > EDGE || taker)) return;
    const pages = caught || returns() ? at.pages : undefined;
    end();
    const { pointerId } = event;
    let from = { x: event.clientX, y: event.clientY };
    let grip = caught ? pages?.hold() : undefined;
    // The finger is Back's: it goes across.
    let taken = caught;
    let track = [{ x: event.clientX, at: event.timeStamp }];
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      const across = next.clientX - from.x;
      const along = Math.abs(next.clientY - from.y);
      if (!taken) {
        if (across <= -LOCK || (along >= LOCK && along >= across)) return end();
        if (across < LOCK) return;
        // Its way is across: only now is the finger the page's.
        if (at.frame.isConnected) at.frame.setPointerCapture?.(pointerId);
        taken = true;
        grip = pages?.hold();
        // From where that showed, not from here: a phone that stalls tells its whole way at once.
        from = { ...from, x: from.x + LOCK };
      }
      track = [...track, { x: next.clientX, at: next.timeStamp }];
      grip?.follow(grip.at - (next.clientX - from.x) / width);
    };
    const up = (last: PointerEvent) => {
      if (last.pointerId !== pointerId) return;
      const held = grip;
      const goes = taken;
      end();
      if (!goes) return;
      const late = track.filter((each) => last.timeStamp - each.at <= SPEED_MS);
      // One move alone has no speed: it is read from what came before it.
      const first = (late.length === 1 ? track.at(-2) : undefined) ?? late[0];
      const speed =
        first && last.timeStamp > first.at
          ? (last.clientX - first.x) / width / (last.timeStamp - first.at)
          : 0;
      const gone = (last.clientX - from.x) / width + speed * AHEAD_MS;
      if (!held) {
        if (gone > 0.5) back();
        return;
      }
      const stands = held.at - gone;
      const to = stands < (held.low + held.high) / 2 ? held.low : held.high;
      // Its speed is the motion's where they go the same way.
      held.release(to, Math.max(0, to === held.low ? speed : -speed));
    };
    const cancel = (gone: PointerEvent) => {
      if (gone.pointerId !== pointerId) return;
      const held = grip;
      end();
      held?.release(held.at < (held.low + held.high) / 2 ? held.low : held.high);
    };
    // Back's own finger scrolls nothing and flings nothing: the browser
    // would hold back the next tap until its fling had ended. Heard only while
    // such a finger is down, as every scroll would wait for it.
    const claim = (touch: TouchEvent) => {
      if (taken && touch.cancelable) touch.preventDefault();
    };
    end = () => {
      document.removeEventListener("touchmove", claim);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", cancel);
      end = () => {};
    };
    document.addEventListener("touchmove", claim, { passive: false });
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", cancel);
  };
  document.addEventListener("pointerdown", down, true);
  return () => {
    end();
    document.removeEventListener("pointerdown", down, true);
  };
}
