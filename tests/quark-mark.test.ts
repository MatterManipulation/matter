import { expect, test } from "vitest";
import { quarkHue } from "../src/renderer/quark-mark.tsx";

test("a quark keeps its colour, and Matter's own spread over the theme's hues", () => {
  expect(quarkHue("Code")).toBe(quarkHue("Code"));
  const own = ["Browser", "Terminal", "Code", "Projects", "Slides", "Draw", "Screens", "PDF"];
  const hues = own.map(quarkHue);
  expect(hues.every((hue) => /^var\(--matter-hue-[1-6]\)$/.test(hue))).toBe(true);
  // Home's first row, never two alike side by side.
  expect(new Set(hues.slice(0, 4)).size).toBe(4);
});
