import { type BrowserWindow, Menu, type WebContents, webContents } from "electron";
import { pageZoom } from "../renderer/title-row.ts";
import type { Appearance } from "../sdk/appearance.ts";
import { ZOOM_LEVELS } from "../sdk/appearance-schema.ts";

type Density = Appearance["density"];
/** A density's zoom in Chromium's levels, each 20% more than the last. */
const levelOf = (density: Density) => Math.log(pageZoom(density)) / Math.log(1.2);
/** Chromium's displayable zoom factor bounds (25% to 500%). */
const clampFactor = (factor: number) => Math.min(5, Math.max(0.25, factor));

/** The page's zoom factor for `density` and the person's `zoom` (in Chromium's
 * levels, 0 at actual size), for `webPreferences.zoomFactor` and native chrome
 * before the first paint. */
export const zoomFactorOf = (density: Density, zoom = 0): number =>
  clampFactor(pageZoom(density) * 1.2 ** zoom);

/** Electron gives each page drawn in Matter's the zoom Matter's takes: each keeps its own. */
function setLevel(contents: WebContents, level: number) {
  const pages = webContents
    .getAllWebContents()
    .filter((page) => page.hostWebContents === contents)
    .map((page) => ({ page, own: page.getZoomLevel() }));
  contents.setZoomLevel(level);
  for (const { page, own } of pages) page.setZoomLevel(own);
}

/** A zoom change the person made: their new level to persist in `appearance.json`,
 * and `settled` to call once that save finishes. */
export interface ZoomChange {
  readonly level: number;
  readonly settled: () => void;
}

/**
 * Matter's page's zoom: the person's (`appearance.json`), times their
 * density's. Matter's window runs in `isolated` zoom mode so Chromium never
 * keeps or restores a second copy in `Preferences` (which Electron's in-memory
 * sessions share and overwrite on exit); the home is the one owner, and
 * `webPreferences.zoomFactor` sets the first frame before first paint.
 */
export function matterZoom() {
  /** The density currently drawn. */
  let held: Density | undefined;
  /** The person's zoom in Chromium's levels (0 at actual size). */
  let own = 0;
  /** Local zoom changes still saving to the home: while any is in flight, a
   * stale `paint` moves density alone and never jumps the person's zoom back. */
  let pending = 0;
  return {
    /** The zoom the page is drawn at, in `density` and the person's `zoom`
     * from now on. */
    inLook: (window: BrowserWindow | undefined, density: Density, zoom = 0): number => {
      if (pending === 0) own = zoom;
      const contents = window?.webContents;
      // A crashed or unloaded page takes no zoom yet: its next load asks again.
      if (!contents?.getURL() || contents.isCrashed()) return zoomFactorOf(density, own);
      if (contents.getZoomMode() !== "isolated") contents.setZoomMode("isolated");
      const target = own + levelOf(density);
      if (Math.abs(contents.getZoomLevel() - target) > 1e-6) setLevel(contents, target);
      held = density;
      return contents.getZoomFactor();
    },
    /** Moves the person's zoom by so many levels; 0 is the actual size. */
    by: ({ webContents: contents }: BrowserWindow, levels: number): ZoomChange | undefined => {
      if (!held || !contents.getURL() || contents.isCrashed()) return undefined;
      if (contents.getZoomMode() !== "isolated") contents.setZoomMode("isolated");
      const base = levelOf(held);
      // Within what appearance.json keeps, whatever Chromium allows.
      const wanted = Math.min(ZOOM_LEVELS.max, Math.max(ZOOM_LEVELS.min, own + levels));
      setLevel(contents, levels ? wanted + base : base);
      // Read back Chromium's clamped level so zooming past its limit doesn't drift.
      const next = levels ? contents.getZoomLevel() - base : 0;
      own = Math.abs(next) < 1e-6 ? 0 : next;
      pending += 1;
      let done = false;
      return {
        level: own,
        settled: () => {
          if (done) return;
          done = true;
          pending -= 1;
        },
      };
    },
  };
}

/** Electron's own menu, but for its zoom, which its items give a page drawn
 * in Matter's window whenever there is one, wherever the focus is, and for
 * Quit off a Mac, which Ctrl+Q chooses on Windows too, as Cmd+Q does on a
 * Mac: Electron gives it no key there. */
export function appMenu(zoom: (levels: number) => void): Menu {
  const mac = process.platform === "darwin";
  const item = (label: string, levels: number, ...keys: string[]) =>
    keys.map((key, at) => ({
      label,
      accelerator: `CmdOrCtrl+${key}`,
      visible: at === 0,
      click: () => zoom(levels),
    }));
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: "appMenu" } as const] : []),
    {
      role: "fileMenu",
      submenu: [mac ? { role: "close" } : { role: "quit", accelerator: "Ctrl+Q" }],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        ...item("Actual Size", 0, "0", "num0"),
        // A Mac reads a key and its Shift apart.
        ...item("Zoom In", 0.5, "Plus", "=", "numadd", ...(mac ? ["Shift+="] : [])),
        ...item("Zoom Out", -0.5, "-", "numsub"),
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    { role: "help", submenu: [] },
  ]);
}
