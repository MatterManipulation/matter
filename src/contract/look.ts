// How Matter's look is chosen, as Settings → Appearance and an agent's
// matter_appearance both choose it: shared by the server and the page, and
// no part of the kit's declarations.
import {
  type Appearance,
  GLASS_PRESETS,
  type Glass,
  resolveTheme,
  type Themes,
} from "../sdk/appearance.ts";
import type { Permissions } from "../sdk/contracts.ts";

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

/** The preset `glass` is, if it is one: Custom shows while it is none. */
export const glassPreset = (glass: Glass) =>
  GLASS_PRESETS.find(
    ({ glass: entry }) =>
      entry.blur === glass.blur &&
      entry.brightness === glass.brightness &&
      entry.saturation === glass.saturation &&
      entry.density === glass.density,
  );

/** Matter's own switch: agents change the background, theme, mode and glass
 * as Settings → Appearance does, on until the person turns it off. */
export const CHANGE_LOOK = { title: "Change Matter's look", default: true } as const;

/** Matter's allowed actions as main keeps and tells them: the kit's, and
 * "Change Matter's look", on unless `false`, so a `permissions.json` where
 * it is on reads as format 7 always did. Quarks are told it too, unnamed in
 * the kit's types. */
export interface Switches extends Permissions {
  readonly changeLook?: false;
}

/** Whether "Change Matter's look" is on in the allowed actions told. */
export const changesLook = (permissions: Permissions): boolean =>
  (permissions as Switches).changeLook !== false;
