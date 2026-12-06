import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import { fillKit } from "../src/sdk/build/fill-kit.ts";
import { linkKit } from "../src/sdk/build/links.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { buildEnvironment, testHost } from "./host-fixture.ts";
import { installerOn } from "./installer-services.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

/** Each package's source, its package.json fields, and whether it holds a
 * compiled addon, which marks it native. */
type Packages = Record<string, { source: string; addon?: true } & Record<string, unknown>>;

/** The greeter quark, greeting with `salutation`'s word, with `packages` written
 * under `vendor/` and its own `dependencies`, installed through Matter. */
async function installGreeter(
  vendor: string,
  packages: Packages,
  dependencies: Record<string, string>,
  /** Fields for the quark's package.json and quark.json. */
  fields: {
    allowScripts?: Record<string, boolean>;
    bundleExternals?: string[];
    files?: string[];
  } = {},
  /** Writes more of the source before it installs. */
  prepare?: (folder: string) => Promise<void>,
) {
  const root = await tempFolder("carried-packages");
  const folder = join(root, "source");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true });
  await Effect.runPromise(fillKit(folder));
  for (const [name, { source, addon, ...fields }] of Object.entries(packages)) {
    const at = join(folder, vendor, name);
    await mkdir(at, { recursive: true });
    if (addon) await writeFile(join(at, `${name}.node`), "");
    await writeFile(
      join(at, "package.json"),
      JSON.stringify({ name, version: "1.0.0", main: "index.js", ...fields }),
    );
    await writeFile(join(at, "index.js"), source);
    await writeFile(join(at, "index.d.ts"), "export declare const greeting: string;");
  }
  const { bundleExternals, files, ...own } = fields;
  await writeFile(join(folder, "package.json"), JSON.stringify({ dependencies, ...own }));
  const manifestFile = join(folder, "quark.json");
  await writeFile(
    manifestFile,
    JSON.stringify({
      ...JSON.parse(await readFile(manifestFile, "utf8")),
      ...(bundleExternals ? { bundleExternals } : {}),
      ...(files ? { files } : {}),
    }),
  );
  await prepare?.(folder);
  const backend = join(folder, "src/index.ts");
  await writeFile(
    backend,
    `import { greeting } from "salutation";\n${(await readFile(backend, "utf8")).replace('greeting: "Hello"', "greeting")}`,
  );
  const [npm, args, options] = commandLine("npm", [
    "install",
    "--package-lock-only",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  execFileSync(npm, args, { ...options, cwd: folder, stdio: "pipe" });
  const home = join(root, "home");
  const installer = installerOn({
    ...buildEnvironment,
    home,
    installed: () => loadInstalledQuarks(home),
  });
  onTestFinished(() => installer.leave());
  await installer.installFolder(folder, { by: "person" });
  const installed = await loadInstalledQuarks(home);
  const quark = installed[0];
  if (!quark) throw new Error("No installed quark");
  return { folder, home, installed, quark };
}

const word = { source: 'exports.greeting = "Hello from the dependency";' };

test("one external in vendor/deep carries its dependency, leaves unrelated production packages, and runs without its source", async () => {
  const vendor = "vendor/deep";
  const { folder, home, installed, quark } = await installGreeter(
    vendor,
    {
      salutation: {
        dependencies: { word: "file:../word" },
        source: 'exports.greeting = require("word").greeting;',
        addon: true,
      },
      word,
      unrelated: { source: "exports.unused = true;" },
    },
    { salutation: `file:${vendor}/salutation`, unrelated: `file:${vendor}/unrelated` },
  );
  expect((await readdir(join(quark.directory, "node_modules"))).sort()).toEqual([
    "salutation",
    "word",
  ]);
  await rm(folder, { recursive: true });
  const host = testHost(installed, home);
  onTestFinished(() => host.dispose());
  await host.start();
  expect(host.state.quarks[0], host.state.quarks[0]?.error).toMatchObject({ status: "ready" });
  expect(
    await callNow(host, "greeter", {
      service: "greeter.greeter",
      member: "greet",
      input: { name: "Ada" },
    }),
  ).toBe("Hello from the dependency, Ada!");
});

test("a plain package listed in bundleExternals is carried whole from disk, a file added after install included; unlisted, it is bundled", async () => {
  const reading = {
    salutation: {
      scripts: { postinstall: "node add.js" },
      source:
        'exports.greeting = require("node:fs").readFileSync(require("node:path").join(__dirname, "added.txt"), "utf8");',
    },
  };
  const addsItsFile = async (folder: string) =>
    writeFile(
      join(folder, "vendor/salutation/add.js"),
      'require("node:fs").writeFileSync("added.txt", "Hello from a file it added");\n',
    );
  const { home, installed, quark } = await installGreeter(
    "vendor",
    reading,
    { salutation: "file:vendor/salutation" },
    { allowScripts: { "file:../vendor/salutation": true }, bundleExternals: ["salutation"] },
    addsItsFile,
  );
  expect(await readFile(join(quark.directory, "node_modules/salutation/added.txt"), "utf8")).toBe(
    "Hello from a file it added",
  );
  const host = testHost(installed, home);
  onTestFinished(() => host.dispose());
  await host.start();
  await expect(
    callNow(host, "greeter", {
      service: "greeter.greeter",
      member: "greet",
      input: { name: "Ada" },
    }),
  ).resolves.toBe("Hello from a file it added, Ada!");

  const unlisted = await installGreeter(
    "vendor",
    { salutation: word },
    { salutation: "file:vendor/salutation" },
  );
  await expect(readdir(join(unlisted.quark.directory, "node_modules"))).rejects.toThrow();
  expect(await readFile(join(unlisted.quark.directory, "matter/backend.mjs"), "utf8")).toContain(
    "Hello from the dependency",
  );
});

test("bundleExternals names only the quark's own dependencies", async () => {
  await expect(
    installGreeter(
      "vendor",
      { salutation: word },
      { salutation: "file:vendor/salutation" },
      { bundleExternals: ["absent"] },
    ),
  ).rejects.toMatchObject({ detail: { report: expect.stringContaining("absent") } });
});

test("a bundle that reaches an addon through an optional dependency is refused, until bundleExternals lists its parent", async () => {
  const packages = {
    salutation: {
      optionalDependencies: { word: "file:../word" },
      source: 'exports.greeting = require("word").greeting;',
    },
    word: {
      source: 'try { require("./word.node"); } catch {}\nexports.greeting = "Hello";',
      addon: true as const,
    },
  };
  const dependencies = { salutation: "file:vendor/salutation" };
  await expect(installGreeter("vendor", packages, dependencies)).rejects.toMatchObject({
    code: "QUARK_ADDON_BUNDLED",
    agentGuidance: expect.stringContaining("bundleExternals"),
  });
  const { quark } = await installGreeter("vendor", packages, dependencies, {
    bundleExternals: ["salutation"],
  });
  expect((await readdir(join(quark.directory, "node_modules"))).sort()).toEqual([
    "salutation",
    "word",
  ]);
});

test("installing from a folder carries files listed under node_modules, and still refuses links outside the folder or package", async () => {
  const outside = await tempFolder("carried-files-outside");
  const secret = join(outside, "secret.txt");
  await writeFile(secret, "do not copy");

  const { quark } = await installGreeter(
    "vendor",
    { salutation: word, "@demo/assets": { source: "exports.ok = true;" } },
    { salutation: "file:vendor/salutation", "@demo/assets": "file:vendor/@demo/assets" },
    {
      files: [
        "node_modules/salutation/dist/worker.wasm",
        "node_modules/@demo/assets/data/font.bin",
      ],
    },
    async (folder) => {
      await mkdir(join(folder, "vendor/salutation/dist"), { recursive: true });
      await writeFile(join(folder, "vendor/salutation/dist/worker.wasm"), "wasm-bytes");
      await mkdir(join(folder, "vendor/@demo/assets/data"), { recursive: true });
      await writeFile(join(folder, "vendor/@demo/assets/data/font.bin"), "font-bytes");
    },
  );
  expect(await readFile(join(quark.directory, "matter/files/worker.wasm"), "utf8")).toBe(
    "wasm-bytes",
  );
  expect(await readFile(join(quark.directory, "matter/files/font.bin"), "utf8")).toBe("font-bytes");

  // A link inside the quark's folder pointing outside is still refused.
  await expect(
    installGreeter(
      "vendor",
      { salutation: word },
      { salutation: "file:vendor/salutation" },
      { files: ["escape.txt"] },
      async (folder) => {
        await symlink(secret, join(folder, "escape.txt"));
      },
    ),
  ).rejects.toMatchObject({
    detail: { report: expect.stringContaining("it is outside the quark's folder") },
  });

  // A link inside a node_modules package pointing outside that package is still refused.
  await expect(
    installGreeter(
      "vendor",
      { salutation: word },
      { salutation: "file:vendor/salutation" },
      { files: ["node_modules/salutation/escape.txt"] },
      async (folder) => {
        await symlink(secret, join(folder, "vendor/salutation/escape.txt"));
      },
    ),
  ).rejects.toMatchObject({
    detail: { report: expect.stringContaining("it is outside the quark's folder") },
  });
});

test.each([
  { name: "unscoped", pkg: "assets", file: "node_modules/assets/secret.txt" },
  { name: "scoped", pkg: "@demo/assets", file: "node_modules/@demo/assets/secret.txt" },
])(
  "a $name node_modules package linked to a sibling folder is refused by plain build and folder install",
  async ({ pkg, file }) => {
    const root = await tempFolder("carried-sibling-pkg");
    const sibling = join(root, "sibling-assets");
    await mkdir(sibling, { recursive: true });
    await writeFile(join(sibling, "secret.txt"), "sibling-bytes");

    const folder = join(root, "source");
    await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true });
    await Effect.runPromise(fillKit(folder));
    const manifestFile = join(folder, "quark.json");
    await writeFile(
      manifestFile,
      JSON.stringify({ ...JSON.parse(await readFile(manifestFile, "utf8")), files: [file] }),
    );
    await Effect.runPromise(linkKit(folder, buildEnvironment.packages));
    const linkAt = join(folder, "node_modules", pkg);
    await mkdir(join(linkAt, ".."), { recursive: true });
    await symlink(sibling, linkAt, process.platform === "win32" ? "junction" : "dir");

    // Plain build refuses it: the package's real path is outside the quark's folder.
    await expect(
      Effect.runPromise(
        buildQuarkPackage({ directory: folder, output: join(root, "dist"), typeCheck: false }),
      ),
    ).rejects.toThrow("it is outside the quark's folder");

    // Folder install also refuses it: the package's real path is outside the original source folder too.
    const home = join(root, "home");
    const installer = installerOn({
      ...buildEnvironment,
      home,
      installed: () => loadInstalledQuarks(home),
    });
    onTestFinished(() => installer.leave());
    await expect(installer.installFolder(folder, { by: "person" })).rejects.toMatchObject({
      detail: { report: expect.stringContaining("it is outside the quark's folder") },
    });
  },
);

