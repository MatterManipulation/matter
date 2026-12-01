import * as Effect from "effect/Effect";
import { type BrowserWindow, nativeImage } from "electron";
import type { WindowRect } from "../sdk/windows.ts";

/** A screenshot's longer side, in pixels, at most. */
const SCREENSHOT_MAX_SIDE = 2000;

/** The size that fits within `max` on the longer side, keeping the aspect ratio. */
export function fitWithin(width: number, height: number, max = SCREENSHOT_MAX_SIDE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** A PNG's pixel size, from its header. */
const pixels = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

/** Captures Matter's page, or one rectangle of it in the page's CSS pixels, at
 * the screen's real pixel size, scaled down to fit the longest-side cap, as
 * base64. Electron failing to capture is a defect: nothing a person or a quark
 * does causes it. */
export const capturePng = Effect.fn("capturePng")(function* (
  window: BrowserWindow,
  rect: WindowRect | undefined,
) {
  // The page's CSS pixels are zoomed before they reach the view.
  const zoom = window.webContents.getZoomFactor();
  const area = rect && {
    x: Math.round(rect.x * zoom),
    y: Math.round(rect.y * zoom),
    width: Math.round(rect.width * zoom),
    height: Math.round(rect.height * zoom),
  };
  const image = yield* Effect.promise(() => window.webContents.capturePage(area));
  const png = image.toPNG({ scaleFactor: Math.max(1, ...image.getScaleFactors()) });
  const size = pixels(png);
  const fitted = fitWithin(size.width, size.height);
  const scaled =
    fitted.width === size.width
      ? png
      : nativeImage
          .createFromBuffer(png, { scaleFactor: 1 })
          .resize({ ...fitted, quality: "good" })
          .toPNG();
  return scaled.toString("base64");
});
