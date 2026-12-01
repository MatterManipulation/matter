import {
  DEFAULT_WINDOW_RATIOS,
  type WindowLayout,
  type WindowRatios,
  type WindowSplit,
} from "../contract/window-area.ts";
import {
  PLACEMENTS,
  type Placement,
  WINDOW_ARRANGEMENTS,
  type WindowArrangement,
  type WindowRect,
} from "../sdk/windows.ts";
import {
  clamp,
  type FloatingWindowViewport,
  MIN_FLOATING_WINDOW_HEIGHT,
  MIN_FLOATING_WINDOW_WIDTH,
} from "./window-styles.ts";

export { DEFAULT_WINDOW_RATIOS, type WindowLayout, type WindowSplit };

/** The bottom bar, which shows only while a window is minimized. */
export const WINDOW_STATUS_HEIGHT = 24;
/** The space between two panes, which the divider between them fills. */
const WINDOW_GAP = 8;
/** The stage's margin round the windows, at its top too. */
export const STAGE_PADDING = 12;

/** What the menu calls each arrangement: one for every arrangement there is. */
const LABELS: Record<WindowArrangement, string> = {
  tiles: "Main + stack",
  columns: "Two columns",
  threeColumns: "Three columns",
  grid: "Four panes",
  floating: "Floating",
};
/** The arrangements, in the order the menu offers them. */
export const WINDOW_LAYOUTS = WINDOW_ARRANGEMENTS.map((value) => ({ value, label: LABELS[value] }));
/** The placements a layout takes, the one list both what agents are told and
 * what they may ask for come from. Floating gives each side half the area; the
 * tiled layouts fill slots from the left, so `left` is the first slot and
 * `right` the last, and top and bottom have none. Each has Focus (`maximized`)
 * and `tiled`, which leaves a window where the layout puts it. */
export function placementsFor(layout: WindowLayout): readonly Placement[] {
  return layout === "floating" ? PLACEMENTS : TILED_PLACEMENTS;
}
const TILED_PLACEMENTS = [
  "left",
  "right",
  "maximized",
  "tiled",
  "mini",
] as const satisfies readonly Placement[];

/** "x" for a divider between columns, "y" for one between rows. */
type Axis = "x" | "y";

/** A pane and the windows that share it as tabs. The layout places windows
 * by their IDs, and needs nothing of what an ID is. */
interface WindowTile<Id extends string> {
  /** The pane's place in the layout's order. */
  slot: number;
  rect: WindowRect;
  tabs: Id[];
}

export interface WindowDivider {
  split: WindowSplit;
  axis: Axis;
  /** Where it rests and how far it may go, as shares of `length`. */
  ratio: number;
  min: number;
  max: number;
  /** The pixels the shares are of. */
  length: number;
  rect: WindowRect;
  /** Keep the other boundary at its visible position after viewport clamping. */
  fixed?: Boundary;
}
type Boundary = { split: WindowSplit; ratio: number };

export interface WindowPlacement<Id extends string = string> {
  bounds: WindowRect;
  tiles: Partial<Record<Id, WindowTile<Id>>>;
  dividers: WindowDivider[];
}

function windowBounds(viewport: FloatingWindowViewport): WindowRect {
  const top = clamp(viewport.topInset ?? 0, 0, viewport.height);
  const bottom = clamp(viewport.bottomInset ?? 0, 0, viewport.height - top);
  return {
    x: STAGE_PADDING,
    y: top,
    width: Math.max(0, viewport.width - STAGE_PADDING * 2),
    height: Math.max(0, viewport.height - top - bottom - STAGE_PADDING),
  };
}

/** The least a pane may measure along each axis. */
const LEAST: Record<Axis, number> = {
  x: MIN_FLOATING_WINDOW_WIDTH,
  y: MIN_FLOATING_WINDOW_HEIGHT,
};
const startOf = (rect: WindowRect, axis: Axis) => (axis === "x" ? rect.x : rect.y);
const sizeOf = (rect: WindowRect, axis: Axis) => (axis === "x" ? rect.width : rect.height);

/** `area` with its extent along `axis` replaced, the other axis kept. */
function span(area: WindowRect, axis: Axis, start: number, size: number): WindowRect {
  return axis === "x" ? { ...area, x: start, width: size } : { ...area, y: start, height: size };
}

/** Whether `count` panes, none under the minimum, fit in a line along `axis`. */
const fits = (area: WindowRect, axis: Axis, count: number) =>
  sizeOf(area, axis) >= LEAST[axis] * count + WINDOW_GAP * (count - 1);

/** A divider across `area` at the share `wanted`, held where both sides keep
 * their minimum, or at the middle when the area has room for neither. */
