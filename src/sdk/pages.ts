import { COLOR_ROLES, type ThemePalette, themeVariables } from "./appearance.ts";

/** A page an agent shows (`matter_html_render`) is kept with its conversation
 * up to this many characters. */
export const PAGE_HTML_LIMIT = 1_000_000;
/** The most characters of a page's title. */
export const PAGE_TITLE_MAX = 256;
/** The width a page is drawn at to measure and check it: the conversation's column. */
export const PAGE_WIDTH = 760;
/** The height of the window a check draws a page in to measure it: a page
 * whose height follows its frame's (a box in `vh`) takes it from this. */
export const PAGE_HEIGHT_SHOWN = 600;
/** The most of a page's height a check sees. */
export const PAGE_HEIGHT_SEEN = 1_600;
/** The Electron session only pages use: it loads nothing but them. */
export const PAGES_PARTITION = "matter-pages";

export type { PageTheme } from "./pages-schema.ts";

import type { PageTheme } from "./pages-schema.ts";
/** The names a page's theme sets. */
export const PAGE_THEME_NAMES = [...COLOR_ROLES, "color-scheme"];

/** A page's theme from the palette Matter paints with, as the window's own variables are. */
export function paletteTheme(palette: ThemePalette): PageTheme {
  return { ...themeVariables(palette), "color-scheme": palette.mode };
}
