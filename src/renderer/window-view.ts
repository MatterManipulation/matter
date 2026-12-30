import type { AgentWindow, WindowRect } from "../sdk/windows.ts";
import { fitCompactRow, fitTitleRow, type RowEnds } from "./title-row.ts";
import { arranged, type WindowArea, type WindowId } from "./window-area.ts";
import {
  placeWindows,
  STAGE_PADDING,
  tilesOf,
  WINDOW_STATUS_HEIGHT,
  type WindowLayout,
} from "./window-layout.ts";
import { placementOf } from "./window-places.ts";
import { fitFloatingWindow } from "./window-styles.ts";

/** A window as it is drawn: where, and the pane it shares as a tab, if it does. */
export interface WindowFrame {
  id: WindowId;
  rect: WindowRect;
  tile?: { selected: WindowId; tabs: WindowId[]; rect: WindowRect };
  /** Shown, not minimized, in front in its pane, and not under the first open. */
  onScreen: boolean;
  /** On screen with no window in front of it overlapping it, nor home in the
   * hand: what it shows is seen. */
  inSight: boolean;
}

/**
 * The window area as one render draws it: where each open window goes, the
 * pane it shares, whether it is on screen, and the same windows as agents read
 * them. Pure, so the shell's drawing and an agent's answer can't differ.
 */
export function windowView({
  area,
  open,
  minimized,
  layout,
  viewport,
  compact,
  row,
  workspaceShows,
  underHome = false,
  buttonsFirst = false,
  sizeOf,
  describe,
}: {
  area: WindowArea;
  /** The windows shown, minimized ones among them. */
  open: readonly WindowId[];
  minimized: readonly WindowId[];
  layout: WindowLayout;
  viewport: { width: number; height: number };
  /** One window edge to edge under one row (`isCompact`): a window minimized,
   * small or floating is drawn as a window there, and kept as it is. */
  compact: boolean;
  /** The part of the title row a window's header may use. */
  row: RowEnds;
  /** False while the first open has the screen to itself. */
  workspaceShows: boolean;
  /** Home is over every window, as in the hand. */
  underHome?: boolean;
  /** Each window's own buttons lead its header, off a Mac (`WindowFrame`). */
  buttonsFirst?: boolean;
  /** The size a window opens at. */
  sizeOf(id: WindowId): readonly [number, number];
  /** What agents read of a window besides where it is. */
  describe(
    id: WindowId,
  ): Omit<AgentWindow, "id" | "placement" | "focused" | "minimized" | "onScreen">;
}) {
  // Compact has no tray: a minimized window is one of the windows.
  const putAway = compact ? [] : minimized;
  const visible = open.filter((id) => !putAway.includes(id));
  const { active } = area;
  const zoomed = compact ? null : area.zoomed;
  // The small window floats above the others, out of the layout.
  const mini = !compact && area.mini && open.includes(area.mini.id) ? area.mini : null;
  const laidOut = visible.filter((id) => id !== mini?.id);
  const layoutActive = active && laidOut.includes(active) ? active : (laidOut[0] ?? null);
  const zoomedId = zoomed && laidOut.includes(zoomed) ? zoomed : null;
  const tiled = compact || layout !== "floating" || zoomedId !== null;
  const base = {
    ...viewport,
    bottomInset: putAway.length > 0 ? WINDOW_STATUS_HEIGHT : 0,
  };
  const placeAt = (topInset: number) =>
    placeWindows({
      ordered: arranged(area, laidOut),
      recent: area.recent,
      activeId: layoutActive,
      zoomedId,
      layout,
      ratios: area.ratios,
      viewport: { ...base, topInset },
      compact,
    });
  const hypothetical = tiled ? placeAt(STAGE_PADDING) : undefined;
  const titleRow = compact
    ? fitCompactRow(row)
    : fitTitleRow(
        tiled,
        hypothetical
          ? [...tilesOf(hypothetical)].flatMap(([, tile]) => (tile ? [tile.rect] : []))
          : [],
        row,
        buttonsFirst,
      );
  const stage = { ...base, topInset: titleRow.topInset };
  const placement = titleRow.headers && hypothetical ? hypothetical : placeAt(titleRow.topInset);
  const tiles = new Map<WindowId, NonNullable<WindowFrame["tile"]>>();
  for (const [selected, tile] of tilesOf(placement)) {
    if (!tile) continue;
    for (const id of tile.tabs) tiles.set(id, { selected, tabs: tile.tabs, rect: tile.rect });
  }
  const drawn = open.map((id, index) => {
    const [width, height] = sizeOf(id);
    if (id === mini?.id)
      return {
        id,
        rect: fitFloatingWindow(mini.rect ?? miniCorner(stage), stage),
        onScreen: workspaceShows && !putAway.includes(id),
      };
    const tile = tiles.get(id);
    const stored = area.geometry[id];
    const rect =
      tile?.rect ??
      (stored
        ? fitFloatingWindow(stored, stage)
        : firstFloating(
            { x: 280 + index * 28, y: 60 + index * 28, width, height },
            placement.bounds,
          ));
    return {
      id,
      rect,
      ...(tile ? { tile } : {}),
      onScreen: workspaceShows && !putAway.includes(id) && (!tiled || tile?.selected === id),
    };
  });
  // As the shell stacks them: the small window over all, then the person's
  // window over the rest, the rest in order.
  const height = (id: WindowId) =>
    id === mini?.id ? open.length + 1 : id === active ? open.length : open.indexOf(id);
  const frames = drawn.map(
    (frame): WindowFrame => ({
      ...frame,
      inSight:
        frame.onScreen &&
        !underHome &&
        !drawn.some(
          (other) =>
            other.onScreen &&
            height(other.id) > height(frame.id) &&
            overlap(other.rect, frame.rect),
        ),
    }),
  );
  const windows = frames.map(
    ({ id, rect, onScreen }): AgentWindow => ({
      id,
      ...describe(id),
      placement: id === mini?.id ? "mini" : placementOf(rect, placement.bounds, zoomedId === id),
      focused: active === id,
      minimized: putAway.includes(id),
      onScreen,
    }),
  );
  return { visible, placement, tiled, zoomedId, frames, windows, titleRow, mini: mini?.id ?? null };
}

/** First placement uses the stage's margins. An explicitly moved rectangle
 * still fits against the full viewport, as before. */
function firstFloating(rect: WindowRect, bounds: WindowRect): WindowRect {
  const fitted = fitFloatingWindow({ ...rect, x: rect.x - bounds.x, y: rect.y - bounds.y }, bounds);
  return { ...fitted, x: fitted.x + bounds.x, y: fitted.y + bounds.y };
}

/** The small window's size, and its gap from the area's edges. */
export const MINI_WINDOW = { width: 400, height: 260, gap: 16 } as const;

/** Where the small window sits until the person moves it: the area's
 * bottom right corner. */
function miniCorner(stage: { width: number; height: number; bottomInset: number }): WindowRect {
  const { width, height, gap } = MINI_WINDOW;
  return {
    x: stage.width - width - gap,
    y: stage.height - stage.bottomInset - height - gap,
    width,
    height,
  };
}

const overlap = (a: WindowRect, b: WindowRect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
