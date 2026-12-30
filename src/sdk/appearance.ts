import type { Appearance, Glass } from "./appearance-schema.ts";
import { contrast, fromOklch, hueOf, lift, mix, ratio } from "./color.ts";
import { DEFAULT_FONT } from "./fonts.ts";

/** The colors a theme's `colors.toml` must define, each one Matter paints
 * with (`themeVariables`, `logoColors`); other keys are ignored. */
export const PALETTE_KEYS = [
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
export type ThemePalette = { mode: "dark" | "light" } & Record<
  (typeof PALETTE_KEYS)[number],
  string
>;
export interface ThemeRecord {
  /** A built-in's is its folder's name; a quark's is `<quark>/<name>`, so
   * it never collides with one. */
  id: string;
  name: string;
  source: "built-in" | "quark";
  /** The installed quark a `quark` theme comes with. */
  quark?: { id: string; title: string };
  palette: ThemePalette;
}

/** A theme's name as people read it, from its folder's: `tokyo-night` is "Tokyo Night". */
export function themeName(folder: string) {
  return folder
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const LINE = /^([a-z_]+)\s*=\s*"([^"\\]*)"\s*(?:#.*)?$/;

/** Reads the flat `key = "value"` subset of TOML that theme palettes use. Any
 * other line is an error, so a malformed file is reported rather than half-read. */
export function parsePalette(text: string): ThemePalette {
  const values = new Map<string, string>();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = LINE.exec(line);
    if (!match) throw new Error(`line ${index + 1} is not a key = "value" pair`);
    values.set(match[1] as string, match[2] as string);
  }
  const mode = values.get("mode");
  if (mode !== "dark" && mode !== "light") throw new Error('mode must be "dark" or "light"');
  const palette: Record<string, string> = { mode };
  for (const key of PALETTE_KEYS) {
    const value = values.get(key);
    if (!value || !HEX.test(value)) throw new Error(`${key} must be a #rrggbb color`);
    palette[key] = value;
  }
  return palette as ThemePalette;
}

export type { Appearance, Glass } from "./appearance-schema.ts";

/** The thinnest glass Appearance allows: the window colour at this density
 * over the backdrop (`appearance-schema.ts` takes it as its minimum). */
export const GLASS_DENSITY_MIN = 0.3;

/** How wide Matter's mark is in the title row, in CSS pixels, from the least
 * to the most Appearance allows: at the most its glow still fits in a
 * phone's row, the window's head there (`TITLE_ROW_HEIGHT`). */
export const MARK_SIZE = { min: 48, max: 90 } as const;

/** The glass Matter starts with: thin, so the backdrop shows through. */
const THIN = { blur: 4, brightness: 1, saturation: 1.2, density: 0.5 } as const satisfies Glass;
/** Appearance's glass presets; the first that matches the settings is shown chosen. */
export const GLASS_PRESETS = [
  {
    id: "frosted",
    title: "Frosted",
    glass: { blur: 24, brightness: 0.9, saturation: 1.1, density: 0.6 },
  },
  {
    id: "soft-wash",
    title: "Soft wash",
    glass: { blur: 18, brightness: 1, saturation: 1.25, density: 0.68 },
  },
  {
    id: "glow",
    title: "Glow",
    glass: { blur: 6, brightness: 1.25, saturation: 1.4, density: 0.86 },
  },
  {
    id: "crisp",
    title: "Crisp",
    glass: { blur: 2, brightness: 1.15, saturation: 1.3, density: 0.89 },
  },
  { id: "thin", title: "Thin", glass: THIN },
  // The window's own colour at full density, with no blur: nothing behind shows.
  {
    id: "solid",
    title: "Solid",
    glass: { blur: 0, brightness: 1, saturation: 1, density: 1 },
  },
] as const satisfies readonly { id: string; title: string; glass: Glass }[];
const DEFAULT_GLASS: Glass = THIN;

export const DEFAULT_APPEARANCE: Appearance = {
  theme: "tokyo-night",
  font: DEFAULT_FONT,
  shape: "rounded",
  density: "comfortable",
  glass: DEFAULT_GLASS,
  backdrop: { quark: "appearance", name: "space" },
  mark: { size: MARK_SIZE.min },
};

/** Matter always has a theme to paint with: a list read with none is refused
 * where it is read, so nothing that paints has to handle an empty one. */
export type Themes = readonly [ThemeRecord, ...ThemeRecord[]];
/** Every theme, with the problems the person should see while reading them,
 * such as an unreadable theme file. */
export interface ThemeCatalogue {
  themes: Themes;
  notices: readonly string[];
}

