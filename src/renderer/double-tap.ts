/** How long each tap may take, and how soon after the first the second must end. */
export const DOUBLE_TAP_MS = 400;

interface Key {
  key: string;
  repeat: boolean;
  timeStamp: number;
}

/** Watches for a lone key tapped twice: pressed and released twice, each tap
 * and the time between their ends within `within` ms, nothing else pressed. A
 * shortcut that holds the key (⌘C), a click, a drag or the wheel with it (a
 * Ctrl+click picking a row), a long hold and key repeat never count, and the
 * second release is what fires, so a tap that turns into a shortcut can't. */
export function doubleTap(key: string, onDoubleTap: () => void, within = DOUBLE_TAP_MS) {
  /** When the key went down, while it is held with nothing else pressed. */
  let downAt: number | null = null;
  /** When the last tap ended, while a second one may follow it. */
  let tappedAt: number | null = null;
  const reset = () => {
    downAt = null;
    tappedAt = null;
  };
  return {
    keydown(event: Key) {
      if (event.key !== key) reset();
      else if (!event.repeat) downAt = event.timeStamp;
    },
    keyup(event: Key) {
      if (event.key !== key || downAt === null) return;
      const tap = event.timeStamp - downAt <= within;
      downAt = null;
      if (!tap) tappedAt = null;
      else if (tappedAt !== null && event.timeStamp - tappedAt <= within) {
        tappedAt = null;
        onDoubleTap();
      } else tappedAt = event.timeStamp;
    },
    /** The window lost the keyboard, or something besides the key was
     * pressed (a pointer, the wheel): the taps so far don't count. */
    reset,
  };
}

/** `doubleTap` on a window's own events, until the returned stop: its keys,
 * its blur, and its pointer presses and wheel, which end any taps so far;
 * those two are heard before the page's handlers, so none can hide one. */
export function listenForDoubleTap(
  target: Window,
  key: string,
  onDoubleTap: () => void,
  within = DOUBLE_TAP_MS,
): () => void {
  const watch = doubleTap(key, onDoubleTap, within);
  const before = { capture: true, passive: true };
  target.addEventListener("keydown", watch.keydown);
  target.addEventListener("keyup", watch.keyup);
  target.addEventListener("blur", watch.reset);
  target.addEventListener("pointerdown", watch.reset, before);
  target.addEventListener("wheel", watch.reset, before);
  return () => {
    target.removeEventListener("keydown", watch.keydown);
    target.removeEventListener("keyup", watch.keyup);
    target.removeEventListener("blur", watch.reset);
    target.removeEventListener("pointerdown", watch.reset, before);
    target.removeEventListener("wheel", watch.reset, before);
  };
}
