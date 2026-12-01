import { readFileSync } from "node:fs";
import { app, type BrowserWindow, screen } from "electron";
import { failureAccount } from "../sdk/errors.ts";
import { writeWholeSync } from "../sdk/files.ts";
import { openingPlace, type Place, placeOf, type Rect, samePlace } from "./window-place.ts";

/** Where the shell keeps Matter's window's place: in Electron's own folder
 * for the home, beside Chromium's files, never among the home's records. */
export const WINDOW_PLACE_FILE = "matter-window.json";

/** The place saved in `file`: none when there is no file, and none, said in
 * one line, when it can't be read or isn't a place. */
function savedPlace(file: string, log: (line: string) => void): Place | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    log(
      `Matter's window opens at its usual size: ${file} couldn't be read: ${failureAccount(error)}`,
    );
    return undefined;
  }
  const place = placeOf(text);
  if (!place) log(`Matter's window opens at its usual size: ${file} isn't a window's place`);
  return place;
}

/**
 * Matter's window, made by `make` at the place it opens at (`openingPlace`,
 * from `file` and the displays there are now), and its place kept in `file`
 * from then on. The window's place is read at each change and written when
 * it settles: once a resize ends (`resized`, macOS and Windows), once a move
 * ends (`moved`, Windows: on a Mac it is `move`, said all through a drag), as
 * it is maximized or restored, as it closes, as Matter quits and as Windows
 * ends the session. Linux says no end to a resize or move, so there its place
 * is written as it closes and as Matter quits. A window minimized, full
 * screen or hidden keeps the place it had before. A place saved is kept
 * until the window leaves where it opened. A write that fails is logged once
 * and never stops Matter.
 */
export function placedWindow(
  file: string,
  size: { readonly width: number; readonly height: number },
  log: (line: string) => void,
  make: (bounds: Rect) => BrowserWindow,
): BrowserWindow {
  const saved = savedPlace(file, log);
  const opening = openingPlace({
    saved,
    displays: screen.getAllDisplays(),
    primary: screen.getPrimaryDisplay(),
    size,
  });
  const window = make(opening.bounds);
  if (opening.maximized) window.maximize();
  let last: Place = opening;
  // A saved place is written over only once the window leaves where it
  // opened: one on a monitor that is unplugged now is there again when it is
  // plugged back in, unless the person moved or resized the window meanwhile.
  let written: Place | undefined = saved && opening;
  let failed = false;
  const read = () => {
    if (window.isDestroyed() || !window.isVisible()) return;
    if (window.isMinimized() || window.isFullScreen()) return;
    const { x, y, width, height } = window.getNormalBounds();
    last = {
      bounds: {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
      },
      maximized: window.isMaximized(),
    };
  };
  const save = () => {
    read();
    if (written && samePlace(written, last)) return;
    try {
      writeWholeSync(file, `${JSON.stringify(last)}\n`);
      written = last;
    } catch (error) {
      if (failed) return;
      failed = true;
      log(`Matter couldn't keep its window's place in ${file}: ${failureAccount(error)}`);
    }
  };
  window.on("resize", read).on("move", read);
  window.on("maximize", save).on("unmaximize", save).on("close", save);
  if (process.platform === "darwin" || process.platform === "win32") window.on("resized", save);
  if (process.platform === "win32") window.on("moved", save).on("session-end", save);
  app.on("before-quit", save);
  window.once("closed", () => app.off("before-quit", save));
  return window;
}
