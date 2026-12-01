import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThemePalette } from "@matter/sdk/window";
import { expect, test } from "vitest";
import {
  createPlanet,
  createSky,
  PLANET_CANVAS,
  paintQuasarFrame,
  QUASAR,
  QUASAR_CENTER,
} from "../ui/sky-art.ts";
import { SMALL_PIXEL } from "../ui/small-stage.ts";
import { createOrrery, paintSun } from "../ui/solar-art.ts";
import { createStarfield } from "../ui/starfield.ts";
import { tokyoNight } from "./fixtures/palettes.ts";

const folder = join(import.meta.dirname, "..", "themes");
/** The colours Matter paints with; each theme defines them all. */
const KEYS = [
  "accent",
  "background",
  "dark_background",
  "darker_background",
  "lighter_background",
  "foreground",
  "bright_foreground",
  "red",
  "yellow",
  "green",
  "blue",
  "cyan",
  "magenta",
] as const;

/** A theme's `colors.toml`, as Matter reads it: its mode and its `#rrggbb` colours. */
function palette(name: string) {
  const text = readFileSync(join(folder, name, "colors.toml"), "utf8");
  const value = (key: string) => new RegExp(`^${key} = "([^"]*)"$`, "m").exec(text)?.[1];
  return { mode: value("mode"), colors: Object.fromEntries(KEYS.map((key) => [key, value(key)])) };
}

