import type { MatterWindow, WindowArrangement, WindowRect } from "../sdk/windows.ts";
import type { WindowLocation } from "../ui/window-location.ts";

export type WindowLayout = WindowArrangement;

/** Where each divider rests until the person moves it, as the share of the
 * length it divides that lies before it. */
export const DEFAULT_WINDOW_RATIOS = {
  tiles: 0.58,
  stack: 0.5,
  columns: 0.5,
  threeColumnsLeft: 1 / 3,
  threeColumnsRight: 2 / 3,
  gridColumns: 0.5,
  gridLeft: 0.5,
  gridRight: 0.5,
};
/** A divider of the tiled layouts, named for the boundary it moves. */
export type WindowSplit = keyof typeof DEFAULT_WINDOW_RATIOS;
export type WindowRatios = Record<WindowSplit, number>;

type QuarkWindowId = `quark:${string}`;
export type WindowId = QuarkWindowId | MatterWindow;

/** Which page of a window shows in the hand: its list, the item over it, or
 * its end panel over that. */
export type WindowPage = "list" | "item" | "end";

/** A quark's window, as Matter opened it: whose it is and its number among
 * the quark's windows. The area keeps it beside the window's id, which is
 * made from it and never read back. */
export interface QuarkWindow {
  quarkId: string;
  number: number;
}

/** A quark's windows are `quark:<id>`, then `quark:<id>#2` and on, each with its own place. */
export function quarkWindowId({ quarkId, number }: QuarkWindow): QuarkWindowId {
  return number === 1 ? `quark:${quarkId}` : `quark:${quarkId}#${number}`;
}

/**
 * Matter's window area as one value: every change makes a new one whole, so
 * no change sees another half applied. A window of a quark that is gone for
 * now stays open here and comes back where it was with its quark; the
 * functions that pick a window to show next are told which ones are shown.
 */
export interface WindowArea {
  /** Oldest first. */
  open: readonly WindowId[];
  active: WindowId | null;
  /** The last one raised last. */
  recent: readonly WindowId[];
  minimized: readonly WindowId[];
  /** The window in Focus, filling the area. */
  zoomed: WindowId | null;
  /** Tiling slots follow this order, then the order windows opened. */
  order: readonly WindowId[];
  /** Each open quark window, by its id. */
  quarks: Readonly<Partial<Record<WindowId, QuarkWindow>>>;
  /** Where each floating window is, kept after it closes so it reopens there. */
  geometry: Readonly<Partial<Record<WindowId, WindowRect>>>;
  /** Each quark window's place in its quark, kept after it closes so it reopens there. */
  places: Readonly<Record<string, WindowLocation>>;
  /** The computer each quark window shows its quark of, kept as `places`
   * is. With its place it is where the window is: the quark's window never
   * reads it, and every part of it works on that computer. */
  computers: Readonly<Record<string, string>>;
  /** How windows sit: a tiled arrangement, or floating. */
  arrangement: WindowLayout;
  /** Where each tiled divider sits, as a share of the area. */
  ratios: Readonly<WindowRatios>;
  /** The windows whose sidebar the person put away, kept after they close so
   * they reopen so. Only ever compared with a window's own ID, never read for
   * what it says, so one saved for a window that never comes back is inert. */
  collapsed: readonly string[];
  /** The width the person dragged each window's sidebar to, kept as `collapsed` is. */
  sidebarWidths: Readonly<Record<string, number>>;
  /** End-panel choices survive closing the window independently of the sidebar. */
  endPanelCollapsed: readonly string[];
  endPanelWidths: Readonly<Record<string, number>>;
  /** Each open window's page in the hand (`WindowPage`), its item where none
   * is kept (`pageOf`). At the desk it is kept and changes nothing drawn. */
  pages: Readonly<Record<string, WindowPage>>;
  /** The windows sent to the tray all at once, to bring back together. */
  away: readonly WindowId[] | null;
  /** The one small window floating above the others, out of the layout, and
   * where the person moved it; none placed, it sits in the area's corner. */
  mini: { readonly id: WindowId; readonly rect?: WindowRect } | null;
  /** Whether home showed, on a page whose home is its root (compact): it
   * shows again so as the page starts. */
  home: boolean;
}

export const EMPTY_AREA: WindowArea = {
  open: [],
  active: null,
  recent: [],
  minimized: [],
  zoomed: null,
  order: [],
  quarks: {},
  geometry: {},
  places: {},
  computers: {},
  arrangement: "tiles",
  ratios: DEFAULT_WINDOW_RATIOS,
  collapsed: [],
  sidebarWidths: {},
  endPanelCollapsed: [],
  endPanelWidths: {},
  pages: {},
  away: null,
  mini: null,
  home: false,
};