function cut(split: WindowSplit, axis: Axis, area: WindowRect, wanted: number): WindowDivider {
  const length = sizeOf(area, axis) - WINDOW_GAP;
  const min = Math.min(0.5, LEAST[axis] / length);
  const ratio = clamp(wanted, min, 1 - min);
  const rect = span(area, axis, startOf(area, axis) + Math.round(length * ratio), WINDOW_GAP);
  return { split, axis, ratio, min, max: 1 - min, length, rect };
}

/** The two panes of `area` either side of a divider across it. */
function beside(area: WindowRect, divider: WindowDivider): [WindowRect, WindowRect] {
  const { axis } = divider;
  const from = startOf(area, axis);
  const gap = startOf(divider.rect, axis);
  const after = gap + WINDOW_GAP;
  return [
    span(area, axis, from, gap - from),
    span(area, axis, after, from + sizeOf(area, axis) - after),
  ];
}

interface Panes {
  rects: WindowRect[];
  dividers: WindowDivider[];
}

/** Three columns have two dividers, each moving only as far as leaves the
 * columns beside it their minimum. Each carries where the other shows, which
 * clamping may have moved from its saved ratio, so dragging one leaves the
 * other where it is. */
function threeColumns(area: WindowRect, ratios: WindowRatios): Panes {
  const length = area.width - WINDOW_GAP * 2;
  const least = LEAST.x;
  const first = Math.round(clamp(ratios.threeColumnsLeft * length, least, length - least * 2));
  const second = Math.round(
    clamp(ratios.threeColumnsRight * length, first + least, length - least),
  );
  const left: Boundary = { split: "threeColumnsLeft", ratio: first / length };
  const right: Boundary = { split: "threeColumnsRight", ratio: second / length };
  /** A divider at `at`, moving `own` between `min` and `max` pixels while `other` stays. */
  const bar = (
    at: number,
    own: Boundary,
    other: Boundary,
    range: { min: number; max: number },
  ) => ({
    ...own,
    axis: "x" as const,
    rect: span(area, "x", at, WINDOW_GAP),
    length,
    min: range.min / length,
    max: range.max / length,
    fixed: other,
  });
  return {
    rects: [
      span(area, "x", area.x, first),
      span(area, "x", area.x + first + WINDOW_GAP, second - first),
      span(area, "x", area.x + second + WINDOW_GAP * 2, length - second),
    ],
    dividers: [
      bar(area.x + first, left, right, { min: least, max: second - least }),
      bar(area.x + second + WINDOW_GAP, right, left, { min: first + least, max: length - least }),
    ],
  };
}

/** Below this height a page under a finger is compact, however wide: a phone
 * on its side keeps one window (T3 Code's phone layout draws one pane under
 * 600 high too). A desktop window as short keeps its tiles. */
const COMPACT_HEIGHT = 600;

/** Whether the page draws one window, edge to edge, under one row of chrome:
 * when two panes don't fit across the window area, or the page is short under
 * a finger (`coarse`, the pointer read once, `useCoarse`). The one place that
 * decides it, never from what the page runs in. */
export function isCompact(page: { width: number; height: number }, coarse: boolean): boolean {
  return !fits(windowBounds(page), "x", 2) || (coarse && page.height < COMPACT_HEIGHT);
}

/** The height `isCompact` reads of `page`, seen before as `was`: the tallest at
 * this width, since a keyboard takes some of it and gives it back. */
export const fullHeight = (
  was: { width: number; full: number },
  page: { width: number; height: number },
): number => (page.width === was.width ? Math.max(was.full, page.height) : page.height);

/** An arrangement that tiles the windows. */
type TiledLayout = Exclude<WindowLayout, "floating">;

/** How many panes a layout has room for. */
function paneCount(layout: TiledLayout, area: WindowRect): number {
  if (!fits(area, "x", 2)) return 1;
  if (layout === "threeColumns") return fits(area, "x", 3) ? 3 : 2;
  if (layout === "columns" || !fits(area, "y", 2)) return 2;
  return layout === "grid" ? 4 : 3;
}

/** `count` panes of a tiled layout in slot order: columns from the left and,
 * within a column, rows from the top. */
function panes(layout: TiledLayout, count: number, area: WindowRect, ratios: WindowRatios): Panes {
  if (count < 2) return { rects: [area], dividers: [] };
  if (layout === "threeColumns" && count === 3) return threeColumns(area, ratios);
  const split = layout === "tiles" ? "tiles" : layout === "grid" ? "gridColumns" : "columns";
  const middle = cut(split, "x", area, ratios[split]);
  const [left, right] = beside(area, middle);
  if (count === 2) return { rects: [left, right], dividers: [middle] };
  if (layout !== "grid") {
    const stack = cut("stack", "y", right, ratios.stack);
    return { rects: [left, ...beside(right, stack)], dividers: [middle, stack] };
  }
  const leftRows = cut("gridLeft", "y", left, ratios.gridLeft);
  if (count === 3) {
    return { rects: [...beside(left, leftRows), right], dividers: [middle, leftRows] };
  }
  const rightRows = cut("gridRight", "y", right, ratios.gridRight);
  return {
    rects: [...beside(left, leftRows), ...beside(right, rightRows)],
    dividers: [middle, leftRows, rightRows],
  };
}

