import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import { KIT_COMMAND } from "./host-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const roots: string[] = [];
afterEach(() =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

test("a UI that uses browser packages, their CSS, a React library and the page builds", async () => {
  // In the checkout, so the starter's packages resolve.
  const directory = join(resolve("artifacts"), `ui-check-${Date.now()}`, "starter");
  roots.push(join(directory, ".."));
  await cp(resolve("templates/quark"), directory, { recursive: true });
  // A browser bundle whose names Node can't see from ESM, with a stylesheet.
  const term = join(directory, "node_modules", "fake-term");
  await mkdir(term, { recursive: true });
  await writeFile(
    join(term, "package.json"),
    JSON.stringify({ name: "fake-term", main: "index.js", types: "index.d.ts" }),
  );
  await writeFile(
    join(term, "index.d.ts"),
    "export class Terminal {\n  cols: number;\n}\nexport function version(): string;\n",
  );
  await writeFile(
    join(term, "index.js"),
    `(function (root, make) {
  if (typeof exports === "object") module.exports = make();
  else root.FakeTerm = make();
})(this, function () {
  return {
    Terminal: function Terminal() { this.cols = window.innerWidth; },
    version: function () { return "1"; },
  };
});
`,
  );
  await writeFile(join(term, "term.css"), ".fake-term {\n  color: red;\n}\n");
  // A React component library: CommonJS for Node, an ES module for bundlers.
  const widgets = join(directory, "node_modules", "fake-widgets");
  await mkdir(widgets, { recursive: true });
  await writeFile(
    join(widgets, "package.json"),
    JSON.stringify({
      name: "fake-widgets",
      main: "index.cjs",
      module: "index.mjs",
      types: "index.d.ts",
    }),
  );
  await writeFile(
    join(widgets, "index.cjs"),
    'const React = require("react");\nexports.Panel = () => React.createElement("div");\n',
  );
  await writeFile(
    join(widgets, "index.mjs"),
    'import { createElement } from "react";\nexport const Panel = () => createElement("div");\n',
  );
  await writeFile(join(widgets, "index.d.ts"), "export function Panel(): null;\n");
  // A package whose browser build reaches for the page as it loads.
  const named = join(directory, "node_modules", "fake-entities");
  await mkdir(named, { recursive: true });
  await writeFile(
    join(named, "package.json"),
    JSON.stringify({
      name: "fake-entities",
      main: "index.js",
      browser: { "./index.js": "./index.dom.js" },
      types: "index.d.ts",
    }),
  );
  await writeFile(
    join(named, "index.js"),
    'exports.decode = (name) => name === "amp" ? "&" : "";\n',
  );
  await writeFile(
    join(named, "index.dom.js"),
    'const element = document.createElement("i");\nexports.decode = (name) => { element.innerHTML = "&" + name + ";"; return element.textContent; };\n',
  );
  await writeFile(join(named, "index.d.ts"), "export function decode(name: string): string;\n");
  const ui = join(directory, "ui", "index.tsx");
  await writeFile(
    ui,
    `import { Terminal, version } from "fake-term";\nimport "fake-term/term.css";\nimport { Panel } from "fake-widgets";\nimport { decode } from "fake-entities";\nexport const amp = decode("amp");\nexport const open = () => new Terminal();\nexport const named = version().length;\nexport const panel = Panel;\n${await readFile(ui, "utf8")}`,
  );
  const out = join(await tempFolder("ui-check"), "out");
  execFileSync(process.execPath, [KIT_COMMAND, "build", directory, "--out", out], {
    stdio: "pipe",
  });
  expect(await readFile(join(out, QUARK_PACKAGE.styles), "utf8")).toContain(".fake-term");
});
