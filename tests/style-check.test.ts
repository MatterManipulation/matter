import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { COLOUR_FUNCTIONS, NAMED_COLOURS, styleProblems } from "../src/sdk/build/style-check.ts";

test("a quark's CSS names no font or colour of its own; Matter's variables and keywords pass", () => {
  const css = [
    "/* #abcdef in a comment, font-family: Inter too */",
    ".card:hover { font-family: var(--matter-font); color: var(--matter-text); }",
    ".title { font: 600 13px/1.4 var(--matter-font-display); }",
    ".code { font-family: var(--matter-font-mono, monospace); background: color-mix(in srgb, var(--matter-accent) 20%, transparent); }",
    '.quote::before { content: "#1"; background: url(icon.svg#mark); font: inherit; }',
    "@media (min-width: 600px) { .wide { font-family: inherit; } }",
    '.brand { font-family: "Inter", sans-serif; }',
    ".loud {",
    "  color: #3b82f6;",
    "  border: 1px solid rgb(0 0 0 / 20%);",
    "  font: 12px Helvetica;",
    "}",
  ].join("\n");
  // Each problem says where it is, as `file:line: problem`, what it found and
  // the variable to use instead.
  const problems = styleProblems(css, "ui/styles.css");
  expect(problems.map((problem) => problem.split(": ")[0])).toEqual([
    "ui/styles.css:7",
    "ui/styles.css:9",
    "ui/styles.css:10",
    "ui/styles.css:11",
  ]);
  const [inter, blue, rgb, helvetica] = problems;
  expect(inter).toContain('"Inter"');
  expect(inter).toContain("var(--matter-font)");
  expect(blue).toContain("#3b82f6");
  expect(blue).toContain("--matter-");
  expect(rgb).toContain("rgb(");
  expect(helvetica).toContain("Helvetica");
});

test("a colour is Matter's variable, currentColor, transparent or inherit, wherever it stands in a value", () => {
  const css = [
    ".ok { color: currentColor; background: transparent; border-color: inherit; }",
    ".ok { border: 1px solid var(--matter-border); box-shadow: 0 1px 2px color-mix(in oklab, var(--matter-text) 30%, transparent); }",
    ".ok { animation: highlight 1s; transition: background 0.2s, color 0.2s; }",
    ".ok { grid-area: mark; container-name: canvas; view-transition-name: field; }",
    ".named { border: 1px solid Red; }",
    ".system { color: CanvasText; }",
    ".fallback { color: var(--matter-accent, tomato); }",
    ".own { --card: #ffcc00; background: linear-gradient(var(--card), hsl(0 0% 0%)); }",
    ".old { color: WindowText; outline-color: -webkit-link; }",
  ].join("\n");
  const problems = styleProblems(css, "ui/styles.css");
  expect(problems.map((problem) => problem.split(": ")[0])).toEqual([
    "ui/styles.css:5",
    "ui/styles.css:6",
    "ui/styles.css:7",
    "ui/styles.css:8",
    "ui/styles.css:8",
    "ui/styles.css:9",
    "ui/styles.css:9",
  ]);
  const [red, canvas, tomato, hex, hsl] = problems;
  expect(red).toContain("Red");
  expect(canvas).toContain("CanvasText");
  expect(tomato).toContain("tomato");
  expect(hex).toContain("#ffcc00");
  expect(hsl).toContain("hsl(");
});

test("the lint for inline styles knows the colours and colour functions the build does", () => {
  // GritQL can't import them, so the rule spells both out, in the same order.
  const rule = readFileSync("src/sdk/lint/no-color-literals.js.grit", "utf8");
  const functions = `(?:${[...COLOUR_FUNCTIONS].join("|")})\\(`;
  const names = `(?:${[...NAMED_COLOURS].join("|")})`;
  expect(rule.split(functions)).toHaveLength(3);
  expect(rule.split(names)).toHaveLength(2);
});

test("a declaration after a nested rule is read, and a font shorthand's families as font-family's are", () => {
  const css = [
    ".x { .y { gap: 4px; } color: red; }",
    '.title { font: 14px "Comic Sans MS", var(--matter-font); }',
    ".ok { font: 600 13px/1.4 var(--matter-font-display, serif); }",
  ].join("\n");
  const problems = styleProblems(css, "ui/styles.css");
  expect(problems.map((problem) => problem.split(": ")[0])).toEqual([
    "ui/styles.css:1",
    "ui/styles.css:2",
  ]);
  expect(problems[0]).toContain("red");
  expect(problems[1]).toContain("Comic Sans MS");
});

test("a font shorthand's line-height may be a function with spaces in it", () => {
  expect(
    styleProblems(
      [
        ".a { font: 13px/calc(1 + .4) var(--matter-font); }",
        ".b { font: 13px / var(--line, 1.4) var(--matter-font-mono); }",
        '.c { font: 13px/calc(1 + .4) "Comic Sans MS"; }',
      ].join("\n"),
      "ui/styles.css",
    ).map((problem) => problem.split(": ")[0]),
  ).toEqual(["ui/styles.css:3"]);
});
