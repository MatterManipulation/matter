import { expect, test } from "vitest";
import { terminalSpans } from "../src/ui/conversation/terminal-output.ts";

const ESC = "\u001b";

test("output with no escape codes is one plain span", () => {
  expect(terminalSpans("all 48 tests pass\n")).toEqual([{ text: "all 48 tests pass\n" }]);
});

test("colours and styles read as the theme's names for them, and a reset ends them", () => {
  const spans = terminalSpans(
    `${ESC}[32m✓${ESC}[0m passed ${ESC}[1;31mFAIL${ESC}[22m red${ESC}[39m plain ${ESC}[44mbg${ESC}[m`,
  );
  expect(spans).toEqual([
    { text: "✓", style: { "data-fg": "green" } },
    { text: " passed " },
    { text: "FAIL", style: { "data-fg": "red", "data-bold": "" } },
    { text: " red", style: { "data-fg": "red" } },
    { text: " plain " },
    { text: "bg", style: { "data-bg": "blue" } },
  ]);
});

test("a bright colour or one of the first sixteen of 256 is its named colour, and any other is left out", () => {
  expect(terminalSpans(`${ESC}[93mwarn${ESC}[0m`)).toEqual([
    { text: "warn", style: { "data-fg": "yellow" } },
  ]);
  expect(terminalSpans(`${ESC}[38;5;9mred${ESC}[38;5;208morange${ESC}[38;2;10;20;30mtrue`)).toEqual(
    [{ text: "red", style: { "data-fg": "red" } }, { text: "orangetrue" }],
  );
});

test("cursor moves and a window's title draw nothing", () => {
  expect(terminalSpans(`${ESC}]0;npm test${ESC}\\${ESC}[2K${ESC}[1Gdone`)).toEqual([
    { text: "done" },
  ]);
});

test("a carriage return writes over its line, as a progress bar redraws itself", () => {
  expect(terminalSpans("downloading 10%\rdownloading 90%\rdownloaded\nnext\r\nline")).toEqual([
    { text: "downloaded\nnext\nline" },
  ]);
});

test("an escape cut off by the end of what streamed so far shows nothing until the rest comes", () => {
  expect(terminalSpans(`ok ${ESC}[3`)).toEqual([{ text: "ok " }]);
  expect(terminalSpans(`ok ${ESC}[32mgreen`)).toEqual([
    { text: "ok " },
    { text: "green", style: { "data-fg": "green" } },
  ]);
});
