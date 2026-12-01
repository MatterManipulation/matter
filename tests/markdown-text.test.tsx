// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AnswerOwner, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { CodeFrame } from "../src/ui/conversation/markdown/CodeBlock.tsx";
import {
  MarkdownText,
  OpenExternal,
  OpenPath,
} from "../src/ui/conversation/markdown/MarkdownText.tsx";
import { conversationHost } from "./bridge-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let opened: string[];
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  opened = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const show = (text: string, image?: (src: string) => Promise<Blob | undefined>) =>
  act(async () =>
    root.render(
      <ConversationHostContext.Provider value={image ? conversationHost({ image }) : null}>
        <OpenExternal.Provider value={(url) => opened.push(url)}>
          <MarkdownText text={text} record={undefined} />
        </OpenExternal.Provider>
      </ConversationHostContext.Provider>,
    ),
  );
const text = () => container.textContent ?? "";
const images = () =>
  Array.from(container.querySelectorAll("img"), (image) => [image.alt, image.getAttribute("src")]);
const button = (name: string) =>
  Array.from(document.querySelectorAll("button")).find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name,
  );
const dialog = () => document.querySelector('[role="dialog"]');
const pressEscape = () =>
  act(async () => {
    (document.activeElement ?? window).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });

test("web and data images draw where they stand; other addresses show their words", async () => {
  await show(
    [
      "![the chart](https://example.com/c.png?d=1) and ![a dot](data:image/png;base64,iVBORw0KGgo=)",
      "![the key](app://files/%2FUsers%2Fa%2Fkey.png) ![run](javascript:alert(1))",
    ].join("\n"),
  );
  expect(images()).toEqual([
    ["the chart", "https://example.com/c.png?d=1"],
    ["a dot", "data:image/png;base64,iVBORw0KGgo="],
  ]);
  expect(text()).toContain("the key");
  expect(text()).toContain("app://files/%2FUsers%2Fa%2Fkey.png");
  expect(text()).toContain("run");
});

test("a local image with no host to read it shows its words and address", async () => {
  await show("![the plan](./out/plan.png) beside ![](/Users/a/map.svg)");
  expect(container.querySelector("img")).toBeNull();
  expect(text()).toContain("the plan");
  expect(text()).toContain("./out/plan.png");
  expect(text()).toContain("/Users/a/map.svg");
});

test("a local image is read through the host and opens large; one it can't read is words", async () => {
  const asked: string[] = [];
  const urls = vi.fn(() => "blob:app://matter/plan");
  URL.createObjectURL = urls;
  URL.revokeObjectURL = () => {};
  await show("![the plan](./out/plan.png)\n\n![gone](/Users/a/gone.png)", async (src) => {
    asked.push(src);
    return src === "./out/plan.png" ? new Blob(["<svg/>"], { type: "image/svg+xml" }) : undefined;
  });
  expect(asked).toEqual(["./out/plan.png", "/Users/a/gone.png"]);
  expect(images()).toEqual([["the plan", "blob:app://matter/plan"]]);
  expect(text()).toContain("/Users/a/gone.png");

  await act(async () => button("the plan")?.click() ?? container.querySelector("img")?.click());
  expect(dialog()?.getAttribute("aria-label")).toBe("the plan");
  await pressEscape();
  expect(dialog()).toBeNull();
});

test("an image that breaks shows its words and address", async () => {
  await show("![the chart](https://example.com/missing.png)");
  await act(async () => {
    container.querySelector("img")?.dispatchEvent(new Event("error"));
  });
  expect(container.querySelector("img")).toBeNull();
  expect(text()).toContain("the chart");
  expect(text()).toContain("https://example.com/missing.png");
});

test("an image inside a link follows the link", async () => {
  await show("[![the report](https://example.com/r.png)](https://example.com/report)");
  await act(async () => container.querySelector("img")?.click());
  expect(opened).toEqual(["https://example.com/report"]);
  expect(dialog()).toBeNull();
});

test("a link to a file opens that file once, by a path, a file address or a drive's", async () => {
  const files: string[] = [];
  const answer = [
    "[notes](file:///work/a.ts)",
    "[windows](C:/work/b.ts)",
    "[`src/config.ts`](src/config.ts)",
    "[site](https://example.com)",
  ].join(" ");
  await act(async () =>
    root.render(
      <OpenExternal.Provider value={(url) => opened.push(url)}>
        <OpenPath.Provider value={(file) => files.push(file.path)}>
          <MarkdownText text={answer} record={undefined} />
        </OpenPath.Provider>
      </OpenExternal.Provider>,
    ),
  );
  const links = Array.from(container.querySelectorAll("a"));
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "file:///work/a.ts",
    "C:/work/b.ts",
    "src/config.ts",
    "https://example.com",
  ]);
  // The path in the link is its words: the link alone opens it.
  expect(container.querySelector("a button")).toBeNull();
  for (const link of links) await act(async () => (link.querySelector("code") ?? link).click());
  expect(files).toEqual(["/work/a.ts", "C:/work/b.ts", "src/config.ts"]);
  expect(opened).toEqual(["https://example.com"]);
});

