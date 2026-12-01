import type { AppearanceSnapshot } from "../../../src/sdk/appearance.ts";

declare global {
  interface Window {
    dayAppearance: AppearanceSnapshot;
  }
}

export const appearanceSnapshot = () => window.dayAppearance;
