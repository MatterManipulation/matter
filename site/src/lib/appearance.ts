// Matter's themes and fonts, read when the site is built, so every page paints
// as the app does: each theme's colour roles and each font's stacks become CSS
// the page switches between with one attribute, before its first paint.
import {
  parsePalette,
  type ThemePalette,
  themeName,
  themeVariables,
} from "../../../src/sdk/appearance.ts";
import {
  codeFamily,
  DEFAULT_FONT,
  FONT_FAMILIES,
  FONTS,
  type FontFamilyId,
  fontStack,
} from "../../../src/sdk/fonts.ts";

/** A theme as the site offers it: the app's own, then the Appearance quark's,
 * by the ids the app gives them. */
export interface SiteTheme {
  id: string;
  name: string;
  palette: ThemePalette;
}

const builtIn = import.meta.glob<string>("../../../src/themes/*/colors.toml", {
  query: "?raw",
  import: "default",
  eager: true,
});
// Appearance, the quark the app comes with, as `pnpm build` makes it from quarks/.
const appearance = import.meta.glob<string>(
  "../../../dist/preinstalled/appearance/matter/themes/*/colors.toml",
  { query: "?raw", import: "default", eager: true },
);

const folder = (path: string) => path.split("/").at(-2) ?? path;

export const THEMES: readonly SiteTheme[] = [
  ...Object.entries(builtIn).map(([path, text]) => ({
    id: folder(path),
    name: themeName(folder(path)),
    palette: parsePalette(text),
  })),
  ...Object.entries(appearance)
    .map(([path, text]) => ({
      id: `appearance/${folder(path)}`,
      name: themeName(folder(path)),
      palette: parsePalette(text),
    }))
    .sort((a, b) => a.name.localeCompare(b.name)),
];
/** The theme the site opens in for a visitor who hasn't picked one: Retro 82, the
 * Appearance quark's. Matter itself opens in its own default. */
export const DEFAULT_THEME = "appearance/retro-82";
if (!THEMES.some((theme) => theme.id === DEFAULT_THEME))
  throw new Error(`The site's default theme, ${DEFAULT_THEME}, is missing from its build`);
if (THEMES.length < 2)
  throw new Error("The Appearance quark's themes are missing: run pnpm build first");

export { DEFAULT_FONT };

/** Where the site serves Matter's font files, as the `matterFonts` integration copies them. */
const FONT_PATH = "/assets/fonts";

/** Every theme's roles under `[data-theme]`, the default's on `:root` too, so a
 * page with no saved choice, or no script, paints in Matter's own theme. */
export function themeCss(): string {
  const block = (theme: SiteTheme) => {
    const roles = Object.entries(themeVariables(theme.palette))
      .map(([name, value]) => `${name}:${value};`)
      .join("");
    return `${roles}color-scheme:${theme.palette.mode};`;
  };
  const fallback = THEMES.find((theme) => theme.id === DEFAULT_THEME);
  return [
    `:root{${fallback ? block(fallback) : ""}}`,
    ...THEMES.map((theme) => `:root[data-theme="${theme.id}"]{${block(theme)}}`),
  ].join("\n");
}

/** Every family's faces, fetched only when a choice paints with them, and
 * each choice's stacks under `[data-font]`, the default's on `:root` too. */
export function fontCss(): string {
  const faces = (Object.keys(FONT_FAMILIES) as FontFamilyId[]).flatMap((id) =>
    FONT_FAMILIES[id].files.map(
      ({ file, weight }) =>
        `@font-face{font-family:"${FONT_FAMILIES[id].name}";src:url("${FONT_PATH}/${file}");font-weight:${weight};font-display:swap}`,
    ),
  );
  const stacks = FONTS.map((font) => {
    const rules = `--matter-font:${fontStack(font.text)};--matter-font-display:${fontStack("display" in font ? font.display : font.text)};--matter-font-mono:${fontStack(codeFamily(font))};`;
    return font.id === DEFAULT_FONT
      ? `:root,:root[data-font="${font.id}"]{${rules}}`
      : `:root[data-font="${font.id}"]{${rules}}`;
  });
  return [...faces, ...stacks].join("\n");
}

/** What the page's first script needs to restore a visitor's choice before it paints. */
export const CHOICES = {
  themes: Object.fromEntries(THEMES.map((theme) => [theme.id, theme.palette.mode])),
  fonts: FONTS.map((font) => font.id),
};
