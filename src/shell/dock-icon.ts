import { nativeImage } from "electron";
import { type LogoColors, rampAt } from "../sdk/logo.ts";

const SIZE = 512;
// macOS's icon grid: the tile fills 824 of 1024 points, with rounded corners.
const INSET = 50;
const RADIUS = 92;

/** The dock icon in one theme: the grayscale lattice mapped onto the theme's
 * ramp, inside a tile with a transparent margin. */
export function dockIcon(artPath: string, colors: LogoColors): Electron.NativeImage {
  const art = nativeImage.createFromPath(artPath).resize({ width: SIZE, height: SIZE }).toBitmap();
  const out = Buffer.alloc(SIZE * SIZE * 4);
  const lut = Array.from({ length: 256 }, (_, level) => rampAt(colors.ramp, level));
  const body = SIZE - 2 * INSET;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      // Distance outside the rounded tile, for an anti-aliased edge.
      const dx = Math.max(Math.abs(x + 0.5 - SIZE / 2) - (body / 2 - RADIUS), 0);
      const dy = Math.max(Math.abs(y + 0.5 - SIZE / 2) - (body / 2 - RADIUS), 0);
      const coverage = Math.min(1, Math.max(0, RADIUS + 0.5 - Math.hypot(dx, dy)));
      const i = (y * SIZE + x) * 4;
      if (!coverage) continue;
      // The bitmap is BGRA; the art is gray, so any channel is its brightness.
      const [r, g, b] = lut[art[i + 1] as number] as [number, number, number];
      // Native images take premultiplied color, so an edge pixel darkens with its alpha.
      const alpha = Math.round(coverage * 255);
      out[i] = Math.round((b * alpha) / 255);
      out[i + 1] = Math.round((g * alpha) / 255);
      out[i + 2] = Math.round((r * alpha) / 255);
      out[i + 3] = alpha;
    }
  }
  return nativeImage.createFromBitmap(out, { width: SIZE, height: SIZE });
}