/** WCAG 2's contrast ratio between two `#rrggbb` colours, 1 to 21. */
function contrast(a: string, b: string) {
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((at) => {
      const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const names = readdirSync(folder);

test.each(names)("%s's text and accent read on its windows", (name) => {
  const { colors } = palette(name);
  const on = (key: (typeof KEYS)[number]) =>
    contrast(colors[key] as string, colors.background as string);
  // WCAG 2's body text, and its non-text and large-text level for the accent.
  expect(on("foreground")).toBeGreaterThanOrEqual(4.5);
  expect(on("accent")).toBeGreaterThanOrEqual(3);
});

/** A `#rrggbb` colour's channels, and back. */
const channels = (hex: string) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
const hexOf = (rgb: readonly number[]) =>
  `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;

/** The glass Matter starts with, as a phone draws it: no blur. */
const GLASS = { density: 0.5, saturation: 1.2 };
/** A letter's box, in CSS pixels. */
const LETTER = 16;

/** A picture's part, its top left at (`x`, `y`) of the stage in art pixels. */
interface Part {
  pixels: { width: number; height: number; data: Uint8ClampedArray };
  x: number;
  y: number;
}

/** The least a theme's text contrasts with the glass over `parts`, back to
 * front, over a letter's box anywhere on the stage. */
function leastContrast(
  palette: ThemePalette,
  parts: readonly Part[],
  stage: { width: number; height: number; pixel: number },
) {
  const { width, height } = stage;
  const art = new Uint8ClampedArray(width * height * 3);
  const ground = channels(palette.darker_background);
  for (let at = 0; at < art.length; at += 3) art.set(ground, at);
  for (const { pixels, x: left, y: top } of parts)
    for (let y = Math.max(0, -top); y < Math.min(pixels.height, height - top); y++)
      for (let x = Math.max(0, -left); x < Math.min(pixels.width, width - left); x++) {
        const at = (y * pixels.width + x) * 4;
        if (pixels.data[at + 3])
          art.set(pixels.data.subarray(at, at + 3), ((top + y) * width + left + x) * 3);
      }
  const pane = channels(palette.background);
  const box = Math.round(LETTER / stage.pixel);
  let least = 21;
  for (let top = 0; top + box <= height; top += 2)
    for (let left = 0; left + box <= width; left += 2) {
      const behind = [0, 0, 0] as [number, number, number];
      for (let y = top; y < top + box; y++)
        for (let at = (y * width + left) * 3; at < (y * width + left + box) * 3; at += 3)
          for (let k = 0; k < 3; k++) behind[k] = (behind[k] as number) + (art[at + k] as number);
      const [r, g, b] = behind.map((sum) => sum / box ** 2) as [number, number, number];
      const grey = 0.213 * r + 0.715 * g + 0.072 * b;
      const glass = [r, g, b].map((value, k) => {
        const strong = Math.min(255, Math.max(0, grey + GLASS.saturation * (value - grey)));
        return (pane[k] as number) * GLASS.density + strong * (1 - GLASS.density);
      });
      least = Math.min(least, contrast(palette.foreground, hexOf(glass)));
    }
  return least;
}

const themed = (name: string) => {
  const { mode, colors } = palette(name);
  return { mode, ...colors } as unknown as ThemePalette;
};
const PHONES = [
  [360, 780],
  [412, 915],
  [780, 360],
  [915, 412],
] as const;
const DAY_START = new Date(2026, 10, 24).getTime();
const TICK_MS = 125;

/** Each of Matter's backgrounds on a stage of `across` × `down` CSS pixels as
 * its component lays it out there, at moments through its motion. */
const pictures = {
  *Space(colors: ThemePalette, across: number, down: number) {
    const stage = { width: Math.ceil(across / 2), height: Math.ceil(down / 2), pixel: 2 };
    const { pixels } = createStarfield(colors, stage.width, stage.height, {
      seed: 0x5ba7ce,
      far: true,
    });
    yield { stage, parts: [{ pixels, x: 0, y: 0 }] };
  },
  *Sky(colors: ThemePalette, across: number, down: number) {
    const stage = smallStageOf(across, down);
    const { width, height } = stage;
    const sky = createSky(colors, width, height);
    const planet = createPlanet(colors, true);
    for (let moment = 0; moment < 6; moment++) {
      planet.draw(moment * 80);
      yield {
        stage,
        parts: [
          { pixels: sky.pixels, x: 0, y: 0 },
          {
            pixels: paintQuasarFrame(colors, moment / 6, true),
            x: width - QUASAR_CENTER.right - QUASAR.width / 2,
            y: QUASAR_CENTER.top - QUASAR.height / 2,
          },
          { pixels: planet.pixels, x: 0, y: height - PLANET_CANVAS.height },
        ],
      };
    }
  },
  *"Solar system"(colors: ThemePalette, across: number, down: number) {
    const stage = smallStageOf(across, down);
    const { width, height } = stage;
    const stars = createStarfield(colors, width, height, {
      seed: 0x5eed,
      band: { x: width / 2, y: height / 2, normal: [0.5, 0.866], core: -width * 0.28 },
      andromeda: { x: width * 0.2, y: height * 0.22, angle: -0.6 },
    });
    const orrery = createOrrery({
      palette: colors,
      sun: paintSun(colors, true),
      width,
      height,
      now: DAY_START,
      started: DAY_START,
      titleRowEnd: 0,
      tickMs: TICK_MS,
      small: true,
    });
    for (let moment = 0; moment < 12; moment++) {
      orrery.draw(Math.floor(DAY_START / TICK_MS) + moment * 4001);
      yield {
        stage,
        parts: [
          { pixels: stars.pixels, x: 0, y: 0 },
          { pixels: orrery.pixels, x: 0, y: 0 },
        ],
      };
    }
  },
};
function smallStageOf(across: number, down: number) {
  const [width, height] = [across, down].map((side) => Math.ceil(side / SMALL_PIXEL)) as [
    number,
    number,
  ];
  return { width, height, pixel: SMALL_PIXEL };
}

const everyTheme = [["tokyo-night", tokyoNight], ...names.map((name) => [name, themed(name)])] as [
  string,
  ThemePalette,
][];
/** Matter's own dark theme and one light one, at every size; the rest at one. */
const FULLY = ["tokyo-night", "catppuccin-latte"];

test.each(everyTheme)(
  "words read over any part of the three pictures on a phone, through Matter's glass, in %s",
  (name, colors) => {
    for (const [title, picture] of Object.entries(pictures))
      for (const [across, down] of FULLY.includes(name) ? PHONES : PHONES.slice(0, 1))
        for (const { stage, parts } of picture(colors, across, down))
          expect(
            leastContrast(colors, parts, stage),
            `${title} ${across} × ${down}`,
          ).toBeGreaterThanOrEqual(4.5);
  },
);
