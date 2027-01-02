import { expect, test } from "vitest";
import { homeTiles, usedQuarks } from "../src/renderer/home-tiles.ts";
import { opened, raised, started } from "../src/renderer/window-area.ts";
import { quarkWindow } from "./window-fixture.ts";

const quarks = (count: number) => Array.from({ length: count }, (_, at) => `q${at + 1}`);
const tiles = (count: number, used: readonly string[] = []) =>
  homeTiles(quarks(count), (id) => id, used);

test("up to ten quarks all have a tile; an eleventh leaves the rest to All", () => {
  expect(tiles(5, ["q4"])).toEqual({ shown: quarks(5), more: false });
  expect(tiles(10)).toEqual({ shown: quarks(10), more: false });
  expect(tiles(11)).toEqual({ shown: quarks(10), more: true });
});

test("of eighteen, those used last have a tile, each where it stands among them all", () => {
  expect(tiles(18)).toEqual({ shown: quarks(10), more: true });
  // One use takes one place; the first ones fill the rest.
  expect(tiles(18, ["q14"]).shown).toEqual([...quarks(9), "q14"]);
  expect(tiles(18, ["q18", "q2", "q16"]).shown).toEqual([...quarks(8), "q16", "q18"]);
});

test("a quark used once and gone since takes no tile", () => {
  expect(tiles(18, ["gone", "q15"]).shown).toEqual([...quarks(9), "q15"]);
});

test("open windows lead by when each was raised, then what was picked, by when", () => {
  const two = opened(started([quarkWindow("draw")]), quarkWindow("code"));
  const area = raised(opened(two, "settings"), "quark:draw");
  const uses = new Map([
    ["quark:here\npdf", { count: 1, last: 10 }],
    ["quark:mac\njira", { count: 9, last: 30 }],
    ["quark:here\ncode", { count: 2, last: 50 }],
    ["settings:about", { count: 5, last: 90 }],
  ]);
  expect(usedQuarks(area, uses)).toEqual(["draw", "code", "jira", "pdf"]);
});
