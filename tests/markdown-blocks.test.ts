import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { expect, test } from "vitest";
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
