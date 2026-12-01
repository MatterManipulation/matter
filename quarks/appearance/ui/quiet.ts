import type { ThemePalette } from "@matter/sdk/window";
import { pixelArt } from "@matter/ui";

const { rgb, tinter } = pixelArt;

/** The glass Matter starts with: half the window's colour over the art, which
 * a phone doesn't blur. */
const GLASS = { density: 0.5, saturation: 1.2 } as const;
/** WCAG 2's contrast of body text, with a little over for what lies round a part. */
const READS = 4.55;
/** A part is never put out: a theme whose words don't read on its own ground
 * can't be helped by the art. */
const LEAST = 0.3;
const STEP = 0.02;

const luminance = (color: readonly [number, number, number]) => {
  const [r, g, b] = color.map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** How much of its light a part of the art keeps on a small stage, where a
 * window's words lie over all of it: as much of each of its inks, a colour and
 * its share, as lets the theme's text read through the glass over it. `fills`
 * is how much of a letter's box its brightest inks fill. */
export function quietLight(
  palette: ThemePalette,
  inks: readonly (readonly [color: string, share: number])[],
  fills = 1,
): number {
  const tint = tinter(palette);
  const pane = rgb(palette.background);
  const words = luminance(rgb(palette.foreground));
  const reads = (light: number) =>
    inks.every(([color, share]) => {
      const art = tint(color, share * light * fills);
      const grey = 0.213 * art[0] + 0.715 * art[1] + 0.072 * art[2];
      const seen = art.map((value, channel) => {
        const strong = Math.min(255, Math.max(0, grey + GLASS.saturation * (value - grey)));
        return (pane[channel] as number) * GLASS.density + strong * (1 - GLASS.density);
      }) as [number, number, number];
      const behind = luminance(seen);
      const [over, under] = [Math.max(words, behind), Math.min(words, behind)];
      return (over + 0.05) / (under + 0.05) >= READS;
    });
  let light = 1;
  while (light > LEAST && !reads(light)) light -= STEP;
  return light;
}
