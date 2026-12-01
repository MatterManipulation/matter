import { expect, test } from "vitest";
import type { PaletteEntry } from "../src/renderer/palette/entries.ts";
import {
  keptSelection,
  narrows,
  RESTING_ITEMS,
  rowsOf,
  scoreEntries,
  sectionsOf,
  type Use,
} from "../src/renderer/palette/rank.ts";
import { REMEMBERED_USES, readUses, used } from "../src/renderer/palette/uses.ts";
import { fold, highlighted, matchWord } from "../src/text-match.ts";

const NOW = 1_800_000_000_000;
const entry = (
  id: string,
  title: string,
  section: PaletteEntry["section"] = "items",
  kind = "Session",
): PaletteEntry => ({
  id,
  section,
  title,
  kind,
  actions: [{ id: "open", title: "Open", target: { kind: "conversation" } }],
});
/** The sections, as the palette ranks them: scored, then read as sections. */
const rankPalette = (
  entries: readonly PaletteEntry[],
  query: string,
  options: { filter?: string; uses: ReadonlyMap<string, Use>; now: number },
) => sectionsOf(scoreEntries(entries, query, options), query, options);
const titles = (sections: ReturnType<typeof rankPalette>) =>
  sections.map((section) => [section.label, section.rows.map((row) => row.entry.title)]);
const none = new Map<string, Use>();

const lit = (word: string, text: string) => matchWord(word, fold(text))?.positions;
const scoreOf = (word: string, text: string) => matchWord(word, fold(text))?.score ?? 0;

test("a word typed is a run of a text's letters, case and accents aside, lit where it ran", () => {
  expect(lit("term", "New terminal")).toEqual([4, 5, 6, 7]);
  expect(lit("CAFE", "Café au lait")).toEqual([0, 1, 2, 3]);
  expect(lit("ings", "Settings")).toEqual([4, 5, 6, 7]);
  expect(highlighted("New terminal", lit("term", "New terminal") ?? [])).toEqual([
    { text: "New ", matched: false },
    { text: "term", matched: true },
    { text: "inal", matched: false },
  ]);
});

test("or the first letters of words one after another", () => {
  expect(lit("tf", "Time format")).toEqual([0, 5]);
  expect(lit("ows", "Arrange windows: Main + stack")).toEqual([12, 13, 14]);
  expect(lit("wms", "Arrange windows: Main + stack")).toEqual([8, 17, 24]);
  expect(lit("tf", "Time and format")).toBeUndefined();
});

test("letters picked from across a text are no match", () => {
  expect(lit("term", "Time format")).toBeUndefined();
  expect(lit("nwsn", "New session")).toBeUndefined();
  expect(lit("latte", "layout tile")).toBeUndefined();
  // One letter left out or wrong is a typo, and finds nothing either.
  expect(lit("trm", "New terminal")).toBeUndefined();
  expect(lit("setings", "Settings")).toBeUndefined();
  expect(lit("tarm", "New terminal")).toBeUndefined();
});

test("a run that starts a word beats the first letters of words, which beat a run inside one", () => {
  expect(scoreOf("nt", "Ntfy")).toBeGreaterThan(scoreOf("nt", "New terminal"));
  expect(scoreOf("nt", "New terminal")).toBeGreaterThan(scoreOf("nt", "Paint"));
  expect(lit("set", "Reset settings")).toEqual([6, 7, 8]);
});

test("a word typed finds one list, best match first, whatever section each is from", () => {
  const entries = [
    entry("s", "Session settings", "settings", "Settings"),
    entry("q", "Sessions", "quarks", "Quark"),
    entry("a", "New session", "actions", "Action"),
    entry("i", "Fix the session bug"),
  ];
  expect(titles(rankPalette(entries, "session", { uses: none, now: NOW }))).toEqual([
    ["Matches", ["Session settings", "Sessions", "New session", "Fix the session bug"]],
  ]);
  // Nothing typed: the sections, in their order.
  expect(titles(rankPalette(entries, "", { uses: none, now: NOW }))).toEqual([
    ["Actions", ["New session"]],
    ["Items", ["Fix the session bug"]],
    ["Quarks", ["Sessions"]],
    ["Settings", ["Session settings"]],
  ]);
});

test("the better match leads, then the more used, then the order given", () => {
  const entries = [entry("1", "Paging"), entry("2", "Pages"), entry("3", "Repages")];
  const uses = new Map([["2", { count: 3, last: NOW }]]);
  expect(titles(rankPalette(entries, "pages", { uses: none, now: NOW }))).toEqual([
    ["Matches", ["Pages", "Repages"]],
  ]);
  // Equal matches: the one used goes first, the rest stay as given.
  expect(titles(rankPalette(entries, "pa", { uses, now: NOW }))).toEqual([
    ["Matches", ["Pages", "Paging", "Repages"]],
  ]);
});

test("a match in the title ranks over every match elsewhere, which lights the word where the row shows it", () => {
  const entries = [
    { ...entry("1", "matter"), owner: "Code", kind: "Repository" },
    { ...entry("2", "Fix flaky test"), detail: "code/agents" },
    entry("3", "Code review"),
  ];
  const [items] = rankPalette(entries, "code", { uses: none, now: NOW });
  expect(items?.rows.map((row) => [row.entry.title, row.match.lit])).toEqual([
    ["Code review", { title: [0, 1, 2, 3], detail: [], owner: [] }],
    ["matter", { title: [], detail: [], owner: [0, 1, 2, 3] }],
    ["Fix flaky test", { title: [], detail: [0, 1, 2, 3], owner: [] }],
  ]);
});

