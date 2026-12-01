import { useAtomValue } from "@effect/atom-react/Hooks";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useCallback, useMemo, useState } from "react";
import {
  type BackgroundChoice,
  type BackgroundFailures,
  backgroundCatalogue,
  copyKey,
} from "./backgrounds.tsx";
import { useThemeInks } from "./Nucleus.tsx";
import type { Runtime } from "./quark-runtime.tsx";
import { backgroundQuarksAtom } from "./shell/appearance.ts";
import { runtimeAtom } from "./shell/runtimes.ts";
import { useAppearance } from "./use-appearance.ts";

/**
 * How the page looks: the person's appearance (and the preview a Settings
 * menu paints), the theme's inks for the mark and the intro, and the
 * backgrounds quarks offer with the one drawn behind the windows.
 */
export function useLook(
  registry: AtomRegistry.AtomRegistry,
  runtimes: Readonly<Record<string, Runtime | undefined>>,
) {
  const { appearance, theme, setPreview, change: changeAppearance } = useAppearance();
  const inks = useThemeInks(theme.palette);
  // The intro plays in the dark whatever the theme, so it takes its inks as a dark theme would.
  const night = useMemo(() => ({ ...theme.palette, mode: "dark" as const }), [theme.palette]);
  const nightInks = useThemeInks(night);
  // What a background's component last threw, while the UI that drew it stays loaded.
  const [backgroundFailures, setBackgroundFailures] = useState<BackgroundFailures>(new Map());
  const backgroundError = useCallback(
    (choice: BackgroundChoice, error: Error) => {
      const ui = registry.get(runtimeAtom(choice.quark.installation))?.ui;
      if (ui)
        setBackgroundFailures((failures) =>
          new Map(failures).set(copyKey(choice), { error: error.message, ui }),
        );
    },
    [registry],
  );
  const offering = useAtomValue(backgroundQuarksAtom);
  const backgrounds = useMemo(
    () =>
      backgroundCatalogue(
        offering.quarks,
        runtimes,
        backgroundFailures,
        backgroundError,
        offering.awaited,
      ),
    [offering, runtimes, backgroundFailures, backgroundError],
  );
  const background = backgrounds.of(appearance.backdrop);
  return {
    appearance,
    theme,
    setPreview,
    changeAppearance,
    inks,
    nightInks,
    backgrounds,
    background,
  };
}
