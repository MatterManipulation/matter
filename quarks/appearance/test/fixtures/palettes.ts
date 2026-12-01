import type { ThemePalette } from "@matter/sdk/window";

/** Two of Matter's themes, a dark and a light one, as the backgrounds receive them. */
export const tokyoNight: ThemePalette = {
  mode: "dark",
  accent: "#7aa2f7",
  background: "#1a1b26",
  dark_background: "#13141c",
  darker_background: "#0e0e14",
  lighter_background: "#24283b",
  foreground: "#a9b1d6",
  bright_foreground: "#c0caf5",
  red: "#f7768e",
  yellow: "#e0af68",
  green: "#9ece6a",
  blue: "#7aa2f7",
  cyan: "#449dab",
  magenta: "#ad8ee6",
};

export const catppuccinLatte: ThemePalette = {
  mode: "light",
  accent: "#1e66f5",
  background: "#eff1f5",
  dark_background: "#e3e4e8",
  darker_background: "#d7d8dc",
  lighter_background: "#dce0e8",
  foreground: "#4c4f69",
  bright_foreground: "#4c4f69",
  red: "#d20f39",
  yellow: "#df8e1d",
  green: "#40a02b",
  blue: "#1e66f5",
  cyan: "#179299",
  magenta: "#ea76cb",
};
