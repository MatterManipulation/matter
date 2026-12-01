// Where a menu opens: toward the side of its button with room, inside the window.

/** How far a menu keeps from the window's edges. */
export const MENU_MARGIN = 8;

/** The screen a menu has: what the system's bars and cut-outs cover
 * (`--safe-*`, lengths in Matter's window) is none of it. */
export function screenBounds(): Rect {
  const style = getComputedStyle(document.documentElement);
  const safe = (side: string) => Number.parseFloat(style.getPropertyValue(`--safe-${side}`)) || 0;
  return {
    top: safe("top"),
    left: safe("left"),
    bottom: window.innerHeight - safe("bottom"),
    right: window.innerWidth - safe("right"),
  };
}

interface Rect {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** Where a menu goes, from how it was laid out on its own side of `anchor`
 * (what its CSS places it by: its button, or the part it sits over), within
 * `bounds`, the window it is drawn in. It stays on its side while it fits
 * there, else takes the side with more room; it is as tall as the room on
 * that side allows and scrolls within it; and it moves sideways by `shift`
 * to stay inside. It is never wider than it was laid out, so the lines its
 * CSS wrapped stay wrapped, and as wide as the window at most. */
export function placeMenu({ anchor, menu, bounds }: { anchor: Rect; menu: Rect; bounds: Rect }): {
  side: "above" | "below";
  /** Not the side its CSS laid it out on. */
  flipped: boolean;
  maxHeight: number;
  maxWidth: number;
  shift: number;
} {
  const laid = menu.bottom <= anchor.top ? "above" : "below";
  const gap = laid === "above" ? anchor.top - menu.bottom : menu.top - anchor.bottom;
  const room = {
    above: anchor.top - gap - bounds.top - MENU_MARGIN,
    below: bounds.bottom - MENU_MARGIN - anchor.bottom - gap,
  };
  const height = menu.bottom - menu.top;
  const other = laid === "above" ? "below" : "above";
  const side = height <= room[laid] || room[laid] >= room[other] ? laid : other;
  const start = bounds.left + MENU_MARGIN;
  const end = bounds.right - MENU_MARGIN;
  const past = Math.min(0, end - menu.right);
  const shift = menu.left + past < start ? start - menu.left : past;
  return {
    side,
    flipped: side !== laid,
    // Its own height rounded up: rounded down, a menu that fits scrolls by a pixel.
    maxHeight: Math.max(0, Math.min(Math.ceil(height), Math.floor(room[side]))),
    maxWidth: Math.max(0, Math.min(Math.ceil(menu.right - menu.left), end - start)),
    shift,
  };
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Where a menu `size` big starts on one axis: at `after` while it fits
 * before `end`, else ending at `before` where that fits after `start`, else
 * moved in to keep inside both. */
function along(after: number, before: number, size: number, start: number, end: number) {
  if (after + size <= end - MENU_MARGIN) return after;
  if (before - size >= start + MENU_MARGIN) return before - size;
  return Math.max(start + MENU_MARGIN, end - MENU_MARGIN - size);
}

/** As tall as `height`, or as the bounds allow less their margins. */
const fitted = (height: number, bounds: Rect) =>
  Math.max(
    0,
    Math.min(Math.ceil(height), Math.floor(bounds.bottom - bounds.top - 2 * MENU_MARGIN)),
  );
const narrowed = (width: number, bounds: Rect) =>
  Math.max(0, Math.min(Math.ceil(width), Math.floor(bounds.right - bounds.left - 2 * MENU_MARGIN)));

/** Where a menu opened at `point` goes, as a right click opens one: its top
 * left corner at the point while it fits, else flipped to end there, on each
 * axis apart; moved in where neither side has room. */
export function placeAt({
  point,
  menu,
  bounds,
}: {
  point: Point;
  menu: { readonly width: number; readonly height: number };
  bounds: Rect;
}): { left: number; top: number; maxHeight: number; maxWidth: number; above: boolean } {
  const maxHeight = fitted(menu.height, bounds);
  const maxWidth = narrowed(menu.width, bounds);
  const top = along(point.y, point.y, maxHeight, bounds.top, bounds.bottom);
  const left = along(point.x, point.x, maxWidth, bounds.left, bounds.right);
  return { left, top, maxHeight, maxWidth, above: top < point.y };
}

/** How far a submenu reaches back over its menu, so the two read as one. */
export const SUBMENU_OVERLAP = 4;

/** Where a submenu goes beside `row`, its row in `parent`: its first row
 * level with that row (`inset` is how far its first row sits below its top),
 * after the menu while it fits, else before it; moved up to stay inside. */
export function placeSubmenu({
  parent,
  row,
  inset,
  menu,
  bounds,
}: {
  parent: Rect;
  row: Rect;
  inset: number;
  menu: { readonly width: number; readonly height: number };
  bounds: Rect;
}): { left: number; top: number; maxHeight: number; maxWidth: number; before: boolean } {
  const maxHeight = fitted(menu.height, bounds);
  const maxWidth = narrowed(menu.width, bounds);
  const after = parent.right - SUBMENU_OVERLAP;
  const left = along(after, parent.left + SUBMENU_OVERLAP, maxWidth, bounds.left, bounds.right);
  const top = Math.max(
    bounds.top + MENU_MARGIN,
    Math.min(row.top - inset, bounds.bottom - MENU_MARGIN - maxHeight),
  );
  return { left, top, maxHeight, maxWidth, before: left < after };
}

/** Whether the pointer, moving `from` → `to`, heads for an open submenu at
 * `submenu`: `to` lies in the triangle from `from` to the submenu's near
 * edge, so a row it crosses on the way doesn't take the submenu away. */
export function towardSubmenu(from: Point, to: Point, submenu: Rect): boolean {
  const near = from.x <= submenu.left ? submenu.left : submenu.right;
  if (from.x === near) return false;
  const corners: readonly [Point, Point, Point] = [
    from,
    { x: near, y: submenu.top },
    { x: near, y: submenu.bottom },
  ];
  const [a, b, c] = corners;
  const side = (p: Point, q: Point, r: Point) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const one = side(a, b, to);
  const two = side(b, c, to);
  const three = side(c, a, to);
  const negative = one < 0 || two < 0 || three < 0;
  const positive = one > 0 || two > 0 || three > 0;
  return !(negative && positive);
}
