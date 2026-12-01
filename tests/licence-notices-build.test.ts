import { execFile, execFileSync } from "node:child_process";
import { access, cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { writeMatterNotices } from "../scripts/build-steps.mjs";
import { packageHash, readManifest } from "../src/home/registry.ts";
import { fillKit } from "../src/sdk/build/fill-kit.ts";
import { linkKit } from "../src/sdk/build/links.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { buildEnvironment, KIT_COMMAND } from "./host-fixture.ts";
import { sourceOnly, tempFolder } from "./temp-folder.ts";

const execute = promisify(execFile);

/** Copies the greeter fixture into a fresh folder linked against the test kit. */
async function fixtureQuark(label: string) {
  const root = await tempFolder(label);
  const folder = join(root, "quark");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true, filter: sourceOnly });
  await Effect.runPromise(fillKit(folder));
  await Effect.runPromise(linkKit(folder, buildEnvironment.packages));
  return { root, folder };
}

/** Installs a real package folder directly under the quark's `node_modules/`. */
async function addNodeModule(
  folder: string,
  name: string,
  opts: {
    version: string;
    license?: string;
    licenceText?: string;
    noticeText?: string;
    source: string;
    types: string;
  },
) {
  const dir = join(folder, "node_modules", name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name,
      version: opts.version,
      ...(opts.license === undefined ? {} : { license: opts.license }),
      type: "module",
      main: "index.js",
      types: "index.d.ts",
    }),
  );
  await writeFile(join(dir, "index.js"), opts.source);
  await writeFile(join(dir, "index.d.ts"), opts.types);
  if (opts.licenceText !== undefined) await writeFile(join(dir, "LICENSE"), opts.licenceText);
  if (opts.noticeText !== undefined) await writeFile(join(dir, "NOTICE"), opts.noticeText);
  return dir;
}

test("a quark bundling a real dependency gets deterministic notices excluding type-only imports, and passes package checks", async () => {
  const { root, folder } = await fixtureQuark("notices-bundled");
  await addNodeModule(folder, "tiny-greeting", {
    version: "1.2.3",
    license: "MIT",
    licenceText: "MIT License\n\nCopyright (c) Example Author\n",
    noticeText: "Included notice for tiny-greeting.\n",
    source: 'export const word = "Hello from bundled";\n',
    types: "export declare const word: string;\n",
  });
  await addNodeModule(folder, "types-only-dep", {
    version: "9.9.9",
    license: "MIT",
    licenceText: "Should never appear in notices\n",
    source: 'export const unused = "never bundled";\n',
    types: "export interface UnusedShape { readonly tag: string; }\n",
  });
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({
      dependencies: { "tiny-greeting": "1.2.3", "types-only-dep": "9.9.9" },
    }),
  );
  const backend = join(folder, "src", "index.ts");
  const original = await readFile(backend, "utf8");
  await writeFile(
    backend,
    `import { word } from "tiny-greeting";\nimport type { UnusedShape } from "types-only-dep";\nconst _check: UnusedShape = { tag: word };\nvoid _check;\n${original.replace('greeting: "Hello"', "greeting: word")}`,
  );

  const firstOut = join(root, "out-1");
  const secondOut = join(root, "out-2");
  const first = await Effect.runPromise(buildQuarkPackage({ directory: folder, output: firstOut }));
  const second = await Effect.runPromise(
    buildQuarkPackage({ directory: folder, output: secondOut }),
  );

  expect(first.warnings).toEqual([]);
  expect(second.warnings).toEqual([]);

  const firstBytes = await readFile(join(firstOut, QUARK_PACKAGE.notices));
  const secondBytes = await readFile(join(secondOut, QUARK_PACKAGE.notices));
  expect(firstBytes.equals(secondBytes)).toBe(true);

  const text = firstBytes.toString("utf8");
  expect(text).toContain("tiny-greeting 1.2.3\nDeclared licence: MIT\nTaken under: MIT");
  expect(text).toContain("--- LICENSE ---\nMIT License\n\nCopyright (c) Example Author");
  expect(text).toContain("--- NOTICE ---\nIncluded notice for tiny-greeting.");
  // Nothing of the machine it was built on.
  expect(text).not.toContain(root);
  expect(text).not.toContain(homedir());
  expect(text).not.toContain("types-only-dep");
  expect(text).not.toContain("Should never appear in notices");

  // Built package passes Matter's manifest and package hash checks.
  const manifest = await Effect.runPromise(readManifest(firstOut));
  expect(manifest.id).toBe("greeter");
  expect(await Effect.runPromise(packageHash(firstOut))).toBe(
    await Effect.runPromise(packageHash(secondOut)),
  );
});

