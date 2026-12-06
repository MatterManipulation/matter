import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { expect, test } from "vitest";
import {
  ARRIVING_MS,
  ArrivalLog,
  markArrivals,
  spansIn,
} from "../src/ui/conversation/markdown/arrivals.ts";
import {
  codeBlockAlone,
  remarkCodeBlockAlone,
  splitBlocks as split,
} from "../src/ui/conversation/markdown/blocks.ts";
import { REMARK } from "../src/ui/conversation/markdown/words.ts";

/** An answer's blocks: those finished, and the last, which may still grow. */
function splitBlocks(text: string) {
  const blocks = split(text);
  for (const block of blocks)
    expect(text.slice(block.at, block.at + block.text.length)).toBe(block.text);
  const texts = blocks.map((block) => block.text);
  return { finished: texts.slice(0, -1), growing: texts.at(-1) };
}

const fence = "```";

const SETUP = [
  "Here's how to set it up:",
  "",
  "1. Install the package:",
  "",
  `   ${fence}bash`,
  "   npm install shiki",
  `   ${fence}`,
  "",
  "2. Import it:",
  "",
  `   ${fence}ts`,
  '   import { codeToHtml } from "shiki";',
  "",
  '   const html = await codeToHtml(code, { lang: "ts" });',
  `   ${fence}`,
  "",
  "That's it. The table compares the options.",
  "",
  "| Option | Speed |",
  "|---|---|",
  "| Shiki | fast |",
  "",
  "> [!TIP]",
  "> Cache the highlighter.",
  "",
  `${fence}mermaid`,
  "graph TD",
  "",
  "  A --> B",
  fence,
  "Done.",
].join("\n");

const MATH = [
  "The area is $\\pi r^2$, so:",
  "",
  "$$",
  "A = \\pi r^2",
  "",
  "= 3.14",
  "$$",
  "",
  "- first",
  "",
  "- second, after a blank line",
  "",
  "    still the second item",
  "",
  "Next.",
  "",
].join("\n");

const LINKED = ["See [the docs][docs].", "", "More.", "", "[docs]: https://example.com"].join("\n");

const draw = (text: string) =>
  renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm, remarkMath] }, text));

/** What remark-parse makes of `text`, before any plugin's transform. */
function parsed(text: string) {
  let tree: unknown;
  const capture = () => (root: unknown) => {
    tree = structuredClone(root);
  };
  renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: [capture, remarkGfm, remarkMath] }, text),
  );
  return tree;
}

test("an answer splits where its blocks end, its last block still growing", () => {
  expect(splitBlocks(SETUP)).toEqual({
    finished: [
      "Here's how to set it up:",
      SETUP.slice(SETUP.indexOf("1."), SETUP.indexOf("\n\nThat's it")),
      "That's it. The table compares the options.",
      "| Option | Speed |\n|---|---|\n| Shiki | fast |",
      "> [!TIP]\n> Cache the highlighter.",
    ],
    growing: SETUP.slice(SETUP.indexOf(`${fence}mermaid`)),
  });
  expect(splitBlocks(MATH).finished).toEqual([
    "The area is $\\pi r^2$, so:",
    "$$\nA = \\pi r^2\n\n= 3.14\n$$",
    "- first\n\n- second, after a blank line\n\n    still the second item",
  ]);
});

test("a fence still open holds everything after it, blank lines included", () => {
  const streaming = `Intro\n\n${fence}python\ndef f():\n\n    return 1\n\nprint(f())`;
  expect(splitBlocks(streaming)).toEqual({
    finished: ["Intro"],
    growing: `${fence}python\ndef f():\n\n    return 1\n\nprint(f())`,
  });
  // A dollar run with more after it on its line is inline math, no fence.
  expect(splitBlocks("$$x$$\n\nNext\n").finished).toEqual(["$$x$$"]);
  // A line still being written can't end a block: "2" may become "2.", an item of the list.
  expect(splitBlocks("1. One\n\n2").finished).toEqual([]);
});

test("an answer with a link reference definition is one block, from when the definition arrives", () => {
  expect(splitBlocks(LINKED)).toEqual({ finished: [], growing: LINKED });
  // Before it, the reference is words, and the answer splits as any other.
  expect(splitBlocks(LINKED.slice(0, LINKED.indexOf("[docs]:"))).finished).toEqual([
    "See [the docs][docs].",
  ]);
  expect(splitBlocks("A note.[^1]\n\nMore.\n\n[^1]: The source.").finished).toEqual([]);
});

