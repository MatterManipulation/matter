/** Every font Matter ships, once: Appearance's picker lists the choices, the
 * renderer loads a family's files when it is used, and main checks a saved
 * choice against them. The files are in `src/renderer/assets/fonts/`, each
 * family's license beside them. */

export interface FontFamily {
  /** The CSS family name the files are registered under. */
  name: string;
  /** What the browser falls back to while the files load, or if one fails. */
  fallback: "sans" | "mono";
  /** Each file and the weights it covers: one weight, or a variable range. */
  files: readonly { file: string; weight: string }[];
}

const each = (stem: string, weights: readonly number[], ext = "woff2") =>
  weights.map((weight) => ({ file: `${stem}-${weight}.${ext}`, weight: String(weight) }));
const variable = (file: string) => [{ file, weight: "100 900" }];

export const FONT_FAMILIES = {
  "instrument-sans": {
    name: "Instrument Sans",
    fallback: "sans",
    files: each("instrument-sans", [400, 500, 600, 700], "ttf"),
  },
  inter: { name: "Inter", fallback: "sans", files: variable("inter.woff2") },
  "space-grotesk": {
    name: "Space Grotesk",
    fallback: "sans",
    files: variable("space-grotesk.woff2"),
  },
  sora: { name: "Sora", fallback: "sans", files: variable("sora.woff2") },
  manrope: { name: "Manrope", fallback: "sans", files: variable("manrope.woff2") },
  "ibm-plex-sans": {
    name: "IBM Plex Sans",
    fallback: "sans",
    files: variable("ibm-plex-sans.woff2"),
  },
  "dm-sans": { name: "DM Sans", fallback: "sans", files: variable("dm-sans.woff2") },
  "atkinson-hyperlegible-next": {
    name: "Atkinson Hyperlegible Next",
    fallback: "sans",
    files: variable("atkinson-hyperlegible-next.woff2"),
  },
  "jetbrains-mono": {
    name: "JetBrains Mono",
    fallback: "mono",
    files: each("jetbrains-mono", [400, 500, 600, 700], "ttf"),
  },
  "space-mono": { name: "Space Mono", fallback: "mono", files: each("space-mono", [400, 700]) },
  "ibm-plex-mono": {
    name: "IBM Plex Mono",
    fallback: "mono",
    files: each("ibm-plex-mono", [400, 500, 600, 700]),
  },
  "geist-mono": { name: "Geist Mono", fallback: "mono", files: variable("geist-mono.woff2") },
  "departure-mono": {
    name: "Departure Mono",
    fallback: "mono",
    files: [{ file: "departure-mono.woff2", weight: "400" }],
  },
  "pixelify-sans": {
    name: "Pixelify Sans",
    fallback: "sans",
    files: variable("pixelify-sans.woff2"),
  },
  silkscreen: { name: "Silkscreen", fallback: "sans", files: each("silkscreen", [400, 700]) },
} as const satisfies Record<string, FontFamily>;
export type FontFamilyId = keyof typeof FONT_FAMILIES;
/** The families that are monospace, so only one can pair with a font for code. */
export type MonoFamilyId = {
  [Id in FontFamilyId]: (typeof FONT_FAMILIES)[Id]["fallback"] extends "mono" ? Id : never;
}[FontFamilyId];

/** A choice in the picker: the family text and labels use, for pixel titles
 * the one titles use, and the monospace one code and data use when it is not
 * JetBrains Mono. A monospace choice is its own. */
export interface FontChoice {
  id: string;
  name: string;
  group: "sans" | "mono" | "pixel";
  text: FontFamilyId;
  display?: FontFamilyId;
  mono?: MonoFamilyId;
}

/** Instrument Sans leads: the first choice is the default. */
export const FONTS = [
  { id: "instrument-sans", name: "Instrument Sans", group: "sans", text: "instrument-sans" },
  { id: "inter", name: "Inter", group: "sans", text: "inter" },
  {
    id: "space-grotesk",
    name: "Space Grotesk",
    group: "sans",
    text: "space-grotesk",
    mono: "space-mono",
  },
  { id: "sora", name: "Sora", group: "sans", text: "sora" },
  { id: "manrope", name: "Manrope", group: "sans", text: "manrope" },
  {
    id: "ibm-plex-sans",
    name: "IBM Plex Sans",
    group: "sans",
    text: "ibm-plex-sans",
    mono: "ibm-plex-mono",
  },
  { id: "dm-sans", name: "DM Sans", group: "sans", text: "dm-sans" },
  {
    id: "atkinson-hyperlegible-next",
    name: "Atkinson Hyperlegible Next",
    group: "sans",
    text: "atkinson-hyperlegible-next",
  },
  { id: "jetbrains-mono", name: "JetBrains Mono", group: "mono", text: "jetbrains-mono" },
  { id: "space-mono", name: "Space Mono", group: "mono", text: "space-mono" },
  { id: "ibm-plex-mono", name: "IBM Plex Mono", group: "mono", text: "ibm-plex-mono" },
  { id: "geist-mono", name: "Geist Mono", group: "mono", text: "geist-mono" },
  { id: "departure-mono", name: "Departure Mono", group: "mono", text: "departure-mono" },
  {
    id: "pixelify-titles",
    name: "Pixelify Sans titles",
    group: "pixel",
    text: "space-grotesk",
    display: "pixelify-sans",
    mono: "space-mono",
  },
  {
    id: "silkscreen-titles",
    name: "Silkscreen titles",
    group: "pixel",
    text: "instrument-sans",
    display: "silkscreen",
  },
] as const satisfies readonly FontChoice[];
export type FontId = (typeof FONTS)[number]["id"];

const DEFAULT: FontChoice = FONTS[0];
export const DEFAULT_FONT: FontId = FONTS[0].id;
const PAIRED_MONO: MonoFamilyId = "jetbrains-mono";
const isMono = (id: FontFamilyId): id is MonoFamilyId => FONT_FAMILIES[id].fallback === "mono";

/** The family code and data use with a choice (`--matter-font-mono`). */
export function codeFamily(font: FontChoice): MonoFamilyId {
  return isMono(font.text) ? font.text : (font.mono ?? PAIRED_MONO);
}

/** The choice to paint: the saved one, or the default when the catalogue no
 * longer has it. */
export function resolveFont(id: string): { font: FontChoice; missing: boolean } {
  const chosen: FontChoice | undefined = FONTS.find((font) => font.id === id);
  return { font: chosen ?? DEFAULT, missing: chosen === undefined };
}

/** What each kind of family falls back to: faces every system has, which a
 * page an agent shows (`src/shell/page-rules.ts`) uses as Matter's, since
 * the families Matter ships load only in its own page. */
export const FONT_FALLBACKS = {
  sans: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif',
  // A shell prompt's icons are Nerd Font glyphs, which no font Matter carries
  // draws: the symbols font draws them where the person has installed it.
  mono: '"Symbols Nerd Font Mono", "SF Mono", "Cascadia Code", monospace',
} as const;
/** A family as a CSS font stack, its fallback after it. */
export function fontStack(id: FontFamilyId): string {
  const family = FONT_FAMILIES[id];
  return `"${family.name}", ${FONT_FALLBACKS[family.fallback]}`;
}
