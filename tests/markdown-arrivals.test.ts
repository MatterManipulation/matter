import { expect, test } from "vitest";
import {
  ARRIVING_MS,
  ArrivalLog,
  markArrivals,
  spansIn,
} from "../src/ui/conversation/markdown/arrivals.ts";

type Node = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};
/** Text as Markdown drew it, at its place in the Markdown when it has one. */
const text = (value: string, start?: number, end?: number): Node => ({
  type: "text",
  value,
  ...(start !== undefined && end !== undefined
    ? { position: { start: { offset: start }, end: { offset: end } } }
    : {}),
});
const element = (tagName: string, ...children: Node[]): Node => ({
  type: "element",
  tagName,
  properties: {},
  children,
});
/** The block's words as drawn, each run with when it arrived, or `shown` when it was there before. */
const runs = (node: Node): [string, number | "shown"][] =>
  (node.children ?? []).flatMap((child): [string, number | "shown"][] => {
    if (child.type === "text") return [[child.value ?? "", "shown"]];
    const at = child.properties?.dataArrived;
    if (typeof at === "number")
      return [[(child.children ?? []).map((each) => each.value).join(""), at]];
    return runs(child);
  });

test("what streams in arrives once; what was drawn before never does, and a fade done is forgotten", () => {
  // Drawn first while it streams, what is there arrives then.
  const streamed = new ArrivalLog("Hel", true);
  expect(streamed.seen("Hel", true, 0)).toEqual([{ from: 0, at: 0 }]);
  expect(streamed.seen("Hello", true, 100)).toEqual([
    { from: 0, at: 0 },
    { from: 3, at: 100 },
  ]);
  // The same text drawn again adds nothing.
  expect(streamed.seen("Hello", true, 150)).toHaveLength(2);
  expect(streamed.seen("Hello world", true, ARRIVING_MS)).toEqual([
    { from: 3, at: 100 },
    { from: 5, at: ARRIVING_MS },
  ]);
  // An answer drawn whole, then streaming more, fades only what is new.
  const shown = new ArrivalLog("Shown", false);
  expect(shown.seen("Shown", false, 0)).toEqual([]);
  expect(shown.seen("Shown more", true, 10)).toEqual([{ from: 5, at: 10 }]);
});

test("a block gets the arrivals that reach into it, whichever way the answer splits", () => {
  // "First\n\nSecond" arrived long ago; a newline splits it, and nothing in "Second" arrives again.
  expect(spansIn([{ from: 13, at: 9 }], { at: 7, text: "Second" })).toEqual([]);
  expect(
    spansIn(
      [
        { from: 3, at: 1 },
        { from: 10, at: 2 },
      ],
      { at: 7, text: "Second" },
    ),
  ).toEqual([
    { from: 0, to: 3, at: 1 },
    { from: 3, to: Number.POSITIVE_INFINITY, at: 2 },
  ]);
});

test("the words that came are marked by where the Markdown wrote them, however the block is shaped", () => {
  // `Hello **wor` became `Hello **world**`: it draws as long as before, and `ld` came.
  const bold = element(
    "root",
    element("p", text("Hello ", 0, 6), element("strong", text("world", 8, 13))),
  );
  markArrivals(bold, "Hello **world**", [{ from: 11, to: Number.POSITIVE_INFINITY, at: 5 }]);
  expect(runs(bold)).toEqual([
    ["Hello ", "shown"],
    ["wor", "shown"],
    ["ld", 5],
  ]);
  // A line a soft break split off has no place of its own: it is found after what came before it.
  const lines = element(
    "root",
    element("p", text("one", 0, 3), element("br"), text("\n"), text("two")),
  );
  markArrivals(lines, "one\ntwo", [{ from: 4, to: Number.POSITIVE_INFINITY, at: 7 }]);
  expect(runs(lines)).toEqual([
    ["one", "shown"],
    ["\n", "shown"],
    ["two", 7],
  ]);
  // An escape makes the words shorter than their Markdown: counted from their end.
  const escaped = element("root", element("p", text("a * b", 0, 6)));
  markArrivals(escaped, "a \\* b", [{ from: 4, to: Number.POSITIVE_INFINITY, at: 3 }]);
  expect(runs(escaped)).toEqual([
    ["a *", "shown"],
    [" b", 3],
  ]);
  // A code block draws its own text: it is left as it is.
  const code = {
    ...element("pre", element("code", text("x = 1"))),
    position: { start: { offset: 0 }, end: { offset: 13 } },
  };
  const fenced = element("root", code);
  markArrivals(fenced, "```\nx = 1\n```", [{ from: 0, to: Number.POSITIVE_INFINITY, at: 1 }]);
  expect(runs(fenced)).toEqual([["x = 1", "shown"]]);
});
