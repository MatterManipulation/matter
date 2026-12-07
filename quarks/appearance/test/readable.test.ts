import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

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