/** The startup snapshot Electron main hands the renderer before it paints. */
export interface AppearanceSnapshot extends ThemeCatalogue {
  appearance: Appearance;
}

/** The theme to paint: the chosen one, or the default when it is unavailable. */
export function resolveTheme(catalogue: { themes: Themes }, id: string) {
  const chosen = catalogue.themes.find((theme) => theme.id === id);
  const fallback = catalogue.themes.find((theme) => theme.id === DEFAULT_APPEARANCE.theme);
  return { theme: chosen ?? fallback ?? catalogue.themes[0], missing: chosen === undefined };
}

/** The color roles every surface and quark styles with; the only colors quarks use. */
export const COLOR_ROLES = [
  "--matter-backdrop",
  "--matter-window",
  "--matter-raised",
  "--matter-sunken",
  "--matter-border",
  "--matter-border-subtle",
  "--matter-text",
  "--matter-text-strong",
  "--matter-text-secondary",
  "--matter-text-faint",
  "--matter-accent",
  "--matter-on-accent",
  "--matter-ok",
  "--matter-warn",
  "--matter-danger",
  "--matter-info",
  "--matter-added",
  "--matter-removed",
  "--matter-hue-1",
  "--matter-hue-2",
  "--matter-hue-3",
  "--matter-hue-4",
  "--matter-hue-5",
  "--matter-hue-6",
  "--matter-shadow-color",
] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];
/** Fonts and radii set by the font and shape choices, and sizes, each with a
 * value at the desk and one in the hand (see tokens.css).
 * `--matter-font` is for text and `--matter-font-display` for titles (the text
 * font unless the choice has a title font of its own); `--matter-font-mono` is
 * for code and data only, in the monospace font paired with the choice.
 * `--matter-size-*` are text sizes, `--matter-row` and `-tall` a row's least
 * height with one line and with two, `--matter-gutter` the room at a page's
 * sides, `--matter-target` what a press needs, `--matter-bar` the height of the
 * bar at the foot, `--matter-bar-room` what a scroller leaves free over it, and
 * `--matter-head-room` what a view over its whole page leaves free under its
 * head (`useFullPage`). */
export const TYPE_AND_SHAPE_VARIABLES = [
  "--matter-font",
  "--matter-font-display",
  "--matter-font-mono",
  "--matter-radius",
  "--matter-radius-small",
  "--matter-radius-pill",
  "--matter-size-large",
  "--matter-size-title",
  "--matter-size-body",
  "--matter-size-small",
  "--matter-size-caption",
  "--matter-size-code",
  "--matter-row",
  "--matter-row-tall",
  "--matter-gutter",
  "--matter-target",
  "--matter-bar",
  "--matter-bar-room",
  "--matter-head-room",
] as const;

/** How things move, the same for Matter and every quark (set in
 * `src/renderer/styles/tokens.css`): a state's colour changes in quick, a
 * small thing arrives in arrive and leaves in leave, a window-sized one moves
 * in move; arrivals ease out, departures ease in, a move in place eases both
 * ways. Under reduced motion arrive, leave and move are 0, so what uses them
 * is still with no media query of its own. */
export const MOTION_VARIABLES = [
  "--matter-motion-quick",
  "--matter-motion-arrive",
  "--matter-motion-leave",
  "--matter-motion-move",
  "--matter-ease-out",
  "--matter-ease-in",
  "--matter-ease-move",
] as const;

/** OKLCH hue windows a status slot must fall in to keep its meaning; some
 * themes put other hues in these slots. */
const STATUS_HUES = {
  ok: [100, 170],
  warn: [45, 100],
  danger: [345, 45],
  info: [175, 290],
} as const;

/** Matter's own color for each status, for a theme whose slot holds another
 * hue or none (a grey theme's): made readable as a slot is, so danger, warn,
 * info and ok stay tellable apart in every theme. */
const STATUS_COLORS = {
  ok: "#2f9e44",
  warn: "#e8a317",
  danger: "#e03131",
  info: "#1c7ed6",
} as const;

/** The tint under a diff's added or removed line: the theme's own green or
 * red at one OKLCH lightness and chroma, a sixth of it over the panel. The
 * status roles can't give it: in light themes they are darkened to read as
 * text. Text on it keeps its contrast in every theme (`tests/themes.test.ts`). */
const LINE_TINT = { lightness: 0.7, chroma: 0.15, share: 0.16 } as const;
const lineTint = (slot: string) =>
  fromOklch(LINE_TINT.lightness, LINE_TINT.chroma, hueOf(slot).hue) +
  Math.round(LINE_TINT.share * 255)
    .toString(16)
    .padStart(2, "0");