test("what an entry is and its words find it unlit, by the same rule as a title", () => {
  const arrange = {
    ...entry("layout", "Arrange windows: Main + stack", "actions", "Layout"),
    keywords: ["layout", "tile"],
  };
  const latte = entry("latte", "Catppuccin Latte", "items", "Theme");
  const entries = [arrange, latte];
  const found = (query: string) =>
    rowsOf(rankPalette(entries, query, { uses: none, now: NOW })).map((row) => [
      row.entry.id,
      row.match.lit.title,
    ]);
  // l-a-t of "layout" and t-e of "tile" are no match for "latte".
  expect(found("latte")).toEqual([["latte", [11, 12, 13, 14, 15]]]);
  expect(found("tile")).toEqual([["layout", []]]);
  expect(found("theme lat")).toEqual([["latte", [11, 12, 13]]]);
  expect(found("new")).toEqual([]);
});

test("with nothing typed, recent picks lead once and the items show only the most used", () => {
  const items = Array.from({ length: RESTING_ITEMS + 4 }, (_, at) => entry(`i${at}`, `Item ${at}`));
  const entries = [...items, entry("q", "Code", "quarks", "Quark")];
  const uses = new Map([
    ["q", { count: 1, last: NOW - 5 }],
    ["i9", { count: 9, last: NOW - 10 }],
  ]);
  const sections = rankPalette(entries, "", { uses, now: NOW });
  expect(sections.map((section) => section.label)).toEqual(["Recent", "Items"]);
  expect(sections[0]?.rows.map((row) => row.entry.title)).toEqual(["Code", "Item 9"]);
  expect(sections[1]?.rows).toHaveLength(RESTING_ITEMS);
  expect(sections[1]?.rows.map((row) => row.entry.title)).not.toContain("Item 9");
});

test("a kind chosen keeps only its entries, every one of them", () => {
  const items = Array.from({ length: RESTING_ITEMS + 2 }, (_, at) => entry(`i${at}`, `Item ${at}`));
  const entries = [...items, entry("r", "matter", "items", "Repository")];
  const sessions = rankPalette(entries, "", { filter: "Session", uses: none, now: NOW });
  expect(rowsOf(sessions)).toHaveLength(RESTING_ITEMS + 2);
  expect(rowsOf(sessions).map((row) => row.entry.kind)).not.toContain("Repository");
});

test("the selection stays on its row while rows change around it, else where it was", () => {
  const rows = (ids: string[]) =>
    rankPalette(
      ids.map((id) => entry(id, id)),
      "",
      { uses: none, now: NOW },
    ).flatMap((section) => section.rows);
  expect(keptSelection(rows(["a", "b", "c"]), undefined)).toBe("a");
  expect(keptSelection(rows(["x", "a", "b", "c"]), { id: "b", index: 1 })).toBe("b");
  expect(keptSelection(rows(["a", "c", "d"]), { id: "b", index: 1 })).toBe("c");
  expect(keptSelection(rows(["a"]), { id: "b", index: 2 })).toBe("a");
  expect(keptSelection([], { id: "b", index: 1 })).toBeUndefined();
});

test("the palette remembers a bounded number of picks, the oldest going first", () => {
  let uses = new Map<string, Use>();
  for (let at = 0; at <= REMEMBERED_USES; at += 1) uses = used(uses, `e${at}`, NOW + at);
  expect(uses.size).toBe(REMEMBERED_USES);
  expect(uses.has("e0")).toBe(false);
  expect(used(uses, "e5", NOW + 999).get("e5")).toEqual({ count: 2, last: NOW + 999 });
  expect(readUses({ getItem: () => "not json" }).size).toBe(0);
  expect(readUses({ getItem: () => JSON.stringify([["a", { count: 0, last: 1 }]]) }).size).toBe(0);
});

test("typing on narrows from what the query before matched, and finds what the whole index does", () => {
  const entries = [
    entry("1", "Fix the flaky test"),
    entry("2", "Fix docs"),
    { ...entry("3", "matter"), owner: "Fix bench" },
    entry("4", "Flaky"),
  ];
  const options = { uses: none, now: NOW };
  let scored = scoreEntries(entries, "f", options);
  for (const query of ["fi", "fix", "fix ", "fix fl", "fix fla"]) {
    expect(narrows("f", query)).toBe(true);
    scored = scoreEntries(entries, query, options, scored);
    expect(scored.map((each) => [each.entry.id, each.order])).toEqual(
      scoreEntries(entries, query, options).map((each) => [each.entry.id, each.order]),
    );
  }
  expect(narrows("fix", "fi")).toBe(false);
  expect(narrows("", "f")).toBe(false);
});

test("remembered picks retain code point limits, strict records and finite safe counts", () => {
  const read = (value: unknown) => readUses({ getItem: () => JSON.stringify(value) });
  const id = "😀".repeat(512);
  expect([...read([[id, { count: 1, last: 1.25 }]])]).toEqual([[id, { count: 1, last: 1.25 }]]);
  for (const entry of [
    [`${id}a`, { count: 1, last: 0 }],
    ["a", { count: 1, last: 0, extra: true }],
    ["a", { count: 1.5, last: 0 }],
    ["a", { count: Number.MAX_SAFE_INTEGER + 1, last: 0 }],
    ["a", { count: 1, last: -1 }],
  ])
    expect(read([entry]).size).toBe(0);
});