interface PlacementInput<Id extends string> {
  /** The windows in the order they take the panes. */
  ordered: readonly Id[];
  /** The windows by when they were last raised, the latest last. */
  recent: readonly Id[];
  activeId: Id | null;
  zoomedId: Id | null;
  layout: WindowLayout;
  ratios: WindowRatios;
  viewport: FloatingWindowViewport;
  /** One pane, the whole page, every window its tab (`isCompact`): the
   * arrangement, Focus and the margins wait for a page with room. */
  compact: boolean;
}

/** The DOM stays in mount order. Only rectangles and visibility change, so
 * switching layouts never reparents editors, iframes, or terminal views. */
export function placeWindows<Id extends string>(input: PlacementInput<Id>): WindowPlacement<Id> {
  const { ordered, zoomedId, layout } = input;
  const { width, height } = input.viewport;
  const bounds = input.compact ? { x: 0, y: 0, width, height } : windowBounds(input.viewport);
  const placement: WindowPlacement<Id> = { bounds, tiles: {}, dividers: [] };
  if (!input.activeId || ordered.length === 0) return placement;
  if (input.compact) {
    const shown = ordered.includes(input.activeId)
      ? input.activeId
      : (input.recent.findLast((id) => ordered.includes(id)) ?? ordered[0]);
    if (shown) placement.tiles[shown] = { slot: 0, rect: bounds, tabs: [...ordered] };
    return placement;
  }
  // Focus fills the area with one window, floating or tiled.
  if (zoomedId) {
    placement.tiles[zoomedId] = { slot: 0, rect: bounds, tabs: [zoomedId] };
    return placement;
  }
  if (layout === "floating") return placement;
  const count = paneCount(layout, bounds);
  // The last pane takes every window the others leave, as tabs.
  const groups = ordered.slice(0, count - 1).map((id) => [id]);
  const rest = ordered.slice(count - 1);
  if (rest.length > 0) groups.push(rest);
  const { rects, dividers } = panes(layout, groups.length, bounds, input.ratios);
  placement.dividers = dividers;
  for (const [slot, tabs] of groups.entries()) {
    const shown = input.recent.findLast((id) => tabs.includes(id)) ?? tabs[0];
    const rect = rects[slot];
    if (shown && rect) placement.tiles[shown] = { slot, rect, tabs };
  }
  return placement;
}

/** The order after two windows trade places, each taking the other's. */
export function swapped<Id extends string>(order: readonly Id[], a: Id, b: Id): Id[] {
  return order.map((id) => (id === a ? b : id === b ? a : id));
}

/** The placement's tiles by their window's ID, which `Object.entries` widens to string. */
export const tilesOf = <Id extends string>(placement: WindowPlacement<Id>) =>
  Object.entries(placement.tiles) as [Id, WindowTile<Id> | undefined][];

const contains = (rect: WindowRect, x: number, y: number) =>
  x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;

/** The window shown in the pane a point is over, other than `except`'s; null
 * over none. */
export function paneAt<Id extends string>(
  placement: WindowPlacement<Id>,
  x: number,
  y: number,
  except: Id,
): Id | null {
  for (const [id, tile] of tilesOf(placement))
    if (tile && id !== except && !tile.tabs.includes(except) && contains(tile.rect, x, y))
      return id;
  return null;
}

export type Direction = "left" | "right" | "up" | "down";

/** The window in the nearest pane that way from `from`'s, by the panes'
 * centres; null when none lies that way. */
export function paneToward<Id extends string>(
  placement: WindowPlacement<Id>,
  from: Id,
  direction: Direction,
): Id | null {
  const tiles = tilesOf(placement).flatMap(([id, tile]) => (tile ? [{ id, tile }] : []));
  const source = tiles.find(({ id, tile }) => id === from || tile.tabs.includes(from));
  if (!source) return null;
  const centre = (rect: WindowRect) => ({
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  });
  const at = centre(source.tile.rect);
  const ahead = tiles
    .filter(({ id }) => id !== source.id)
    .map(({ id, tile }) => {
      const point = centre(tile.rect);
      return { id, dx: point.x - at.x, dy: point.y - at.y };
    })
    .filter(({ dx, dy }) =>
      direction === "left"
        ? dx < 0
        : direction === "right"
          ? dx > 0
          : direction === "up"
            ? dy < 0
            : dy > 0,
    )
    .sort((a, b) => a.dx ** 2 + a.dy ** 2 - (b.dx ** 2 + b.dy ** 2));
  return ahead[0]?.id ?? null;
}