test("a quark with no bundled third-party dependencies gets no notices file", async () => {
  const { root, folder } = await fixtureQuark("notices-empty");
  const out = join(root, "out");
  const built = await Effect.runPromise(buildQuarkPackage({ directory: folder, output: out }));
  expect(built.warnings).toEqual([]);
  await expect(access(join(out, QUARK_PACKAGE.notices))).rejects.toMatchObject({ code: "ENOENT" });
});

test("a disallowed licence warns on stderr for matter-quark build without failing, and fails Matter's check", async () => {
  const { root, folder } = await fixtureQuark("notices-disallowed");
  const pkgDir = await addNodeModule(folder, "copyleft-helper", {
    version: "0.4.0",
    license: "GPL-3.0-only",
    licenceText: "GNU GENERAL PUBLIC LICENSE Version 3\n",
    source: 'export const word = "Copyleft hello";\n',
    types: "export declare const word: string;\n",
  });
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ dependencies: { "copyleft-helper": "0.4.0" } }),
  );
  await writeFile(
    join(folder, "package-lock.json"),
    JSON.stringify({ name: "greeter", lockfileVersion: 3, packages: {} }),
  );
  const backend = join(folder, "src", "index.ts");
  const original = await readFile(backend, "utf8");
  await writeFile(
    backend,
    `import { word } from "copyleft-helper";\n${original.replace('greeting: "Hello"', "greeting: word")}`,
  );

  // Quark CLI build succeeds and warns on stderr naming the package.
  const out = join(root, "dist-cli");
  const { stdout, stderr } = await execute(process.execPath, [
    KIT_COMMAND,
    "build",
    folder,
    "--out",
    out,
  ]);
  expect(stdout).toContain("Built Greeter");
  expect(stderr).toContain("copyleft-helper@0.4.0");
  expect(stderr).toContain("GPL-3.0-only");
  const notices = await readFile(join(out, QUARK_PACKAGE.notices), "utf8");
  expect(notices).toContain("copyleft-helper 0.4.0");
  expect(notices).toContain("GNU GENERAL PUBLIC LICENSE Version 3");

  // Matter's own check fails naming the same package.
  const dist = join(root, "matter-dist");
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, "bundle.js"), "");
  await expect(
    writeMatterNotices([{ file: join(dist, "bundle.js"), inputs: [join(pkgDir, "index.js")] }], {
      exceptions: [],
      dist,
    }),
  ).rejects.toThrow(/copyleft-helper@0\.4\.0/);
});

