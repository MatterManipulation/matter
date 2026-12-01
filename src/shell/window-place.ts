import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Where Matter's window opens, decided from what was saved and the displays
// there are now: no Electron here, so it is tested by value.

const Rect = Schema.Struct({
  x: Schema.Int,
  y: Schema.Int,
  width: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  height: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});
export type Rect = typeof Rect.Type;

/** What the file holds: the window's normal bounds, in the system's
 * coordinates, and whether it was maximized over them. */
const Place = Schema.Struct({ bounds: Rect, maximized: Schema.Boolean });
export type Place = typeof Place.Type;

const decodePlace = Schema.decodeUnknownOption(Schema.fromJsonString(Place), {
  onExcessProperty: "error",
});

/** The place `text` holds, or none when it isn't one. */
export const placeOf = (text: string): Place | undefined =>
  Option.getOrUndefined(decodePlace(text));

/** A display as Electron's `screen` says it: all of it, and the part
 * windows may take (without the menu bar, Dock or taskbar). */
export interface Display {
  readonly bounds: Rect;
  readonly workArea: Rect;
}

/** How far a window may reach past a display's edge and still fit it:
 * Windows counts its windows' invisible resize borders (7 px) in their
 * bounds, so one snapped to an edge reaches past it. */
const EDGE_SLACK = 8;

/** A window fits a display when it lies on it and its top edge is below the
 * menu bar or a top taskbar, so its title row can be reached. Its bottom and
 * sides may lie under the Dock or a taskbar: a Mac lets a window reach down
 * under the Dock. */
const fits = (window: Rect, { bounds, workArea }: Display) =>
  window.x >= bounds.x - EDGE_SLACK &&
  window.x + window.width <= bounds.x + bounds.width + EDGE_SLACK &&
  window.y >= workArea.y - EDGE_SLACK &&
  window.y + window.height <= bounds.y + bounds.height + EDGE_SLACK;

/** `size` centred on `display`'s work area, no larger than it. */
const centred = (size: { width: number; height: number }, { workArea }: Display): Rect => {
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  return {
    x: workArea.x + Math.floor((workArea.width - width) / 2),
    y: workArea.y + Math.floor((workArea.height - height) / 2),
    width,
    height,
  };
};

/**
 * Where Matter's window opens: where it was saved, when that fits one of the
 * displays there are now; otherwise at `size` on the primary display. A
 * window saved maximized opens maximized either way.
 */
export function openingPlace(options: {
  readonly saved: Place | undefined;
  readonly displays: readonly Display[];
  readonly primary: Display;
  readonly size: { readonly width: number; readonly height: number };
}): Place {
  const { saved, displays, primary, size } = options;
  if (saved && displays.some((display) => fits(saved.bounds, display))) return saved;
  return { bounds: centred(size, primary), maximized: saved?.maximized ?? false };
}

const sameRect = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export const samePlace = (a: Place, b: Place): boolean =>
  a.maximized === b.maximized && sameRect(a.bounds, b.bounds);