test("packages kept out of the bundle travel with each version they need, shared ones once", async () => {
  const root = await tempFolder("carried-diamond");
  const folder = join(root, "source");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true });
  await Effect.runPromise(fillKit(folder));
  const vendor = join(folder, "vendor");
  const write = async (name: string, files: Record<string, string>) => {
    await mkdir(join(vendor, name), { recursive: true });
    for (const [file, text] of Object.entries(files))
      await writeFile(join(vendor, name, file), text);
  };
  // greeting-word 1 for salutation and 2 for the quark; one lexicon for both.
  await write("lexicon", {
    "package.json": JSON.stringify({ name: "lexicon", version: "1.0.0", main: "index.js" }),
    "index.js": "exports.shared = {};\n",
    // A compiled addon: what depends on lexicon stays out of the bundle with it.
    "lexicon.node": "",
  });
  const wordPkg = (version: string, text: string) => ({
    "package.json": JSON.stringify({
      name: "greeting-word",
      version,
      main: "index.js",
      dependencies: { lexicon: "file:../lexicon" },
    }),
    "index.js": `exports.word = ${JSON.stringify(text)};\nexports.lexicon = require("lexicon").shared;\n`,
    "index.d.ts": "export declare const word: string;\nexport declare const lexicon: object;\n",
  });
  await write("greeting-word-1", wordPkg("1.0.0", "Bonjour"));
  await write("greeting-word-2", wordPkg("2.0.0", "Hello"));
  await write("salutation", {
    "package.json": JSON.stringify({
      name: "salutation",
      version: "1.0.0",
      main: "index.js",
      dependencies: { "greeting-word": "file:../greeting-word-1", lexicon: "file:../lexicon" },
    }),
    "index.js":
      'exports.word = require("greeting-word").word;\nexports.lexicon = require("lexicon").shared;\n',
    "index.d.ts": "export declare const word: string;\nexport declare const lexicon: object;\n",
  });
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({
      dependencies: {
        salutation: "file:./vendor/salutation",
        "greeting-word": "file:./vendor/greeting-word-2",
      },
    }),
  );
  const backend = join(folder, "src/index.ts");
  await writeFile(
    backend,
    `import { lexicon, word } from "salutation";\nimport { lexicon as ownLexicon, word as own } from "greeting-word";\n${(await readFile(backend, "utf8")).replace('greeting: "Hello"', 'greeting: word + " (" + own + ")" + (lexicon === ownLexicon ? "" : " twice")')}`,
  );
  const [npm, args, options] = commandLine("npm", [
    "install",
    "--package-lock-only",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  execFileSync(npm, args, { ...options, cwd: folder, stdio: "pipe" });
  const home = join(root, "home");
  const installer = installerOn({
    ...buildEnvironment,
    home,
    installed: () => loadInstalledQuarks(home),
  });
  onTestFinished(() => installer.leave());
  await installer.installFolder(folder, { by: "person" });
  await rm(folder, { recursive: true });
  const host = testHost(await loadInstalledQuarks(home), home);
  onTestFinished(() => host.dispose());
  await host.start();
  expect(
    await callNow(host, "greeter", {
      service: "greeter.greeter",
      member: "greet",
      input: { name: "Ada" },
    }),
  ).toBe("Bonjour (Hello), Ada!");
});

