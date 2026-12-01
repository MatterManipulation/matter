import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type AppearanceSnapshot,
  DEFAULT_APPEARANCE,
  parsePalette,
  type ThemeRecord,
  type Themes,
} from "../src/sdk/appearance.ts";

/** Two real built-in themes, one dark and one light. */
/** A theme's palette file: Matter's own, or a fixture's, which tests use as the themes quarks bring. */
export const themeFile = (id: string) =>
  resolve(id === "tokyo-night" ? "src/themes" : "tests/fixtures/themes", id, "colors.toml");

export function appearanceSnapshot(
  overrides: Partial<AppearanceSnapshot> = {},
): AppearanceSnapshot {
  const builtIn = (id: string, name: string): ThemeRecord => ({
    id,
    name,
    source: "built-in",
    palette: parsePalette(readFileSync(themeFile(id), "utf8")),
  });
  const themes: Themes = [
    builtIn("tokyo-night", "Tokyo Night"),
    builtIn("catppuccin-latte", "Catppuccin Latte"),
  ];
  return { appearance: DEFAULT_APPEARANCE, themes, notices: [], ...overrides };
}
