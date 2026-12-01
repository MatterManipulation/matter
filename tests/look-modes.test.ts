import { expect, test } from "vitest";
import { withMode, withTheme } from "../src/renderer/look-choices.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import {
  DEFAULT_APPEARANCE,
  resolveTheme,
  type ThemeRecord,
  type Themes,
} from "../src/sdk/appearance.ts";
import { DUSK, pageStorage, scriptedPhone } from "./phone-fixture.ts";

const dark = (id: string): ThemeRecord => ({
  ...DUSK,
  id,
  name: id,
  palette: { ...DUSK.palette, mode: "dark" },
});
const light = (id: string): ThemeRecord => ({
  ...DUSK,
  id,
  name: id,
  palette: { ...DUSK.palette, mode: "light" },
});
const THEMES: Themes = [
  dark("tokyo-night"),
  dark("appearance/everforest"),
  light("appearance/latte"),
  light("appearance/white"),
];

test("turning to the other mode and back finds the theme each was left on, on any device", () => {
  const everforest = withTheme(
    { ...DEFAULT_APPEARANCE, theme: "tokyo-night" },
    THEMES,
    "appearance/everforest",
  );
  const lit = withMode(everforest, THEMES, "light");
  // Never been light: its first.
  expect(lit.theme).toBe("appearance/latte");
  const white = withTheme(lit, THEMES, "appearance/white");
  const back = withMode(white, THEMES, "dark");
  expect(back.theme).toBe("appearance/everforest");
  expect(withMode(back, THEMES, "light").theme).toBe("appearance/white");
  // A theme no longer there: that mode's first.
  expect(withMode({ ...back, otherTheme: "gone/theme" }, THEMES, "light").theme).toBe(
    "appearance/latte",
  );
});

test("a phone keeps the other mode's last theme with its palette, so turning back paints it with every computer away", async () => {
  const storage = pageStorage();
  const look = phoneDevice(scriptedPhone().bridge, storage).appearance;
  if (look.keeps !== "palette") throw new Error("A phone keeps palettes");
  const everforest = THEMES[1] as ThemeRecord;
  const latte = THEMES[2] as ThemeRecord;
  await look.save(
    { ...DEFAULT_APPEARANCE, theme: latte.id, otherTheme: everforest.id },
    latte,
    everforest,
  );
  const reopened = phoneDevice(scriptedPhone().bridge, storage).appearance;
  const back = withMode(reopened.snapshot.appearance, reopened.snapshot.themes, "dark");
  expect(resolveTheme(reopened.snapshot, back.theme)).toEqual({
    theme: everforest,
    missing: false,
  });
});
