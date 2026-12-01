import { expect, test } from "vitest";
import { imageSource } from "../src/ui/conversation/markdown/image-source.ts";
import {
  anchors,
  calloutOf,
  fenceClosed,
  formulaOf,
} from "../src/ui/conversation/markdown/syntax.ts";

test("a quote is a callout when its first line is a marker alone", () => {
  expect(calloutOf("[!NOTE]\nKeep the backup.", "emphasis")).toEqual({
    kind: "note",
    rest: "Keep the backup.",
  });
  expect(calloutOf("[!warning]", undefined)).toEqual({ kind: "warning", rest: "" });
  // A hard break after the marker ends its line too.
  expect(calloutOf("[!TIP]", "break")).toEqual({ kind: "tip", rest: "" });
  expect(calloutOf("[!CAUTION]  \r\nNot this way.", undefined)).toEqual({
    kind: "caution",
    rest: "Not this way.",
  });
  // More on the marker's line, an unknown kind, or no marker: a quote.
  expect(calloutOf("[!IMPORTANT] read this", undefined)).toBeUndefined();
  expect(calloutOf("[!IMPORTANT]", "strong")).toBeUndefined();
  expect(calloutOf("[!DANGER]\nx", undefined)).toBeUndefined();
  expect(calloutOf("As they said: [!NOTE]", undefined)).toBeUndefined();
});

test("a math span draws in the text or on its own line, and prices stay words", () => {
  expect(formulaOf("$x^2$", " ")).toBe("inline");
  expect(formulaOf("$\\pi r^2$", "")).toBe("inline");
  expect(formulaOf("\\( x^2 \\)", "")).toBe("inline");
  expect(formulaOf("$$E = mc^2$$", "")).toBe("display");
  expect(formulaOf("\\[\nE = mc^2\n\\]", "")).toBe("display");
  expect(formulaOf("$5 and $", "1")).toBeUndefined();
  expect(formulaOf("$5, or $", "1")).toBeUndefined();
  expect(formulaOf("$ x$", "")).toBeUndefined();
  expect(formulaOf("$x $", "")).toBeUndefined();
  expect(formulaOf("$x$", "5")).toBeUndefined();
  expect(formulaOf("\\( \\)", "")).toBeUndefined();
});

test("a fenced block is complete once its closing fence has come", () => {
  expect(fenceClosed("```mermaid\ngraph TD\n```")).toBe(true);
  expect(fenceClosed("```mermaid\ngraph TD\n  A --> B")).toBe(false);
  expect(fenceClosed("```mermaid")).toBe(false);
  // A shorter or other fence doesn't close it; a longer one does.
  expect(fenceClosed("````md\n```\ncode")).toBe(false);
  expect(fenceClosed("~~~\nx\n```")).toBe(false);
  expect(fenceClosed("```\nx\n`````")).toBe(true);
  // Inside a list item or a quote, after the container's own marks.
  expect(fenceClosed("```ts\n   let x = 1;\n   ```")).toBe(true);
  expect(fenceClosed("```ts\n> let x = 1;\n> ```")).toBe(true);
  expect(fenceClosed("$$\nA = \\pi r^2\n$$")).toBe(true);
  expect(fenceClosed("$$\nA = \\pi r^2")).toBe(false);
  // Indented code has no fence to wait for.
  expect(fenceClosed("    let x = 1;")).toBe(true);
});

test("headings take the anchors links name them by, a repeat numbered", () => {
  expect(anchors(["Set up", "Why it works?", "Set up", "C++ & Rust", "Über_Größe 2"])).toEqual([
    "set-up",
    "why-it-works",
    "set-up-1",
    "c--rust",
    "über_größe-2",
  ]);
});

test("an image's address says how it may load", () => {
  expect(imageSource("https://example.com/chart.png?d=1")).toBe("remote");
  expect(imageSource("http://localhost:8000/map.png")).toBe("remote");
  expect(imageSource("data:image/png;base64,iVBORw0KGgo=")).toBe("data");
  expect(imageSource("data:image/svg+xml;utf8,<svg/>")).toBe("data");
  // Read through the host: file addresses, absolute paths and relative ones.
  expect(imageSource("file:///Users/a/plan.png")).toBe("local");
  expect(imageSource("/Users/a/plan.png")).toBe("local");
  expect(imageSource("C:\\Users\\a\\plan.png")).toBe("local");
  expect(imageSource("C:/Users/a/plan.png")).toBe("local");
  expect(imageSource("./out/plan.png")).toBe("local");
  expect(imageSource("plan.png")).toBe("local");
  expect(imageSource("../plan.png")).toBe("local");
  // Never: Matter's own scheme, other schemes, a host with no scheme, a page as data.
  expect(imageSource("app://files/%2FUsers%2Fa%2Fsecret.png")).toBe("refused");
  expect(imageSource("javascript:alert(1)")).toBe("refused");
  expect(imageSource("blob:app://matter/1")).toBe("refused");
  expect(imageSource("//example.com/x.png")).toBe("refused");
  expect(imageSource("data:text/html,<script>")).toBe("refused");
  expect(imageSource("")).toBe("refused");
});
