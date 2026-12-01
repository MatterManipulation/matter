import { type Appearance, resolveTheme, type Themes } from "../sdk/appearance.ts";

/** `appearance` with theme `id` chosen: one of the other mode keeps the
 * theme it leaves as that mode's (`otherTheme`), so turning back finds it. */
export function withTheme(appearance: Appearance, themes: Themes, id: string): Appearance {
  const was = resolveTheme({ themes }, appearance.theme).theme;
  const next = resolveTheme({ themes }, id).theme;
  if (next.palette.mode === was.palette.mode) return { ...appearance, theme: id };
  return { ...appearance, theme: id, otherTheme: was.id };
}

/** `appearance` turned to `mode`: that mode's last theme (`otherTheme`),
 * where it is still among `themes`, else its first. */
export function withMode(
  appearance: Appearance,
  themes: Themes,
  mode: "dark" | "light",
): Appearance {
  const last = themes.find(
    (theme) => theme.id === appearance.otherTheme && theme.palette.mode === mode,
  );
  const next = last ?? themes.find((theme) => theme.palette.mode === mode);
  return next ? withTheme(appearance, themes, next.id) : appearance;
}
