import type { PageGrip } from "@matter/ui/host";

/** How far in from the window's left edge a finger may start. */
const EDGE = 24;
/** How far it goes before its way is decided: across, or down the page. */
const LOCK = 8;
/** How far ahead its speed counts, and how long back that is read. */
const AHEAD_MS = 250;
const SPEED_MS = 80;

/** The window in front and its pages' motion, in the hand. */
interface Front {
  readonly frame: HTMLElement;
  readonly pages: { moving(): boolean; hold(): PageGrip };
}

/**
 * Back by a finger from the window's left edge: the page follows it across,
 * and let go, settles where its place and speed take it. Pages on their way
 * are caught anywhere. One that goes down the page first is a scroll's, and
 * where the system owns the edge it takes the finger itself: the page is then
 * as it was. Ends with the answer.
 */
export function followEdge({
  front,
  returns,
}: {
  front(): Front | undefined;
  /** Whether Back's next step is a page returning (`backStep`). */
  returns(): boolean;
}): () => void {
  let end = () => {};
  const down = (event: PointerEvent) => {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const at = front();
    if (!at) return;
    const { left, width } = at.frame.getBoundingClientRect();
    const caught = at.pages.moving();
    if (!caught && !(event.clientX - left <= EDGE && returns())) return;
    end();
    const { pointerId } = event;
    let from = { x: event.clientX, y: event.clientY };
    let grip = caught ? at.pages.hold() : undefined;
    let track = [{ x: event.clientX, at: event.timeStamp }];
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      const across = next.clientX - from.x;
      const along = Math.abs(next.clientY - from.y);
      if (!grip) {
        if (across <= -LOCK || (along >= LOCK && along >= across)) return end();
        if (across < LOCK) return;
        // Its way is across: only now is the finger the page's.
        if (at.frame.isConnected) at.frame.setPointerCapture?.(pointerId);
        grip = at.pages.hold();
        from = { x: next.clientX, y: next.clientY };
      }
      track = [
        ...track.filter((each) => next.timeStamp - each.at <= SPEED_MS),
        { x: next.clientX, at: next.timeStamp },
      ];
      grip.follow(grip.at - (next.clientX - from.x) / width);
    };
    const up = (last: PointerEvent) => {
      if (last.pointerId !== pointerId) return;
      const held = grip;
      end();
      if (!held) return;
      const [first] = track.filter((each) => last.timeStamp - each.at <= SPEED_MS);
      const speed =
        first && last.timeStamp > first.at
          ? (last.clientX - first.x) / width / (last.timeStamp - first.at)
          : 0;
      const stands = held.at - (last.clientX - from.x) / width - speed * AHEAD_MS;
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
    // The pages' own finger scrolls nothing and flings nothing: the browser
    // would hold back the next tap until its fling had ended. Heard only while
    // such a finger is down, as every scroll would wait for it.
    const claim = (touch: TouchEvent) => {
      if (grip && touch.cancelable) touch.preventDefault();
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