test("an installed backend resolves its carried packages from its own file URL, with its source gone", async () => {
  const root = await tempFolder("import-meta");
  const source = join(root, "source");
  await mkdir(join(source, "src"), { recursive: true });
  await Effect.runPromise(linkKit(source, resolve("node_modules")));
  await writeFile(
    join(source, "quark.json"),
    JSON.stringify({
      id: "meta",
      title: "Meta",
      version: "1.0.0",
      kit: "2026.11.29.21",
      description: "URL fixture",
    }),
  );
  await writeFile(
    join(source, "src/index.ts"),
    `import { createRequire } from "node:module";
import { defineService } from "@matter/sdk";
import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
const service = defineService("workspace", { read: { input: {}, output: Schema.Struct({ url: Schema.String, answer: Schema.Finite }) } });
export default defineQuark({
  services: [service],
  start: Effect.succeed([
    implement(service, {
      read: () => Effect.sync(() => ({
        url: import.meta.url,
        answer: createRequire(import.meta.url)("url-probe"),
      })),
    }),
  ]),
});
`,
  );
  // A carried package resolves beside the backend, wherever it is installed.
  const built = join(root, "package");
  await mkdir(join(built, "node_modules/url-probe"), { recursive: true });
  await writeFile(join(built, "node_modules/url-probe/index.js"), "module.exports = 73;");
  await Effect.runPromise(buildQuarkPackage({ directory: source, output: built }));
  const home = join(root, "home #é");
  await installQuark(home, built, { source: { kind: "folder", path: source } });
  await rm(source, { recursive: true });
  await rm(built, { recursive: true });
  const installed = await loadInstalledQuarks(home);
  const [quark] = installed;
  if (!quark) throw new Error("No installed quark");
  const host = testHost(installed, home);
  onTestFinished(() => host.dispose());
  await host.start();
  expect(host.state.quarks[0], host.state.quarks[0]?.error).toMatchObject({ status: "ready" });
  await expect(
    callNow(host, "meta", { service: "meta.workspace", member: "read", input: {} }),
  ).resolves.toEqual({
    url: pathToFileURL(await realpath(join(quark.directory, QUARK_PACKAGE.backend.entry))).href,
    answer: 73,
  });
});