/** WCAG 2's ratio every text role reaches, where the theme's own text does:
 * text of any size, the small labels included. */
const TEXT_RATIO = 4.5;

function inHueWindow(color: string, [from, to]: readonly [number, number]) {
  const { hue, chroma } = hueOf(color);
  if (chroma < 0.04) return false;
  return from <= to ? hue >= from && hue <= to : hue >= from || hue <= to;
}

/** Palette to color roles. Surfaces and borders are the text color mixed into
 * the window color, so every theme gets the same elevation steps. Text levels,
 * the accent, status and category hues are lifted just enough to stay readable
 * as they are drawn: on their solid surface, and through the thinnest glass
 * over the backdrop's sky (APCA Lc 60 for secondary text, 45 for the rest, and
 * WCAG's 4.5:1 for text of any size), never beyond the theme's own text. A
 * status slot outside its hue takes Matter's own color for that status. */
export function themeVariables(palette: ThemePalette): Record<ColorRole, string> {
  const window = palette.background;
  const text = palette.foreground;
  // Raised is a tint of the text: over a solid window, and over its glass.
  const tint = (under: string) => mix(text, under, 0.06);
  const raised = tint(window);
  // What text is drawn on at the least contrast the glass allows.
  const drawn = mix(window, palette.darker_background, GLASS_DENSITY_MIN);
  const surfaces = [window, raised, drawn, tint(drawn)];
  const readable = (color: string, background: string, floor: number, toward = text) =>
    lift(
      color,
      toward,
      (candidate) =>
        [background, drawn].every(
          (under) => contrast(candidate, under) >= Math.min(floor, contrast(text, under)),
        ) &&
        surfaces.every(
          (under) => ratio(candidate, under) >= Math.min(TEXT_RATIO, ratio(text, under)),
        ),
    );
  const secondary = readable(mix(text, window, 0.65), raised, 60);
  // Never louder than secondary: where both rise to the floor, they meet there.
  const faint = [readable(mix(text, window, 0.45), raised, 45), secondary].reduce((a, b) =>
    contrast(a, raised) <= contrast(b, raised) ? a : b,
  );
  // The theme's own colour for a status, or Matter's where its slot holds another hue.
  const statusSlot = (slot: string, kind: keyof typeof STATUS_HUES) =>
    inHueWindow(slot, STATUS_HUES[kind]) ? slot : STATUS_COLORS[kind];
  const status = (slot: string, kind: keyof typeof STATUS_HUES) =>
    // A light theme's text may be blue or purple: darken the status without
    // mixing that hue into it, so amber stays amber and green stays green.
    readable(statusSlot(slot, kind), window, 45, palette.mode === "light" ? "#000000" : text);
  const accent = readable(palette.accent, window, 45);
  const onAccent = [window, text, "#ffffff", "#000000"].reduce((best, candidate) =>
    contrast(candidate, accent) > contrast(best, accent) ? candidate : best,
  );
  const strong =
    contrast(palette.bright_foreground, window) > contrast(text, window)
      ? palette.bright_foreground
      : text;
  const hue = (slot: string) => readable(slot, window, 45);
  return {
    "--matter-backdrop": palette.darker_background,
    "--matter-window": window,
    "--matter-raised": raised,
    "--matter-sunken": palette.dark_background,
    "--matter-border": mix(text, window, 0.24),
    "--matter-border-subtle": mix(text, window, 0.12),
    "--matter-text": text,
    "--matter-text-strong": strong,
    "--matter-text-secondary": secondary,
    "--matter-text-faint": faint,
    "--matter-accent": accent,
    "--matter-on-accent": onAccent,
    "--matter-ok": status(palette.green, "ok"),
    "--matter-warn": status(palette.yellow, "warn"),
    "--matter-danger": status(palette.red, "danger"),
    "--matter-info": status(palette.blue, "info"),
    // From the slot's own hue and at a shared lightness, independent of
    // how dark the status role had to become to read as text.
    "--matter-added": lineTint(statusSlot(palette.green, "ok")),
    "--matter-removed": lineTint(statusSlot(palette.red, "danger")),
    // Category hues: distinct colors with no status meaning, such as one per
    // environment or target kind. Reuse wraps around after six.
    "--matter-hue-1": hue(palette.cyan),
    "--matter-hue-2": hue(palette.yellow),
    "--matter-hue-3": hue(palette.green),
    "--matter-hue-4": hue(palette.magenta),
    "--matter-hue-5": hue(palette.red),
    "--matter-hue-6": hue(palette.blue),
    "--matter-shadow-color": palette.mode === "dark" ? "#000000" : text,
  };
}
