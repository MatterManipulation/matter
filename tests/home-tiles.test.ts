import { expect, test } from "vitest";
import { homeTiles, usedQuarks } from "../src/renderer/home-tiles.ts";
import { opened, raised, started } from "../src/renderer/window-area.ts";
import { quarkWindow } from "./window-fixture.ts";

const quarks = (count: number) => Array.from({ length: count }, (_, at) => `q${at + 1}`);
const tiles = (count: number, used: readonly string[] = []) =>
  homeTiles(quarks(count), (id) => id, used);

test("five quarks all have a tile beside Settings, with no All", () => {
  expect(tiles(5, ["q4"])).toEqual({ shown: quarks(5), more: false });
});

test("seven quarks and Settings fill the two rows; an eighth quark brings All", () => {
  expect(tiles(7)).toEqual({ shown: quarks(7), more: false });
  // Eight tiles: six quarks, Settings and All.
  expect(tiles(8)).toEqual({ shown: quarks(6), more: true });
});

test("of eighteen, those used last have a tile, each where it stands among them all", () => {
  expect(tiles(18)).toEqual({ shown: quarks(6), more: true });
  // One use takes one place; the first ones fill the rest.
  expect(tiles(18, ["q12"]).shown).toEqual(["q1", "q2", "q3", "q4", "q5", "q12"]);
  expect(tiles(18, ["q18", "q2", "q9", "q4", "q16", "q7", "q1"]).shown).toEqual([
    "q2",
    "q4",
    "q7",
    "q9",
    "q16",
    "q18",
  ]);
});

test("a quark used once and gone since takes no tile", () => {
  expect(tiles(18, ["gone", "q10"]).shown).toEqual(["q1", "q2", "q3", "q4", "q5", "q10"]);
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
