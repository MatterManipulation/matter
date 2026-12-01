// Dictation is a computer's own window's: where the page isn't that, Settings'
// search and the search box find neither its page nor its settings, as its
// rail lists neither (`pageShown`, one rule for all three).
import { expect, test } from "vitest";
import { matterEntries } from "../src/renderer/palette/entries.ts";
import { pageShown, searchSettings } from "../src/renderer/settings/catalog.ts";
import { SHOWN_NOW } from "../src/renderer/shell/settings.ts";

const dictation = (hits: readonly { kind: string; page?: string; setting?: { page: string } }[]) =>
  hits.filter((hit) => hit.page === "dictation" || hit.setting?.page === "dictation");

test("the rule: Dictation is shown only on the computer, every other page everywhere", () => {
  expect(pageShown("dictation", true)).toBe(true);
  expect(pageShown("dictation", false)).toBe(false);
  expect(pageShown("appearance", false)).toBe(true);
});

test("Settings' search finds Dictation's page and settings only on the computer", () => {
  expect(dictation(searchSettings("dictation", true)).length).toBeGreaterThan(0);
  expect(dictation(searchSettings("dictation", false))).toEqual([]);
  expect(dictation(searchSettings("voice", false))).toEqual([]);
  expect(searchSettings("appearance", false).length).toBeGreaterThan(0);
});

test("the search box offers Dictation's page and settings only on the computer", () => {
  const ofDictation = (onTheComputer: boolean) =>
    matterEntries([], false, onTheComputer, SHOWN_NOW).filter(
      (entry) => entry.id === "settings:dictation" || entry.detail === "Dictation",
    );
  expect(ofDictation(true).length).toBeGreaterThan(0);
  expect(ofDictation(false)).toEqual([]);
});
