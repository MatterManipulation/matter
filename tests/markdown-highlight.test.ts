import { expect, test } from "vitest";
import {
  Colouring,
  loadTokenizer,
  type Token,
  tokenizerOf,
} from "../src/ui/conversation/markdown/highlight.ts";

const CODE = [
  "/* A comment and a template string span lines,",
  "   so a line's colours depend on those before it. */",
  "export function greet(name: string): string {",
  "  const text = `Hello,",
  "  world!`;",
  "  return text + name; // done",
  "}",
].join("\n");

const colours = (lines: Token[][]) =>
  lines.map((line) => line.map(({ content, color }) => [content, color]));

test("a language's grammar loads on first use, and an unknown one draws plain", async () => {
  expect(tokenizerOf("ts")).toBeUndefined();
  await loadTokenizer("TS");
  expect(tokenizerOf("ts")).toBeTruthy();
  await loadTokenizer("no-such-language");
  expect(tokenizerOf("no-such-language")).toBeNull();
});

test("a block colours each line once it is whole, as the whole block would colour it", async () => {
  await loadTokenizer("typescript");
  const tokenizer = tokenizerOf("typescript");
  if (!tokenizer) throw new Error("No TypeScript grammar");
  const whole = new Colouring(tokenizer, "typescript").of(CODE, true);
  expect(whole.plain).toBeUndefined();
  // The theme's colours are its variables, which the stylesheet paints.
  expect(whole.coloured.flat().some((token) => token.color?.includes("token-keyword"))).toBe(true);

  const streaming = new Colouring(tokenizer, "typescript");
  for (let length = 1; length <= CODE.length; length++) {
    const part = CODE.slice(0, length);
    const { coloured, plain } = streaming.of(part, false);
    // The line being written stays plain; those before it are coloured as in the whole.
    expect(plain).toBe(part.split("\n").at(-1));
    expect(colours(coloured)).toEqual(colours(whole.coloured.slice(0, coloured.length)));
    expect(coloured.length).toBe(part.split("\n").length - 1);
  }
  expect(colours(streaming.of(CODE, true).coloured)).toEqual(colours(whole.coloured));
});