test("where no folder opens files, a link to one is only words", async () => {
  await show("[notes](file:///work/a.ts) and [site](https://example.com)");
  expect(Array.from(container.querySelectorAll("a"), (link) => link.textContent)).toEqual(["site"]);
  expect(text()).toContain("notes and site");
});

test("a code block's Wrap starts as Settings says, and pressing it changes that block alone", async () => {
  const two = "```ts\nconst a = 1;\n```\n\n```ts\nconst b = 2;\n```";
  const wraps = () =>
    [...container.querySelectorAll("button")]
      .filter((item) => item.getAttribute("aria-label") === "Wrap")
      .map((item) => item.getAttribute("aria-pressed"));
  const draw = (wrapCode: boolean) =>
    act(async () =>
      root.render(
        <ConversationHostContext.Provider value={conversationHost({ wrapCode })}>
          <MarkdownText text={two} record={undefined} />
        </ConversationHostContext.Provider>,
      ),
    );
  await draw(false);
  expect(wraps()).toEqual(["false", "false"]);
  await act(async () => button("Wrap")?.click());
  expect(wraps()).toEqual(["true", "false"]);
  // Settings changes the blocks the person left alone, never the one they set.
  await draw(true);
  expect(wraps()).toEqual(["true", "true"]);
  await act(async () => button("Wrap")?.click());
  await draw(false);
  expect(wraps()).toEqual(["false", "false"]);
  await draw(true);
  expect(wraps()).toEqual(["false", "true"]);
});

test("formulas typeset, inline and on their own line, and prices stay words", async () => {
  await show("The area is $\\pi r^2$, for $5 or $10.\n\n$$\nE = mc^2\n$$\n");
  await vi.waitFor(() => expect(container.querySelectorAll("math")).toHaveLength(2), {
    timeout: 10_000,
  });
  const [inline, display] = Array.from(container.querySelectorAll("math"));
  expect(inline?.querySelector("annotation")?.textContent).toBe("\\pi r^2");
  expect(display?.querySelector("annotation")?.textContent).toBe("E = mc^2");
  expect(display?.getAttribute("display")).toBe("block");
  expect(text()).toContain("for $5 or $10.");
});

test("formulas between backslashed brackets typeset too, except in code or escaped", async () => {
  await show(
    [
      "The sides give \\(a^2 + b^2\\), so",
      "\\[",
      "c = \\sqrt{a^2 + b^2} \\\\ d = \\frac{c}{2}",
      "\\]",
      "while `\\(x\\)` stays code, \\\\(y\\\\) stays words, and $5 or $10 stay prices.",
    ].join("\n"),
  );
  await vi.waitFor(() => expect(container.querySelectorAll("math")).toHaveLength(2), {
    timeout: 10_000,
  });
  const [inline, display] = Array.from(container.querySelectorAll("math"));
  expect(inline?.getAttribute("display")).not.toBe("block");
  expect(inline?.querySelector("annotation")?.textContent).toBe("a^2 + b^2");
  expect(display?.getAttribute("display")).toBe("block");
  expect(display?.querySelector("annotation")?.textContent).toBe(
    "c = \\sqrt{a^2 + b^2} \\\\ d = \\frac{c}{2}",
  );
  expect(container.querySelector("code")?.textContent).toBe("\\(x\\)");
  expect(text()).toContain("\\(y\\) stays words, and $5 or $10 stay prices.");
});

test("a callout shows its kind and what it says, its marker gone", async () => {
  await show("> [!WARNING]\n> Back up the folder first.\n\n> Just a quote.");
  const [callout, ...others] = Array.from(container.querySelectorAll('[role="note"]'));
  expect(others).toHaveLength(0);
  expect(callout?.textContent).toContain("Warning");
  expect(callout?.textContent).toContain("Back up the folder first.");
  expect(text()).not.toContain("[!WARNING]");
  expect(text()).toContain("Just a quote.");
});

test("a link to a heading in the answer brings it into view, and opens nothing", async () => {
  const shown: string[] = [];
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    shown.push(this.textContent ?? "");
  };
  await show("## Set up\n\nFirst.\n\n## Set up\n\nAgain.\n\nSee [the second](#set-up-1).");
  await act(async () => container.querySelector("a")?.click());
  expect(shown).toEqual(["Set up"]);
  expect(document.activeElement?.textContent).toBe("Set up");
  expect(document.activeElement?.nextElementSibling?.textContent).toBe("Again.");
  expect(opened).toEqual([]);
});

test("Run failures explain what happened without showing raw process output", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await act(async () =>
      root.render(
        <ConversationHostContext.Provider
          value={conversationHost({
            runShell: async () => {
              throw new Error("spawn /private/tool ENOENT");
            },
          })}
        >
          <AnswerOwner.Provider value={{ kind: "matter" }}>
            <CodeFrame language="sh" code="pwd" runnable>
              <pre>pwd</pre>
            </CodeFrame>
          </AnswerOwner.Provider>
        </ConversationHostContext.Provider>,
      ),
    );
    await act(async () => button("Run")?.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("That code couldn’t run.");
    expect(container.textContent).not.toContain("ENOENT");
    expect(button("Run")?.getAttribute("aria-busy")).toBe("false");
  } finally {
    logged.mockRestore();
  }
});
