import { expect, test } from "vitest";
import { scrollToShow } from "../src/renderer/tab-strip.ts";

// A strip 200 wide, scrolled to 100, shows 100 to 300.
test("the tab in front scrolls into view by as little as it takes", () => {
  expect(scrollToShow(100, 200, 20, 90)).toBe(20);
  expect(scrollToShow(100, 200, 280, 360)).toBe(160);
});

test("a tab already in view leaves the strip where it is", () => {
  expect(scrollToShow(100, 200, 120, 290)).toBe(100);
});

test("a tab wider than the strip shows its start", () => {
  expect(scrollToShow(100, 200, 150, 420)).toBe(150);
});
