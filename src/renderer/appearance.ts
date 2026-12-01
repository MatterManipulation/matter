import {
  type Appearance,
  resolveTheme,
  type ThemeCatalogue,
  type ThemeRecord,
  type Themes,
  themeVariables,
} from "../sdk/appearance.ts";
import { codeFamily, fontStack, resolveFont } from "../sdk/fonts.ts";
import { rememberFirstLook } from "./first-look.ts";
import { loadFont } from "./fonts.ts";

/** Paints the whole window: the theme's color roles and the font's stacks as
 * variables, and the other choices as attributes that the stylesheets turn into
 * shapes. Answers once the font's files have loaded, whether they all did. */
export function applyAppearance(
  root: HTMLElement,
  themes: Themes,
  appearance: Appearance,
): Promise<boolean> {
  const { theme } = resolveTheme({ themes }, appearance.theme);
  const variables = themeVariables(theme.palette);
  for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
  // The next start paints this first, before its styles load; this one's
  // first background gives way to the styles' now.
  rememberFirstLook(variables["--matter-backdrop"], theme.palette.mode);
  root.style.removeProperty("background-color");

  const { glass } = appearance;
  root.style.setProperty("--matter-glass-density", `${Math.round(glass.density * 100)}%`);
  root.style.setProperty("--matter-glass-blur", `${glass.blur}px`);
  // The same, where the window is the page and less of it is left (compact.css).
  root.style.setProperty("--matter-page-blur", `${glass.blur}px`);
  root.style.setProperty("--matter-glass-brightness", String(glass.brightness));
  root.style.setProperty("--matter-glass-saturation", String(glass.saturation));
  // Below full density the window is glass, and a quark's view is part of it (glass.css).
  root.toggleAttribute("data-glass", glass.density < 1);
  const { font } = resolveFont(appearance.font);
  root.style.setProperty("--matter-font", fontStack(font.text));
  root.style.setProperty("--matter-font-display", fontStack(font.display ?? font.text));
  root.style.setProperty("--matter-font-mono", fontStack(codeFamily(font)));
  root.dataset.mode = theme.palette.mode;
  // Native scrollbars and form controls follow the theme's mode.
  root.style.colorScheme = theme.palette.mode;
  root.dataset.font = font.id;
  root.dataset.shape = appearance.shape;
  root.dataset.density = appearance.density;
  return loadFont(font);
}

/** The catalogue main sent, keeping each theme `shown` has that reads the same,
 * and `shown` itself when nothing changed. Main sends it again after quark
 * changes, and what paints from a palette (the backdrops' art, built pixel by
 * pixel) is drawn anew for every new palette object. Values compare as JSON:
 * keys in another order count as a change, which only paints again. */
export function keptCatalogue(shown: ThemeCatalogue, sent: ThemeCatalogue): ThemeCatalogue {
  const before = new Map(shown.themes.map((theme) => [theme.id, theme]));
  const kept = (theme: ThemeRecord) => {
    const old = before.get(theme.id);
    return old && JSON.stringify(old) === JSON.stringify(theme) ? old : theme;
  };
  const [first, ...rest] = sent.themes;
  const themes: Themes = [kept(first), ...rest.map(kept)];
  const sameThemes =
    themes.length === shown.themes.length &&
    themes.every((theme, index) => theme === shown.themes[index]);
  const sameNotices = JSON.stringify(sent.notices) === JSON.stringify(shown.notices);
  if (sameThemes && sameNotices) return shown;
  return { themes: sameThemes ? shown.themes : themes, notices: sent.notices };
}
