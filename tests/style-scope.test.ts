import { expect, test } from "vitest";
import { scopeProblems } from "../src/sdk/build/style-scope.ts";

test("a quark's CSS styles its own classes, never Matter's: a @matter/ui part takes the quark's as className", () => {
  const css = [
    ".pdf-toolbar .matter-segmented { flex-wrap: nowrap; }",
    ".notice .matter-problem, .row { margin: 0; }",
    ".mine { color: var(--matter-text); }",
    '[class="matter-field"], .not-matter-field { gap: 2px; }',
    ".matter-mine-too:hover { opacity: 0.8; }",
  ].join("\n");
  expect(
    scopeProblems(css, "ui/styles.css", "pdf").map((problem) => problem.split(": ")[0]),
  ).toEqual(["ui/styles.css:1", "ui/styles.css:2", "ui/styles.css:5"]);
  // An @scope's root and limit are selectors too.
  expect(
    scopeProblems(
      "@scope (.matter-menu) to (.matter-menu-item) { .own { opacity: 0.5; } }\n@scope (.mine) { .own { gap: 0; } }",
      "ui/styles.css",
      "pdf",
    ).map((problem) => problem.split(": ")[1]?.split(" ")[0]),
  ).toEqual([".matter-menu", ".matter-menu-item"]);
  expect(scopeProblems(".x .matter-button { gap: 0; }", "ui/styles.css", "pdf")).toEqual([
    "ui/styles.css:1: .matter-button is Matter's own class, which changes with Matter: style your own class, which a @matter/ui part takes as className",
  ]);
});

test("a quark's CSS for a phone names the page before :scope: without it the rule would match nothing", () => {
  const css = [
    "[data-hand] .row { gap: 0; }",
    "[data-hand] :scope .row, .mine[data-hand], [data-hand='south'] .card { gap: 0; }",
    "[data-hand] :scope .row, :is([data-hand], .x) .row { gap: 0; }",
    ".row { [data-hand] & { gap: 0; } }",
    "@media (min-width: 1px) { [data-hand] > .row { gap: 0; } }",
  ].join("\n");
  const problems = scopeProblems(css, "ui/styles.css", "pdf");
  expect(problems.map((problem) => problem.split(": ")[0])).toEqual([
    "ui/styles.css:1",
    "ui/styles.css:3",
    "ui/styles.css:5",
  ]);
  expect(problems[0]).toContain("[data-hand] :scope");
});

test("a quark's CSS may hold what its scope keeps to its UI", () => {
  const css = [
    "/* :root, body and @font-face in a comment */",
    '@import "./more.css";',
    "@layer base, quark;",
    "button, .title { padding: 4px; }",
    ".card { &:hover { opacity: 0.8; } & .body, .html-view { margin: 0; } }",
    '[data-part="body"], #body, .x::part(root) { gap: 2px; }',
    "@media (min-width: 600px) { .wide { flex: 1; } }",
    "@supports (display: grid) { @container (min-width: 0) { .grid { display: grid; } } }",
    "@layer quark { .card { color: var(--matter-text); } }",
    "@scope (.card) { :scope > .title { margin: 0; } }",
    "@starting-style { .card { opacity: 0; } }",
    "@keyframes starter-pulse { from { opacity: 0; } to { opacity: 1; } }",
    '.icon { background: url(data:image/svg+xml;utf8,<svg>{}</svg>); content: "body {"; }',
    ".shape { --corner: { radius: 2px }; animation: starter-pulse 1s; }",
  ].join("\n");
  expect(scopeProblems(css, "ui/styles.css", "starter")).toEqual([]);
});

test("a quark's CSS can't reach beyond its UI: each problem says where it is", () => {
  const css = [
    ":root { --gap: 4px; }",
    "html,",
    "body { margin: 0; }",
    ".card { & body .x { gap: 0; } }",
    "@media (min-width: 600px) { BODY .wide { flex: 1; } }",
    '@font-face { font-family: Brand; src: url("brand.woff2"); }',
    "@property --size { syntax: '<length>'; inherits: false; initial-value: 0px; }",
    "@namespace svg url(http://www.w3.org/2000/svg);",
    "@keyframes spin { to { rotate: 1turn; } }",
  ].join("\n");
  // Each problem says where it is and names what reaches beyond the UI.
  const problems = scopeProblems(css, "ui/styles.css", "starter");
  const named = [":root", "html", "body", "body", "BODY", "@font-face", "@property", "@namespace"];
  expect(problems.map((problem) => problem.split(": ")[0])).toEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map((line) => `ui/styles.css:${line}`),
  );
  for (const [index, what] of named.entries()) expect(problems[index]).toContain(what);
  // An animation's name is everyone's: it names the one to use, with the quark's ID.
  expect(problems[8]).toContain("@keyframes spin");
  expect(problems[8]).toContain("starter-spin");
});