test("a quark's notices follow what reached its bundles: a file: link listed, a dropped import and a carried package not", async () => {
  const root = await tempFolder("notices-linked");
  const folder = join(root, "quark");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true, filter: sourceOnly });
  await Effect.runPromise(fillKit(folder));
  const vendor = async (
    name: string,
    fields: Record<string, unknown>,
    files: Record<string, string>,
  ) => {
    const dir = join(folder, "vendor", name);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ name, version: "1.0.0", main: "index.js", ...fields }),
    );
    for (const [file, text] of Object.entries(files)) await writeFile(join(dir, file), text);
  };
  // Reached through npm's link to its real folder, outside any node_modules.
  await vendor(
    "local-helper",
    { license: "MIT" },
    {
      "index.js": 'exports.word = "Hello from the local helper";',
      "index.d.ts": "export declare const word: string;",
      LICENSE: "Local helper licence text",
    },
  );
  // Imported, but tree-shaking drops it: it reaches no output.
  await vendor(
    "shaken-gpl",
    { license: "GPL-3.0-only", sideEffects: false },
    {
      "index.js": 'exports.unused = "never shipped";',
      "index.d.ts": "export declare const unused: string;",
      LICENSE: "GPL text that must not appear",
    },
  );
  // Loads a compiled addon, so it is carried whole beside the bundle with its own licence.
  await vendor(
    "native-thing",
    { license: "MIT" },
    {
      "index.js": 'exports.mark = "native";',
      "index.d.ts": "export declare const mark: string;",
      "native-thing.node": "",
      LICENSE: "Native thing licence text",
    },
  );
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({
      dependencies: {
        "local-helper": "file:vendor/local-helper",
        "native-thing": "file:vendor/native-thing",
        "shaken-gpl": "file:vendor/shaken-gpl",
      },
    }),
  );
  const [npm, args, options] = commandLine("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  execFileSync(npm, args, { ...options, cwd: folder, stdio: "pipe" });
  await Effect.runPromise(linkKit(folder, buildEnvironment.packages));
  const backend = join(folder, "src", "index.ts");
  await writeFile(
    backend,
    `import "shaken-gpl";\nimport { word } from "local-helper";\nimport { mark } from "native-thing";\nvoid mark;\n${(await readFile(backend, "utf8")).replace('greeting: "Hello"', "greeting: word")}`,
  );

  const out = join(root, "out");
  const built = await Effect.runPromise(buildQuarkPackage({ directory: folder, output: out }));
  expect(built.warnings).toEqual([]);
  const notices = await readFile(join(out, QUARK_PACKAGE.notices), "utf8");
  expect(notices).toContain("local-helper 1.0.0\nDeclared licence: MIT\nTaken under: MIT");
  expect(notices).toContain("Local helper licence text");
  expect(notices).not.toContain("shaken-gpl");
  // Carried whole with its own licence, and not listed a second time.
  expect(await readdir(join(out, "node_modules"))).toContain("native-thing");
  expect(await readFile(join(out, "node_modules", "native-thing", "LICENSE"), "utf8")).toBe(
    "Native thing licence text",
  );
  expect(notices).not.toContain("native-thing");
  expect(notices).not.toContain("Native thing licence text");
});

test("a quark window's stylesheet importing a package's CSS lists that package, and a copyleft one warns", async () => {
  const { root, folder } = await fixtureQuark("notices-styles");
  const styled = join(folder, "node_modules", "styled-dep");
  await mkdir(styled, { recursive: true });
  await writeFile(
    join(styled, "package.json"),
    JSON.stringify({ name: "styled-dep", version: "2.0.0", license: "GPL-3.0-only" }),
  );
  await writeFile(join(styled, "LICENSE"), "styled-dep GPL text");
  await writeFile(join(styled, "style.css"), ".css-from-styled-dep { margin: 0; }\n");
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ dependencies: { "styled-dep": "2.0.0" } }),
  );
  await writeFile(
    join(folder, "package-lock.json"),
    JSON.stringify({ name: "greeter", lockfileVersion: 3, packages: {} }),
  );
  const styles = join(folder, "ui", "styles.css");
  await writeFile(styles, `@import "styled-dep/style.css";\n${await readFile(styles, "utf8")}`);

  const out = join(root, "out");
  const built = await Effect.runPromise(buildQuarkPackage({ directory: folder, output: out }));
  expect(await readFile(join(out, QUARK_PACKAGE.styles), "utf8")).toContain("css-from-styled-dep");
  expect(built.warnings).toEqual([
    "styled-dep@2.0.0 declares licence GPL-3.0-only, which is not in the allow list",
  ]);
  const notices = await readFile(join(out, QUARK_PACKAGE.notices), "utf8");
  expect(notices).toContain("styled-dep 2.0.0\nDeclared licence: GPL-3.0-only");
  expect(notices).toContain("--- LICENSE ---\nstyled-dep GPL text");
});
