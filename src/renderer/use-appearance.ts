import { useAtomValue } from "@effect/atom-react/Hooks";
import { useEffect, useState } from "react";
import { type Appearance, resolveTheme } from "../sdk/appearance.ts";
import { applyAppearance } from "./appearance.ts";
import {
  dragAppearanceAtom,
  keepAppearanceAtom,
  savedAppearanceAtom,
  themeCatalogueAtom,
} from "./shell/appearance.ts";
import { useRequest } from "./shell/use-request.ts";

/**
 * The window's appearance: the saved one, or what Settings → Appearance's
 * menus preview without saving, painted as it changes; the theme catalogue,
 * which installed quarks change while Matter runs; and the ways to change it.
 */
export function useAppearance() {
  const saved = useAtomValue(savedAppearanceAtom);
  const keepNow = useRequest(keepAppearanceAtom);
  const drag = useRequest(dragAppearanceAtom);
  /** What a menu of Settings → Appearance shows while it is open, painted but not saved. */
  const [preview, setPreview] = useState<Appearance | null>(null);
  const appearance = preview ?? saved;
  // A window whose theme went away falls back as for a deleted theme file.
  const { themes } = useAtomValue(themeCatalogueAtom);
  useEffect(() => {
    void applyAppearance(document.documentElement, themes, appearance);
  }, [themes, appearance]);
  const theme = resolveTheme({ themes }, appearance.theme).theme;
  // A change paints at once, so a slider's drag never waits a render.
  const paint = (next: Appearance) => void applyAppearance(document.documentElement, themes, next);
  // A slider's drag paints every step and saves once it rests; any other change saves at once.
  const change = (next: Appearance, live = false) => {
    paint(next);
    void (live ? drag(next) : keepNow(next));
  };
  return { appearance, theme, setPreview, change };
}
