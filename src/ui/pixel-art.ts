/**
 * Matter's pixel art, the look its backgrounds, mark and intro share: every
 * colour a share of a theme colour laid over the theme's darkest background
 * (`tinter`), gradients settled into ordered dithering (`threshold`, `ramp`),
 * art drawn once as pixels (`Pixels`) and painted sharp (`paint`), and random
 * that draws the same every time (`seeded`).
 */
import type { ThemePalette } from "../sdk/appearance.ts";
import { mix, rgb } from "../sdk/color.ts";

export { mix, rgb };

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, row by row, as in `ImageData`. */
  data: Uint8ClampedArray<ArrayBuffer>;
}

export type Rgb = readonly [number, number, number];

// Ordered 4×4 dithering, so gradients settle into stable pixel patterns.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
export const threshold = (x: number, y: number) => BAYER[(y & 3) * 4 + (x & 3)] as number;

/** `share` of a palette color laid over the backdrop's ground, the theme's
 * darkest background: every backdrop color is one of these. */
export function tinter(palette: ThemePalette) {
  return (color: string, share: number) => rgb(mix(color, palette.darker_background, share));
}

/** A color as one little-endian RGBA word, as pixels are laid out on Apple Silicon. */
export const pack = ([r, g, b]: Rgb) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;

/** The step a dark-to-bright ramp of `steps` colors picks for `value`,
 * dithering between neighbouring steps. */
function step(steps: number, value: number, dither: number): number {
  const index = Math.floor(value * steps + (dither - 0.5) * 0.9);
  return Math.max(0, Math.min(steps - 1, index));
}

/** Picks from a dark-to-bright ramp, dithering between neighbouring steps. */
export function ramp(colors: readonly Rgb[], value: number, dither: number): Rgb {
  return colors[step(colors.length, value, dither)] as Rgb;
}

/** Where a ramp sits in a theme's list of inks (`inkList`): its first place and its steps. */
interface RampPlace {
  first: number;
  steps: number;
}
export type InkLayout<Name extends string> = Record<Name, RampPlace>;

/** `ramp` for art drawn as places in a list of inks: the place picked. */
export function pick({ first, steps }: RampPlace, value: number, dither: number): number {
  return first + step(steps, value, dither);
}

/** A theme's inks as one list, ramp after ramp after place 0, which is clear:
 * `words` packs them, `color` reads one back, and `layout` says where each
 * ramp sits. Art drawn once as places in the list (`colored`) takes any
 * theme's colors with a lookup per pixel, since no theme changes how many
 * steps a ramp has, so every theme's layout is the same. */
export function inkList<Name extends string>(ramps: Record<Name, readonly Rgb[]>) {
  const list: Rgb[] = [];
  const layout = {} as InkLayout<Name>;
  for (const name in ramps) {
    layout[name] = { first: list.length + 1, steps: ramps[name].length };
    list.push(...ramps[name]);
  }
  return {
    layout,
    words: Uint32Array.of(0, ...list.map(pack)),
    color: (place: number) => list[place - 1] as Rgb,
  };
}

/** Art drawn as places in a list of inks (`inkList`), in the `words` of one theme's. */
export function colored(places: Uint8Array, words: Uint32Array): Uint32Array<ArrayBuffer> {
  const pixels = new Uint32Array(places.length);
  for (let i = 0; i < places.length; i++) pixels[i] = words[places[i] as number] as number;
  return pixels;
}

/** Smooth value noise over a wrapping 17×17 grid. */
export function valueNoise(next: () => number) {
  const size = 17;
  const grid = Array.from({ length: size * size }, next);
  const wrap = (n: number) => ((n % size) + size) % size;
  const at = (x: number, y: number) => grid[wrap(y) * size + wrap(x)] as number;
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const sx = smooth(x - xi);
    const top = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx;
    const bottom = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx;
    return top + (bottom - top) * smooth(y - yi);
  };
}

/** A stable 0–1 hash of two integers. */
export function hash(a: number, b: number): number {
  let h = Math.imul(a ^ Math.imul(b, 0x9e3779b1), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Sizes `canvas` to `pixels` and paints them. */
export function paint(canvas: HTMLCanvasElement, pixels: Pixels) {
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  canvas
    .getContext("2d")
    ?.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
}

/** A seeded random in [0, 1), the same sequence for the same seed: art drawn
 * from it looks alike every time it draws. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
