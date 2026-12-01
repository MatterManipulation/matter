import type { ThemePalette } from "./appearance.ts";
import { mix, rgb } from "./color.ts";

/** Matter's lattice in one theme. The art is grayscale; its black becomes the
 * tile and its brightness climbs `ramp`, so the mark takes each theme's accent.
 * A dark theme gets a dark tile with light nodes, a light theme a near-white
 * tile with deep ones. */
export interface LogoColors {
  tile: string;
  /** Evenly spaced colors from the art's black to its white. */
  ramp: readonly string[];
}

const lightness = (hex: string) => {
  const [r, g, b] = rgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export function logoColors(palette: ThemePalette): LogoColors {
  const accent = palette.accent;
  if (palette.mode === "dark") {
    const tile = palette.darker_background;
    return {
      tile,
      ramp: [
        tile,
        mix(accent, tile, 0.3),
        mix(accent, "#000000", 0.7),
        accent,
        mix(accent, "#ffffff", 0.5),
        "#ffffff",
      ],
    };
  }
  const lightest = [
    palette.background,
    palette.lighter_background,
    palette.darker_background,
  ].reduce((best, color) => (lightness(color) > lightness(best) ? color : best));
  const tile = mix(lightest, "#ffffff", 0.4);
  return {
    tile,
    ramp: [
      tile,
      mix(accent, tile, 0.35),
      mix(accent, "#ffffff", 0.9),
      accent,
      mix(accent, "#000000", 0.55),
      mix(accent, "#000000", 0.35),
    ],
  };
}

/** The ramp's color for a brightness of 0–255, interpolated as those tables are. */
export function rampAt(ramp: readonly string[], level: number): [number, number, number] {
  const position = (level / 255) * (ramp.length - 1);
  const index = Math.min(ramp.length - 2, Math.floor(position));
  const share = position - index;
  const [lr, lg, lb] = rgb(ramp[index] as string);
  const [hr, hg, hb] = rgb(ramp[index + 1] as string);
  const at = (low: number, high: number) => Math.round(low + (high - low) * share);
  return [at(lr, hr), at(lg, hg), at(lb, hb)];
}
