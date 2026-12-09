import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import { build } from "esbuild";
import { build as viteBuild } from "vite";
import { expect, test } from "vitest";
import { checkMatterNotices, writeMatterNotices } from "../scripts/build-steps.mjs";
import { viteRecord } from "../scripts/vite-licence-notices.ts";
import {
  ALLOWED_LICENCES,
  collectLicenceNotices,
  esbuildShipped,
  resolveLicence,
  shippedInputs,
  suppliedFile,
} from "../src/sdk/build/licence-notices.ts";
import { tempFolder } from "./temp-folder.ts";

/** Writes `files` (relative path to text) under `root`, resolving to `root`. */
async function tree(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

const manifest = (fields: Record<string, unknown>) => JSON.stringify(fields);
const collect = (inputs: readonly string[], built: readonly string[], supplied?: string) =>
  Effect.runPromise(collectLicenceNotices(inputs, { built, ...(supplied ? { supplied } : {}) }));
const listed = (result: { packages: readonly { name: string; version: string }[] }) =>
  result.packages.map((pkg) => `${pkg.name}@${pkg.version}`);

test("a bundled file belongs to its nearest folder whose package.json has a name and a version, wherever it sits", async () => {
  const root = await tempFolder("licence-notices-owner");
  const quark = join(root, "workspace", "quark");
  await tree(root, {
    // Above the quark: a named package the walk must never reach from the quark's own files.
    "workspace/package.json": manifest({
      name: "enclosing-repo",
      version: "1.0.0",
      license: "MIT",
    }),
    // The quark's own root, whose package.json has no name.
    "workspace/quark/package.json": manifest({ dependencies: {} }),
    "workspace/quark/src/index.ts": "",
    "workspace/quark/node_modules/plain/package.json": manifest({
      name: "plain",
      version: "1.0.0",
      license: "MIT",
    }),
    "workspace/quark/node_modules/plain/LICENSE": "plain licence",
    // A nameless package.json that only sets `type` is passed over.
    "workspace/quark/node_modules/plain/dist/esm/package.json": manifest({ type: "module" }),
    "workspace/quark/node_modules/plain/dist/esm/index.js": "",
    "workspace/quark/node_modules/plain/node_modules/@scope/nested/package.json": manifest({
      name: "@scope/nested",
      version: "2.0.0",
      license: "ISC",
    }),
    "workspace/quark/node_modules/plain/node_modules/@scope/nested/LICENSE": "nested licence",
    "workspace/quark/node_modules/plain/node_modules/@scope/nested/lib/a.js": "",
    "workspace/quark/node_modules/.pnpm/stored@3.0.0/node_modules/stored/package.json": manifest({
      name: "stored",
      version: "3.0.0",
      license: "MIT",
    }),
    "workspace/quark/node_modules/.pnpm/stored@3.0.0/node_modules/stored/LICENSE": "stored licence",
    "workspace/quark/node_modules/.pnpm/stored@3.0.0/node_modules/stored/index.js": "",
    // A `file:` dependency, which the bundler names by its real path.
    "workspace/quark/vendor/local-helper/package.json": manifest({
      name: "local-helper",
      version: "0.1.0",
      license: "MIT",
    }),
    "workspace/quark/vendor/local-helper/LICENSE": "local licence",
    "workspace/quark/vendor/local-helper/index.js": "",
    // Matter's own packages are no third party, wherever they sit.
    "workspace/quark/node_modules/@matter/sdk/package.json": manifest({
      name: "@matter/sdk",
      version: "0.0.0",
    }),
    "workspace/quark/node_modules/@matter/sdk/index.js": "",
    // A file that belongs to no package at all.
    "loose/file.js": "",
  });
  // The link npm makes for the `file:` dependency, which bundlers resolve through.
  await symlink(join(quark, "vendor", "local-helper"), join(quark, "node_modules", "local-helper"));

  const result = await collect(
    [
      join(quark, "src/index.ts"),
      join(quark, "node_modules/plain/dist/esm/index.js"),
      join(quark, "node_modules/plain/node_modules/@scope/nested/lib/a.js"),
      join(quark, "node_modules/.pnpm/stored@3.0.0/node_modules/stored/index.js"),
      join(quark, "node_modules/local-helper/index.js"),
      join(quark, "vendor/local-helper/index.js"),
      join(quark, "node_modules/@matter/sdk/index.js"),
      join(root, "loose/file.js"),
    ],
    [quark],
  );
  expect(listed(result)).toEqual([
    "@scope/nested@2.0.0",
    "local-helper@0.1.0",
    "plain@1.0.0",
    "stored@3.0.0",
  ]);
  expect(result.problems).toEqual([]);
});

test("a removed scratch folder reached through a link to the built root is still the built package's own", async () => {
  const root = await tempFolder("licence-notices-scratch");
  const built = await tree(join(root, "real", "app"), {
    "package.json": manifest({ name: "built-app", version: "1.0.0", license: "MIT" }),
  });
  await tree(root, { "real/package.json": manifest({ name: "enclosing", version: "1.0.0" }) });
  await symlink(join(root, "real"), join(root, "linked"));
  const result = await collect(
    [join(root, "linked", "app", "dist", "gone-scratch", "entry.js")],
    [built],
  );
  expect(result.packages).toEqual([]);
  expect(result.problems).toEqual([]);
});

test("resolveLicence reads SPDX expressions: allow list, OR preference, AND, case, and malformed operands", () => {
  for (const licence of ALLOWED_LICENCES)
    expect(resolveLicence(licence)).toEqual({ kind: "allowed", chosen: licence });
  expect(resolveLicence("(MPL-2.0 OR Apache-2.0)")).toEqual({
    kind: "allowed",
    chosen: "Apache-2.0",
  });
  expect(resolveLicence("Apache-2.0 OR MIT")).toEqual({ kind: "allowed", chosen: "MIT" });
  expect(resolveLicence("MIT AND Apache-2.0")).toEqual({
    kind: "allowed",
    chosen: "MIT AND Apache-2.0",
  });
  expect(resolveLicence("(MIT OR GPL-3.0-only) AND (Apache-2.0 OR MPL-2.0)")).toEqual({
    kind: "allowed",
    chosen: "MIT AND Apache-2.0",
  });
  // Identifiers match in any case, and come out as the allow list spells them.
  expect(resolveLicence("mit")).toEqual({ kind: "allowed", chosen: "MIT" });
  expect(resolveLicence("gpl-3.0-only OR apache-2.0")).toEqual({
    kind: "allowed",
    chosen: "Apache-2.0",
  });
  expect(resolveLicence("unlicense")).toEqual({ kind: "allowed", chosen: "Unlicense" });
  // npm's "no licence granted" is no Unlicense.
  expect(resolveLicence("UNLICENSED")).toEqual({ kind: "disallowed", declared: "UNLICENSED" });
  // An unknown but well-formed branch beside an allowed one: the allowed one is taken.
  expect(resolveLicence("MIT OR Typo-1.0")).toEqual({ kind: "allowed", chosen: "MIT" });
  expect(resolveLicence("MIT AND GPL-3.0-only")).toEqual({
    kind: "disallowed",
    declared: "MIT AND GPL-3.0-only",
  });
  expect(resolveLicence("EPL-2.0 OR GPL-3.0-or-later")).toMatchObject({ kind: "disallowed" });
  expect(resolveLicence(undefined)).toEqual({ kind: "missing" });
  expect(resolveLicence("   ")).toEqual({ kind: "missing" });
  for (const bad of [
    "(MIT",
    "MIT OR",
    "()",
    "MIT OR .",
    ". OR MIT",
    "MIT OR -",
    "MIT WITH LLVM-exception",
    "MIT or ISC",
    "SEE LICENSE IN LICENSE.md",
    { type: "MIT" },
  ])
    expect(resolveLicence(bad)).toMatchObject({ kind: "unreadable" });
});

test("every licence and notice file at a package's root is carried, sorted, each under its name", async () => {
  const root = await tempFolder("licence-notices-files");
  await tree(root, {
    "node_modules/dual/package.json": manifest({
      name: "dual",
      version: "1.0.0",
      license: "(MPL-2.0 OR Apache-2.0)",
    }),
    "node_modules/dual/LICENSE": "Mozilla Public License text",
    "node_modules/dual/LICENSE-APACHE": "Apache License text",
    "node_modules/dual/index.js": "",
    "node_modules/both/package.json": manifest({
      name: "both",
      version: "1.0.0",
      license: "MIT AND Apache-2.0",
    }),
    "node_modules/both/LICENSE-MIT.md": "MIT text",
    "node_modules/both/license-apache.txt": "Apache text",
    "node_modules/both/NOTICE": "Attribution notice",
    "node_modules/both/index.js": "",
    "node_modules/spelled/package.json": manifest({
      name: "spelled",
      version: "1.0.0",
      license: "Unlicense",
    }),
    "node_modules/spelled/COPYING.txt": "Copying text",
    "node_modules/spelled/UNLICENSE": "Unlicense text",
    "node_modules/spelled/licence": "British licence text",
    "node_modules/spelled/notice.md": "Lower-case notice",
    "node_modules/spelled/README.md": "Not a licence",
    "node_modules/spelled/license-update.mjs": "// a script, not a licence",
    "node_modules/spelled/lib/LICENSE": "Not at the root",
    "node_modules/spelled/index.js": "",
  });
  const result = await collect(
    ["dual", "both", "spelled"].map((name) => join(root, "node_modules", name, "index.js")),
    [root],
  );
  expect(result.problems).toEqual([]);
  const text = result.text ?? "";
  expect(text).toContain(
    [
      "dual 1.0.0",
      "Declared licence: (MPL-2.0 OR Apache-2.0)",
      "Taken under: Apache-2.0",
      "-".repeat(80),
      "--- LICENSE ---",
      "Mozilla Public License text",
      "",
      "--- LICENSE-APACHE ---",
      "Apache License text",
    ].join("\n"),
  );
  expect(text).toContain(
    [
      "both 1.0.0",
      "Declared licence: MIT AND Apache-2.0",
      "Taken under: MIT AND Apache-2.0",
      "-".repeat(80),
      "--- LICENSE-MIT.md ---",
      "MIT text",
      "",
      "--- NOTICE ---",
      "Attribution notice",
      "",
      "--- license-apache.txt ---",
      "Apache text",
    ].join("\n"),
  );
  expect(text).toContain(
    [
      "--- COPYING.txt ---",
      "Copying text",
      "",
      "--- UNLICENSE ---",
      "Unlicense text",
      "",
      "--- licence ---",
      "British licence text",
      "",
      "--- notice.md ---",
      "Lower-case notice",
    ].join("\n"),
  );
  for (const absent of ["Not a licence", "a script, not a licence", "Not at the root"])
    expect(text).not.toContain(absent);
});

test("a package that ships no licence text takes a supplied one, and is a problem when there is none", async () => {
  const root = await tempFolder("licence-notices-supplied");
  await tree(root, {
    "node_modules/bare/package.json": manifest({ name: "bare", version: "6.0.0", license: "MIT" }),
    "node_modules/bare/index.js": "",
    "node_modules/@scope/bare/package.json": manifest({
      name: "@scope/bare",
      version: "1.0.0",
      license: "MIT",
    }),
    "node_modules/@scope/bare/index.js": "",
    "node_modules/unknown/package.json": manifest({
      name: "unknown",
      version: "1.0.0",
      license: "MIT",
    }),
    "node_modules/unknown/index.js": "",
    // A notice alone is no licence.
    "node_modules/noticed/package.json": manifest({
      name: "noticed",
      version: "1.0.0",
      license: "MIT",
    }),
    "node_modules/noticed/NOTICE": "Noticed attribution",
    "node_modules/noticed/index.js": "",
    "node_modules/notice-only/package.json": manifest({
      name: "notice-only",
      version: "1.0.0",
      license: "MIT",
    }),
    "node_modules/notice-only/NOTICE.txt": "Notice-only attribution",
    "node_modules/notice-only/index.js": "",
    [`supplied/${suppliedFile("noticed", "1.0.0")}`]:
      "Taken from the noticed repository's tag.\n\nNoticed MIT text\n",
    [`supplied/${suppliedFile("bare", "6.0.0")}`]:
      "Taken from the bare repository's tag.\n\nBare MIT text\n",
    [`supplied/${suppliedFile("@scope/bare", "1.0.0")}`]:
      "Taken from the scoped repository's tag.\n\nScoped MIT text\n",
    // Another version's text is no text for this one.
    [`supplied/${suppliedFile("unknown", "0.9.0")}`]: "Older text",
  });
  expect(suppliedFile("@scope/bare", "1.0.0")).toBe("@scope+bare@1.0.0.txt");
  const result = await collect(
    [
      join(root, "node_modules/bare/index.js"),
      join(root, "node_modules/@scope/bare/index.js"),
      join(root, "node_modules/unknown/index.js"),
      join(root, "node_modules/noticed/index.js"),
      join(root, "node_modules/notice-only/index.js"),
    ],
    [root],
    join(root, "supplied"),
  );
  expect(result.problems).toEqual([
    "notice-only@1.0.0 ships no licence text, and none is supplied for it",
    "unknown@1.0.0 ships no licence text, and none is supplied for it",
  ]);
  const text = result.text ?? "";
  expect(text).toContain(
    "--- Supplied licence text (the package ships none): bare@6.0.0.txt ---\nTaken from the bare repository's tag.\n\nBare MIT text",
  );
  expect(text).toContain("Scoped MIT text");
  expect(text).toContain(
    `unknown 1.0.0\nDeclared licence: MIT\nTaken under: MIT\n${"-".repeat(80)}\nNo licence text was found in the package or supplied for it.`,
  );
  expect(text).not.toContain("Older text");
  expect(text).toContain(
    "--- Supplied licence text (the package ships none): noticed@1.0.0.txt ---\nTaken from the noticed repository's tag.\n\nNoticed MIT text\n\n--- NOTICE ---\nNoticed attribution",
  );
  expect(text).toContain("--- NOTICE.txt ---\nNotice-only attribution");
});

test("notices sort by name then version, one entry per version, with no path of the machine's", async () => {
  const root = await tempFolder("licence-notices-sort");
  const files: Record<string, string> = {};
  for (const [place, name, version] of [
    ["node_modules/zeta", "zeta", "1.0.0"],
    ["node_modules/alpha", "alpha", "2.0.0"],
    ["node_modules/zeta/node_modules/alpha", "alpha", "10.0.0"],
    // The same version in two places is one package.
    ["node_modules/other/node_modules/alpha", "alpha", "2.0.0"],
  ] as const) {
    files[`${place}/package.json`] = manifest({ name, version, license: "MIT" });
    files[`${place}/LICENSE`] = `${name} ${version} licence`;
    files[`${place}/index.js`] = "";
  }
  await tree(root, files);
  const result = await collect(
    [
      "node_modules/zeta/index.js",
      "node_modules/zeta/node_modules/alpha/index.js",
      "node_modules/other/node_modules/alpha/index.js",
      "node_modules/alpha/index.js",
    ].map((file) => join(root, file)),
    [root],
  );
  // Versions compare as text, so the order holds on every machine.
  expect(listed(result)).toEqual(["alpha@10.0.0", "alpha@2.0.0", "zeta@1.0.0"]);
  const text = result.text ?? "";
  expect(text.indexOf("alpha 10.0.0")).toBeLessThan(text.indexOf("alpha 2.0.0"));
  expect(text.indexOf("alpha 2.0.0")).toBeLessThan(text.indexOf("zeta 1.0.0"));
  expect(text.match(/^alpha 2\.0\.0$/gm)).toHaveLength(1);
  expect(text).not.toContain(root);
  expect(text).not.toContain(homedir());
  expect(text).not.toContain("node_modules");
});

test("only files whose code reached an output count: an import tree-shaking dropped reaches none", async () => {
  const root = await tempFolder("licence-notices-shaken");
  await tree(root, {
    "node_modules/kept/package.json": manifest({
      name: "kept",
      version: "1.0.0",
      license: "MIT",
      type: "module",
      sideEffects: false,
    }),
    "node_modules/kept/index.js": "export const word = 'kept';\n",
    "node_modules/dropped/package.json": manifest({
      name: "dropped",
      version: "1.0.0",
      license: "GPL-3.0-only",
      type: "module",
      sideEffects: false,
    }),
    "node_modules/dropped/index.js": "export const unused = 'dropped';\n",
    // Only re-exports another package's binding, as d3 does: listed in the output with no bytes.
    "node_modules/facade/package.json": manifest({
      name: "facade",
      version: "1.0.0",
      license: "GPL-3.0-only",
      type: "module",
    }),
    "node_modules/facade/index.js": 'export { word } from "kept";\n',
    "src/entry.js": 'import "dropped";\nimport { word } from "facade";\nconsole.log(word);\n',
  });
  const result = await build({
    entryPoints: [join(root, "src/entry.js")],
    outfile: join(root, "out/entry.js"),
    absWorkingDir: root,
    bundle: true,
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  // esbuild lists the dropped package's file among what it read.
  expect(Object.keys(result.metafile.inputs)).toContain("node_modules/dropped/index.js");
  expect(result.metafile.outputs["out/entry.js"]?.inputs["node_modules/facade/index.js"]).toEqual({
    bytesInOutput: 0,
  });
  const shipped = esbuildShipped(result.metafile, root);
  expect(shipped.map(({ file }) => file)).toEqual([join(root, "out/entry.js")]);
  expect(shippedInputs(shipped).sort()).toEqual(
    [join(root, "node_modules/kept/index.js"), join(root, "src/entry.js")].sort(),
  );
});

test("what a Vite page's stylesheet @imports and url()s from packages reaches its notices, and a copyleft one fails Matter's", async () => {
  const root = await tempFolder("licence-notices-vite-styles");
  await tree(root, {
    "node_modules/style-dep/package.json": manifest({
      name: "style-dep",
      version: "1.0.0",
      license: "GPL-3.0-only",
    }),
    "node_modules/style-dep/LICENSE": "style-dep GPL text",
    "node_modules/style-dep/style.css":
      '@import "inner-dep/inner.css";\n.css-from-style-dep { background: url("image-dep/big.png"); }\n',
    "node_modules/inner-dep/package.json": manifest({
      name: "inner-dep",
      version: "1.0.0",
      license: "MIT",
    }),
    "node_modules/inner-dep/LICENSE": "inner-dep MIT text",
    "node_modules/inner-dep/inner.css":
      '.css-from-inner-dep { background: url("tiny-dep/tiny.png"); }\n',
    // Only an image, which Vite inlines into the stylesheet.
    "node_modules/tiny-dep/package.json": manifest({
      name: "tiny-dep",
      version: "1.0.0",
      license: "MIT",
    }),
    "node_modules/tiny-dep/LICENSE": "tiny-dep MIT text",
    "node_modules/tiny-dep/tiny.png": "tiny",
    "node_modules/image-dep/package.json": manifest({
      name: "image-dep",
      version: "1.0.0",
      license: "MIT",
    }),
    "node_modules/image-dep/LICENSE": "image-dep MIT text",
    "node_modules/image-dep/big.png": "x".repeat(8192),
    "page/index.html": '<script type="module" src="./main.js"></script>\n',
    "page/main.js": 'import "./own.css";\nconsole.log("page");\n',
    "page/own.css": '@import "style-dep/style.css";\n.own { color: blue; }\n',
  });
  const dist = join(root, "dist");
  const record = viteRecord();
  const built = await viteBuild({
    root: join(root, "page"),
    configFile: false,
    logLevel: "silent",
    css: { postcss: { plugins: [record.postcssPlugin] } },
    build: { outDir: dist, assetsInlineLimit: record.assetsInlineLimit },
  });
  const outputs = [built].flat().flatMap((result) => ("output" in result ? result.output : []));
  const shipped = record.shipped(outputs, dist, join(root, "page"));
  const css = outputs.find((output) => output.fileName.endsWith(".css"));
  // The packages' rules are in the page's stylesheet, the small image inlined, the large one emitted.
  const styles = css && "source" in css ? String(css.source) : "";
  expect(styles).toContain(".css-from-style-dep");
  expect(styles).toMatch(/\.css-from-inner-dep\{background:url\(data:image\/png/);
  expect(outputs.some((output) => output.fileName.endsWith(".png"))).toBe(true);
  const result = await collect(shippedInputs(shipped), [join(root, "page")]);
  expect(listed(result)).toEqual([
    "image-dep@1.0.0",
    "inner-dep@1.0.0",
    "style-dep@1.0.0",
    "tiny-dep@1.0.0",
  ]);
  await expect(writeMatterNotices(shipped, { exceptions: [], dist })).rejects.toThrow(
    /style-dep@1\.0\.0 declares licence GPL-3\.0-only/,
  );
});

test("what an esbuild stylesheet's url()s inline from another package reaches its notices", async () => {
  const root = await tempFolder("licence-notices-esbuild-styles");
  await tree(root, {
    "node_modules/style-dep/package.json": manifest({
      name: "style-dep",
      version: "1.0.0",
      license: "MIT",
    }),
    "node_modules/style-dep/style.css":
      '.from-style-dep { background: url("image-dep/tiny.png"); }\n',
    "node_modules/image-dep/package.json": manifest({
      name: "image-dep",
      version: "1.0.0",
      license: "MIT",
    }),
    "node_modules/image-dep/tiny.png": "tiny",
    "src/entry.css": '@import "style-dep/style.css";\n',
  });
  const result = await build({
    entryPoints: [join(root, "src/entry.css")],
    outfile: join(root, "out/entry.css"),
    absWorkingDir: root,
    bundle: true,
    loader: { ".png": "dataurl" },
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  // esbuild counts the inlined image as the stylesheet's bytes, not as an input of its own.
  expect(Object.keys(result.metafile.outputs["out/entry.css"]?.inputs ?? {})).not.toContain(
    "node_modules/image-dep/tiny.png",
  );
  expect(shippedInputs(esbuildShipped(result.metafile, root)).sort()).toEqual(
    [
      join(root, "node_modules/image-dep/tiny.png"),
      join(root, "node_modules/style-dep/style.css"),
    ].sort(),
  );
});

test("a manifest without a version is no package, and folders saying one name and version are one entry with the files of both", async () => {
  const root = await tempFolder("licence-notices-nested");
  await tree(root, {
    // A sub-entry's manifest with a name and no version belongs to its package.
    "node_modules/outer/package.json": manifest({
      name: "outer",
      version: "1.0.0",
      license: "MIT",
    }),
    "node_modules/outer/LICENSE": "outer licence",
    "node_modules/outer/hooks/package.json": manifest({ name: "outer-hooks", main: "index.js" }),
    "node_modules/outer/hooks/index.js": "",
    // A build folder's copy of the manifest: the same package, its files and the root's together.
    "node_modules/copied/package.json": manifest({
      name: "copied",
      version: "2.0.0",
      license: "MIT",
    }),
    "node_modules/copied/LICENSE": "copied licence",
    "node_modules/copied/esm/package.json": manifest({
      name: "copied",
      version: "2.0.0",
      type: "module",
    }),
    "node_modules/copied/esm/NOTICE": "copied esm notice",
    "node_modules/copied/esm/index.js": "",
    // Two installed copies of one version, their licence files differing.
    "node_modules/twice/package.json": manifest({
      name: "twice",
      version: "3.0.0",
      license: "MIT",
    }),
    "node_modules/twice/LICENSE": "twice licence, first copy",
    "node_modules/twice/index.js": "",
    "node_modules/other/node_modules/twice/package.json": manifest({
      name: "twice",
      version: "3.0.0",
      license: "MIT",
    }),
    "node_modules/other/node_modules/twice/LICENSE": "twice licence, second copy",
    "node_modules/other/node_modules/twice/LICENSE.md": "twice licence, second copy's own file",
    "node_modules/other/node_modules/twice/index.js": "",
  });
  const result = await collect(
    [
      "node_modules/outer/hooks/index.js",
      "node_modules/copied/esm/index.js",
      "node_modules/twice/index.js",
      "node_modules/other/node_modules/twice/index.js",
    ].map((file) => join(root, file)),
    [root],
  );
  expect(result.problems).toEqual([]);
  expect(listed(result)).toEqual(["copied@2.0.0", "outer@1.0.0", "twice@3.0.0"]);
  const text = result.text ?? "";
  expect(text).toContain("--- LICENSE ---\nouter licence");
  expect(text).not.toContain("outer-hooks");
  expect(text).toContain("--- LICENSE ---\ncopied licence\n\n--- NOTICE ---\ncopied esm notice");
  expect(text).toContain(
    "--- LICENSE ---\ntwice licence, first copy\n\n--- LICENSE ---\ntwice licence, second copy\n\n--- LICENSE.md ---\ntwice licence, second copy's own file",
  );
});

/** A package under `root` with a licence text, and its entry file. */
async function licensed(root: string, name: string, version: string, license?: unknown) {
  const at = join(root, "packages", `${name}-${version}`, "node_modules", name);
  await tree(at, {
    "package.json": manifest({ name, version, ...(license === undefined ? {} : { license }) }),
    LICENSE: `${name} licence text`,
    "index.js": "",
  });
  return join(at, "index.js");
}

test("Matter's notices refuse a file in dist that no shipped bundle or copy placed", async () => {
  const root = await tempFolder("licence-notices-dropped");
  const dist = await tree(join(root, "dist"), {
    "desktop/main.cjs": "",
    "renderer/assets/index.css": "",
    "agent/agent-process.mjs": "",
    // The quarks Matter ships carry their own notices.
    "preinstalled/terminal/matter/backend.mjs": "",
    "renderer/index.html": "",
  });
  const input = await licensed(root, "ok-pkg", "1.0.0", "MIT");
  const shipped = [
    { file: join(dist, "desktop/main.cjs"), inputs: [input] },
    { file: join(dist, "renderer/assets/index.css"), inputs: [] },
    { file: join(dist, "agent/agent-process.mjs"), inputs: [] },
    { file: join(dist, "renderer/index.html"), inputs: [] },
  ];
  const options = { exceptions: [], dist };
  // As if one bundle were dropped from what reaches the notices.
  await expect(
    writeMatterNotices(
      shipped.filter(({ file }) => !file.endsWith("agent-process.mjs")),
      options,
    ),
  ).rejects.toThrow(/never reached the licence notices: agent[/\\]agent-process\.mjs$/);
  const written = await writeMatterNotices(shipped, options);
  expect(listed(written)).toEqual(["ok-pkg@1.0.0"]);
  expect(await readFile(join(dist, "THIRD-PARTY-NOTICES.txt"), "utf8")).toContain(
    "ok-pkg licence text",
  );
});

test("Matter's notices enforce the allow list, licence texts, pinned exact-version exceptions, and unused exceptions", async () => {
  const root = await tempFolder("licence-notices-matter");
  const dist = await tree(join(root, "dist"), { "bundle.js": "" });
  const shippedFrom = (...inputs: string[]) => [{ file: join(dist, "bundle.js"), inputs }];
  const copyleft = await licensed(root, "strict-pkg", "1.0.0", "GPL-3.0-only");
  const unreadable = await licensed(root, "weird-pkg", "1.0.0", "MIT WITH Custom-Exception");
  const missing = await licensed(root, "unlabelled-pkg", "1.0.0");
  const textless = join(root, "textless/index.js");
  await tree(join(root, "textless"), {
    "package.json": manifest({ name: "textless", version: "1.0.0", license: "MIT" }),
    "index.js": "",
  });

  await expect(
    writeMatterNotices(shippedFrom(copyleft, unreadable, missing, textless), {
      exceptions: [],
      dist,
    }),
  ).rejects.toThrow(
    /strict-pkg@1\.0\.0[\s\S]*textless@1\.0\.0 ships no licence text[\s\S]*unlabelled-pkg@1\.0\.0[\s\S]*weird-pkg@1\.0\.0 has an unreadable/,
  );

  const pinned = [
    {
      name: "strict-pkg",
      version: "1.0.0",
      licence: "EPL-2.0",
      source: "https://example.invalid/strict-pkg.git",
      reason: "Pinned test exception.",
    },
  ];
  const written = await writeMatterNotices(shippedFrom(copyleft), { exceptions: pinned, dist });
  expect(written.problems).toEqual([]);
  const text = await readFile(join(dist, "THIRD-PARTY-NOTICES.txt"), "utf8");
  expect(text).toContain(
    "strict-pkg 1.0.0\nDeclared licence: GPL-3.0-only\nTaken under: EPL-2.0\nSource: https://example.invalid/strict-pkg.git",
  );
  expect(text).toContain("strict-pkg licence text");

  // A version bump fails the build again.
  const bumped = await licensed(root, "strict-pkg", "1.0.1", "GPL-3.0-only");
  await expect(
    writeMatterNotices(shippedFrom(bumped), { exceptions: pinned, dist }),
  ).rejects.toThrow(/strict-pkg@1\.0\.1[\s\S]*Unused licence exception: strict-pkg@1\.0\.0/);

  // An exception matching no bundled package fails, so the list cannot rot.
  const allowed = await licensed(root, "ok-pkg", "1.0.0", "MIT");
  await expect(
    writeMatterNotices(shippedFrom(allowed), { exceptions: pinned, dist }),
  ).rejects.toThrow(/Unused licence exception: strict-pkg@1\.0\.0/);
});

test("the package check refuses a packaged app whose notices are missing or empty", async () => {
  const files = await tempFolder("licence-notices-packaged");
  await expect(checkMatterNotices(files)).rejects.toThrow(
    "dist/THIRD-PARTY-NOTICES.txt is missing from the packaged app",
  );
  await tree(files, { "dist/THIRD-PARTY-NOTICES.txt": " \n\n" });
  await expect(checkMatterNotices(files)).rejects.toThrow(
    "dist/THIRD-PARTY-NOTICES.txt is empty in the packaged app",
  );
  await tree(files, { "dist/THIRD-PARTY-NOTICES.txt": "Third-party notices\n" });
  await expect(checkMatterNotices(files)).resolves.toBeUndefined();
});
