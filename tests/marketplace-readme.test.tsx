// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { loadTokenizer } from "../src/ui/conversation/markdown/highlight.ts";
import { ConversationMarkdown } from "../src/ui/conversation/Transcript.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function renderMarkdown(text: string, readme?: string) {
  await act(async () =>
    root.render(<ConversationMarkdown text={text} onOpenLink={() => {}} readme={readme} />),
  );
  return container.querySelector(".conversation-md") as HTMLDivElement;
}

// Real excerpt from quark-slides' README: its centred HTML header, one passage
// and one repository screenshot.
const SLIDES_README = [
  '<p align="center">',
  "  <picture>",
  '    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/icon-dark.svg">',
  '    <img src=".github/readme/icon-light.svg" width="72" height="72" alt="">',
  "  </picture>",
  "</p>",
  "",
  '<h1 align="center">Slides</h1>',
  "",
  '<p align="center">',
  "  Decks you and your agents make, in PowerPoint’s format.<br>",
  '  A quark for <a href="https://mattermanipulation.com">Matter</a>: get it in Matter’s <b>Marketplace</b>.',
  "</p>",
  "",
  '<p align="center">',
  '  <img src=".github/readme/decks.png" alt="Slides with ten decks, each shown by its first slide: tardigrades, slime mould, time crystals, zombie ants and more">',
  "</p>",
  "",
  "Point at a slide and say what should change, and an agent makes the next version. Present the deck, or export a `.pptx` that opens in PowerPoint.",
  "",
  "## Point at what should change",
  "",
  "Open **Comments** from the deck's row. Select a thing on the slide and press **+**, or choose **Comment on a part of the slide** and drag over it. Then say what should change.",
  "",
  "![A tardigrade deck open with two comments beside it: a box drawn round the tardigrade, and “Make the tardigrade the hero: larger, and nearer the middle”](screenshots/2-comments.png)",
  "",
  "## See what changed",
  "",
  "**Versions** lists every version with the slides it changed.",
].join("\n");

test("drops Slides' HTML header and relative screenshot, leaving only prose blocks", async () => {
  const md = await renderMarkdown(SLIDES_README, "Slides");
  const blocks = [...md.children].map((el) => el.tagName);
  expect(blocks).toEqual(["P", "H2", "P", "H2", "P"]);
  expect(md.firstElementChild?.textContent).toBe(
    "Point at a slide and say what should change, and an agent makes the next version. Present the deck, or export a .pptx that opens in PowerPoint.",
  );
  expect(md.textContent).not.toContain("<p");
  expect(md.textContent).not.toContain("screenshots/2-comments.png");
  expect(md.textContent).not.toContain("Make the tardigrade the hero");
  expect(md.querySelectorAll("img")).toHaveLength(0);
});

test("drops inline <b> and <kbd> tags while keeping text, and turns inline <br> into a break", async () => {
  const readme = [
    "Press <kbd>Ctrl</kbd>+<kbd>K</kbd> to open <b>Search</b>.<br>Then type a name.",
    "",
    "First line.<br>",
    "Second line with `<kbd>code</kbd>`.",
  ].join("\n");
  const md = await renderMarkdown(readme, "Search");
  const [first, second] = [...md.querySelectorAll("p")];
  expect(first?.textContent).toBe("Press Ctrl+K to open Search.\nThen type a name.");
  expect(first?.querySelectorAll("br")).toHaveLength(1);
  expect(second?.textContent).toBe("First line.\nSecond line with <kbd>code</kbd>.");
  expect(second?.querySelectorAll("br")).toHaveLength(1);
  expect(second?.querySelector("code")?.textContent).toBe("<kbd>code</kbd>");
});

test("keeps https: pictures while dropping relative, reference-style, linked and HTML pictures", async () => {
  const readme = [
    "A web diagram:",
    "",
    "![Diagram](https://example.org/diagram.png)",
    "",
    "![Local shot](screenshots/1.png)",
    "",
    "![Ref shot][local]",
    "",
    "[![Linked shot](.github/readme/hero.png)](https://example.org)",
    "",
    '<a href="https://example.org"><img src="https://example.org/badge.svg"></a>',
    "",
    '<img src="screenshots/2-comments.png" width="400" alt="Comments">',
    "",
    "[local]: screenshots/ref.png",
  ].join("\n");
  const md = await renderMarkdown(readme, "Slides");
  expect([...md.children].map((el) => el.tagName)).toEqual(["P", "P"]);
  expect([...md.querySelectorAll("img")].map((img) => img.src)).toEqual([
    "https://example.org/diagram.png",
  ]);
  expect(md.textContent).not.toContain("screenshots/");
  expect(md.textContent).not.toContain("Local shot");
  expect(md.textContent).not.toContain("Ref shot");
});

test("drops a level-1 heading matching the quark's name and keeps other headings", async () => {
  const atx = [
    "# Slides",
    "",
    "Make decks together.",
    "",
    "## Slides",
    "",
    "Still here.",
    "",
    "# Built on EigenPal",
  ].join("\n");
  const md = await renderMarkdown(atx, "Slides");
  expect([...md.querySelectorAll("h1, h2")].map((h) => `${h.tagName}:${h.textContent}`)).toEqual([
    "H2:Slides",
    "H1:Built on EigenPal",
  ]);

  const setext = ["Deep Time", "=========", "", "Two moving skies."].join("\n");
  const md2 = await renderMarkdown(setext, "Deep time");
  expect(md2.querySelectorAll("h1")).toHaveLength(0);
  expect(md2.textContent).toBe("Two moving skies.");
});

test("renders a plain README identically with and without the readme option, and leaves chat unchanged", async () => {
  const plain = [
    "Review a document together.",
    "",
    "## Using PDF",
    "",
    "- Open a `.pdf` or visit <https://example.org>.",
    "- Check `x < 5 && y > 2` and `![shot](screenshots/1.png)`.",
    "",
    "```html",
    '<p align="center">Example</p>',
    "# PDF",
    "```",
    "",
    "![Remote](https://example.org/preview.png)",
  ].join("\n");
  await loadTokenizer("html");
  const asChat = (await renderMarkdown(plain)).innerHTML;
  const asReadme = (await renderMarkdown(plain, "PDF")).innerHTML;
  expect(asReadme).toBe(asChat);

  // Chat (no readme option) still renders raw HTML tags literally as before.
  const chatWithHtml = await renderMarkdown("Use <b>bold</b> and ![shot](screenshots/1.png)");
  expect(chatWithHtml.textContent).toContain("<b>bold</b>");
  expect(chatWithHtml.textContent).toContain("screenshots/1.png");
});
