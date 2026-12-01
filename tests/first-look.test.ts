// @vitest-environment jsdom
// The page's first paint, before its styles: the background this device last
// showed, kept by the one painter of the look and read by the head's script.
import { readFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import { applyAppearance } from "../src/renderer/appearance.ts";
import { DEFAULT_APPEARANCE, themeVariables } from "../src/sdk/appearance.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";

const KEY = "matter:first-look";
/** The head's script, as the page runs it before its first paint. */
const firstPaint = (): void => {
  const script = /<script id="matter-first-look"[^>]*>([^<]*)<\/script>/.exec(
    readFileSync("src/renderer/index.html", "utf8"),
  )?.[1];
  if (!script) throw new Error("index.html has no first-look script");
  new Function(script)();
};

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("style");
});

test("the look the page paints is kept as its first paint's background, in the theme's mode", async () => {
  const { themes } = appearanceSnapshot();
  const [dark, light] = themes;
  if (!light) throw new Error("The fixture has a light theme");
  document.documentElement.style.backgroundColor = "#16161e";
  await applyAppearance(document.documentElement, themes, {
    ...DEFAULT_APPEARANCE,
    theme: light.id,
  });
  expect(JSON.parse(localStorage.getItem(KEY) ?? "null")).toEqual({
    background: themeVariables(light.palette)["--matter-backdrop"],
    scheme: "light",
  });
  // The first frame's background gives way to the styles'.
  expect(document.documentElement.style.backgroundColor).toBe("");
  await applyAppearance(document.documentElement, themes, {
    ...DEFAULT_APPEARANCE,
    theme: dark.id,
  });
  expect(JSON.parse(localStorage.getItem(KEY) ?? "null")).toMatchObject({ scheme: "dark" });
});

test("before the page's first paint, its background is the one this device last showed; anything else kept there paints nothing", () => {
  localStorage.setItem(KEY, JSON.stringify({ background: "#16161e", scheme: "dark" }));
  firstPaint();
  expect(document.documentElement.style.backgroundColor).toBe("rgb(22, 22, 30)");
  expect(document.documentElement.style.colorScheme).toBe("dark");
  document.documentElement.removeAttribute("style");
  localStorage.setItem(KEY, JSON.stringify({ background: "url(https://x)", scheme: "evil" }));
  firstPaint();
  expect(document.documentElement.getAttribute("style")).toBeNull();
  // What the painter never writes: a colour CSS doesn't take, or another
  // form, even with a good scheme, which would turn the dark fallback off.
  for (const background of ["#12345", "#123", "rgb(1, 2, 3)", "#0e0e14 "]) {
    localStorage.setItem(KEY, JSON.stringify({ background, scheme: "dark" }));
    firstPaint();
    expect(document.documentElement.getAttribute("style"), background).toBeNull();
  }
  localStorage.setItem(KEY, "not json");
  firstPaint();
  expect(document.documentElement.getAttribute("style")).toBeNull();
});