test("a finished block never changes as the answer streams on", () => {
  for (const answer of [SETUP, MATH]) {
    const { finished } = splitBlocks(answer);
    for (let length = 0; length <= answer.length; length++) {
      const part = splitBlocks(answer.slice(0, length)).finished;
      expect(part).toEqual(finished.slice(0, part.length));
    }
  }
});

test("its blocks drawn apart draw what the whole answer does", () => {
  for (const answer of [SETUP, MATH, LINKED, `${SETUP}\r\n\r\nAfter.`]) {
    const { finished, growing } = splitBlocks(answer);
    const parts = [...finished, growing ?? ""].map(draw).join("\n");
    expect(parts.replace(/\n+/g, "\n")).toBe(draw(answer).replace(/\n+/g, "\n"));
  }
});

test("a code block alone reads as remark-parse reads it, written or closed", () => {
  const blocks = [
    SETUP.slice(SETUP.indexOf(`${fence}mermaid`), SETUP.lastIndexOf("Done.")),
    `${fence}ts  title="a b" \nconst a = 1;\n\n\tindented\n   \`\`\n\n  ${fence}  \n\n \n`,
    "~~~ py `x`\nprint(1)\n~~\n~~~~\n",
    "~~~\tpy\tcaption\nprint(1)\n",
    `\`\`\`\`\n${fence}\nstill code\n\`\`\`\``,
    // A no-break space is no separator: it stays in the language.
    "~~~ts\u00a0title\nconst a = 1;\n~~~",
  ];
  for (const block of blocks)
    for (let length = 1; length <= block.length; length++) {
      const text = block.slice(0, length);
      const read = codeBlockAlone(text);
      // From its first line's end, it is read without the parser.
      if (text.includes("\n")) expect(read).toBeDefined();
      if (read) expect(read).toEqual(parsed(text));
    }
});

test("a code block that isn't alone, or that the parser must decode, is left to the parser", () => {
  for (const text of [
    `${fence}ts\nconst a = 1;\n${fence}\n\nThen words.`,
    `${fence}ts\nconst a = 1;\n${fence}\nmore`,
    ` ${fence}ts\nindented, maybe in a list`,
    "> ~~~py\n> print(1)",
    `Words first\n${fence}ts\nconst a = 1;`,
    "$$\nA = \\pi r^2",
    `${fence}ts\r\nconst a = 1;`,
    `${fence}c\\+\\+\nint a;`,
    `${fence}ts&amp;\nconst a = 1;`,
    `${fence}a\`b\nan inline code span, no fence`,
    // CommonMark makes a NUL U+FFFD.
    "~~~\na\u0000b",
  ])
    expect(codeBlockAlone(text)).toBeUndefined();
});

test("remark's parser runs for every block but a code block alone", () => {
  const read: string[] = [];
  const processor = {
    parser: (document: string) => {
      read.push(document);
      return { type: "root", children: [] };
    },
  };
  remarkCodeBlockAlone.call(processor);
  processor.parser(`${fence}ts\nconst a = 1;`);
  processor.parser(`${fence}ts\nconst a = 1;\n${fence}`);
  processor.parser("Words, then a list:\n\n- one");
  processor.parser(`${fence}ts\nconst a = 1;\n${fence}\n\n$x$`);
  expect(read).toEqual([
    "Words, then a list:\n\n- one",
    `${fence}ts\nconst a = 1;\n${fence}\n\n$x$`,
  ]);
});

test("a document the parser reads still reaches its extensions", () => {
  const drawn = renderToStaticMarkup(
    createElement(
      Markdown,
      { remarkPlugins: REMARK },
      `${fence}ts\nconst a = 1;\n${fence}\n\n$x$ and ~~gone~~`,
    ),
  );
  expect(drawn).toContain("math-inline");
  expect(drawn).toContain("<del>gone</del>");
});

test("outside a list, a line at the margin after a blank one starts a block as it is written", () => {
  expect(splitBlocks(`${fence}ts\nconst a = 1;\n${fence}\n\nHo`)).toEqual({
    finished: [`${fence}ts\nconst a = 1;\n${fence}`],
    growing: "Ho",
  });
});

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
