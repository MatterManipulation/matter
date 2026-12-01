import { expect, test } from "vitest";
import { WINDOW_BAND, windowBands } from "../src/renderer/window-bands.ts";

const bands = (ids: string[], active: string | null, away: string[] = []) =>
  windowBands(
    ids.map((id) => ({ id, onScreen: !away.includes(id) })),
    active,
  ).map(({ id, band }) => [id, band]);

test("windows stack in the order they are drawn, the one the person is in on top, each in a band of its own", () => {
  expect(bands(["a", "b", "c"], "b")).toEqual([
    ["a", 100],
    ["b", 106],
    ["c", 103],
  ]);
  expect(bands(["a", "b"], null)).toEqual([
    ["a", 100],
    ["b", 103],
  ]);
  // A window's page and what it draws over it stay under the next window.
  expect(100 + WINDOW_BAND.page).toBeLessThan(100 + WINDOW_BAND.over);
  expect(100 + WINDOW_BAND.over).toBeLessThan(103);
});

test("a window not on screen takes no band from those that are", () => {
  expect(bands(["a", "b", "c", "d"], "d", ["a", "c"])).toEqual([
    ["a", 100],
    ["b", 100],
    ["c", 100],
    ["d", 103],
  ]);
});
