import type { ComponentType } from "react";
import type { BackgroundProps } from "../../../src/sdk/backgrounds.ts";
import type { QuarkUiModule } from "../../../src/sdk/contracts.ts";

// Appearance, the quark the app comes with, as `pnpm build` makes it in
// dist/preinstalled from quarks/: the site's sky is the one the app draws.
const appearanceUi = import.meta.glob<QuarkUiModule>(
  "../../../dist/preinstalled/appearance/matter/ui.js",
  { eager: true },
);
import.meta.glob("../../../dist/preinstalled/appearance/matter/ui.css", { eager: true });

const [ui] = Object.values(appearanceUi);
const sky = ui?.default.backgrounds?.sky;
if (!sky)
  throw new Error(
    "The Appearance quark's Sky is missing from the site's build: run pnpm build first",
  );

/** The Sky, as the Appearance quark draws it. */
export const Sky: ComponentType<BackgroundProps> = sky;
