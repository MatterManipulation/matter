import type { WindowRect } from "../sdk/windows.ts";

export const MIN_FLOATING_WINDOW_WIDTH = 320;
export const MIN_FLOATING_WINDOW_HEIGHT = 240;

/** `value` held within `low` and `high`; `low` wins when they cross. */
export const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

/** The page a floating window has to stay on, in CSS pixels. */
export interface FloatingWindowViewport {
  width: number;
  height: number;
  /** The title row above the windows. */
  topInset?: number;
  /** The bottom bar below them, while it shows. */
  bottomInset?: number;
}

/** One axis of a window fitted between `low` and `high`: the size first, so
 * the position always has a valid range, and when the space is under the
 * minimum the space wins, which keeps the header's controls on the page. */
function fitAxis(start: number, size: number, low: number, high: number, minimum: number) {
  const room = high - low;
  const fitted = clamp(size, Math.min(minimum, room), room);
  return { start: clamp(start, low, high - fitted), size: fitted };
}

/** A floating window moved and sized, as little as it takes, to lie within
 * the viewport between its title row and bottom bar. */
export function fitFloatingWindow(
  geometry: WindowRect,
  viewport: FloatingWindowViewport,
): WindowRect {
  const pageWidth = Math.max(0, viewport.width);
  const pageHeight = Math.max(0, viewport.height);
  const top = clamp(viewport.topInset ?? 0, 0, pageHeight);
  const bottom = clamp(pageHeight - (viewport.bottomInset ?? 0), top, pageHeight);
  const across = fitAxis(geometry.x, geometry.width, 0, pageWidth, MIN_FLOATING_WINDOW_WIDTH);
  const down = fitAxis(geometry.y, geometry.height, top, bottom, MIN_FLOATING_WINDOW_HEIGHT);
  return { x: across.start, y: down.start, width: across.size, height: down.size };
}
