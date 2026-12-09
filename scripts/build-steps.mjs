// The build, one step per output, so `pnpm dev` rebuilds only what an edit touched.
// Each step resolves to `inputs`, the absolute paths of the source files it
// read, and `shipped`, each file it wrote into dist/ with the files whose code
// is in it, which the notices are made from.
import { randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import { build } from "esbuild";
import { build as viteBuild } from "vite";
import { prepareKit } from "../src/installer/kit.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { HOST_ENTRIES } from "../src/quark-host/entries.ts";
import { buildHostEffect, hostEffectImports } from "../src/quark-host/host-effect.ts";
import { isGenerated } from "../src/sdk/build/generated.ts";
import {
  collectLicenceNotices,
  esbuildShipped,
  metafileInputs,
  shippedInputs,
} from "../src/sdk/build/licence-notices.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { isShared, vendorEntries, vendorName, vendorSource } from "../src/sdk/react-modules.ts";
import { desktopContract } from "./desktop-contract.ts";
import { buildKitCli, buildTesting, buildUi, packKit } from "./kit-build.mjs";
import { KIT } from "./kit-paths.mjs";
import { packageRuntime } from "./package-runtime.ts";
import { throwawayKeys } from "./release-files.ts";
import { viteRecord } from "./vite-licence-notices.ts";

export const root = resolve(import.meta.dirname, "..");
/** What packages share with this Matter at run time, resolved once for the
 * process: main and the quarks it ships preinstalled must record the same,
 * however often `pnpm dev` builds them again. */
let resolvedRuntime;
const runtime = () => (resolvedRuntime ??= packageRuntime(root));
const at = (...parts) => join(root, ...parts);
const NOTICES = "THIRD-PARTY-NOTICES.txt";
const MATTER_NOTICES_FILE = `dist/${NOTICES}`;
/** Licence texts for packages that ship none, by `suppliedFile` name: each
 * file's first line says where its text was taken from. The app carries the
 * folder, as THIRD-PARTY-NOTICES.md points into it. */
const SUPPLIED_LICENCES = "third-party-licences";

/** Pinned per-package exceptions for Matter's own build only (never read by
 * quark builds): exact name and version. A version bump fails the build again
 * until reviewed, and an entry matching no bundled package fails the build too. */
const MATTER_LICENCE_EXCEPTIONS = [
  {
    name: "elkjs",
    version: "0.12.1",
    licence: "EPL-2.0",
    source: "https://github.com/kieler/elkjs.git",
    reason:
      "Bundled unmodified through the diagram renderer's optional layout; EPL-2.0 is file-level copyleft, met by shipping its licence text and pointing to its source.",
  },
  {
    name: "khroma",
    version: "2.1.0",
    licence: "MIT",
    reason: "Its package.json declares no licence; its license file is the MIT text.",
  },
];

// esbuild names inputs and outputs relative to its working directory, the current one.
const inputsOf = (result) => metafileInputs(result.metafile);
const shippedOf = (result) => esbuildShipped(result.metafile);

/** Copies the file or folder `from` to `to` as `cp` does (`filter` as its
 * own), resolving to each file it placed with the file it came from. */
async function placed(from, to, filter = () => true) {
  await cp(from, to, { recursive: true, filter });
  if (!(await stat(from)).isDirectory()) return [{ file: to, inputs: [from] }];
  const files = [];
  for (const entry of await readdir(from, { recursive: true, withFileTypes: true })) {
    const source = join(entry.parentPath, entry.name);
    if (entry.isFile() && filter(source))
      files.push({ file: join(to, relative(from, source)), inputs: [source] });
  }
  return files;
}

const DEFAULT_STARTUP_VENDOR = [
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react-dom",
  "react-dom/client",
  "@effect/atom-react",
  "@effect/atom-react/Hooks",
  "@effect/atom-react/RegistryContext",
  "effect/Effect",
  "effect/Schema",
  "effect/Stream",
  "effect/reactivity/Atom",
  "effect/reactivity/AtomRegistry",
];

/** Discovers the exact `effect/*` and `@effect/*` specifiers statically
 * reachable from the renderer's startup chunks and `@matter/ui`. */
function startupVendorSpecifiers(uiOutputs, chunks) {
  const chunkByFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const seenChunks = new Set();
  const specifiers = new Set();
  let usesUi = false;
  const visitChunk = (fileName) => {
    if (seenChunks.has(fileName)) return;
    seenChunks.add(fileName);
    const chunk = chunkByFile.get(fileName);
    if (!chunk) return;
    for (const imp of chunk.imports) {
      if (imp === "@matter/ui" || imp === "@matter/ui/host") usesUi = true;
      else if (isShared(imp)) specifiers.add(imp);
      else visitChunk(imp);
    }
  };
  for (const entry of chunks.filter((chunk) => chunk.isEntry)) {
    visitChunk(entry.fileName);
    for (const dyn of entry.dynamicImports) visitChunk(dyn);
  }
  if (usesUi) {
    const uiEntry = Object.keys(uiOutputs).find(
      (file) => resolve(file) === at("dist/renderer/vendor/matter-ui.js"),
    );
    const seenUi = new Set();
    const visitUi = (file) => {
      if (!file || seenUi.has(file)) return;
      seenUi.add(file);
      const output = uiOutputs[file];
      if (!output) return;
      for (const edge of output.imports) {
        if (edge.kind !== "import-statement") continue;
        if (edge.external) {
          if (isShared(edge.path)) specifiers.add(edge.path);
        } else {
          visitUi(edge.path);
        }
      }
    };
    visitUi(uiEntry);
  }
  return [...specifiers];
}

/** The modules the shell shares with every quark renderer, split together.
 * Modules reachable from `startupEntries` (Effect / `@effect/atom-react` used
 * at startup) are merged into a single `effect-startup.js` chunk so cold loads
 * don't fire 130+ tiny micro-chunk HTTP requests, while non-startup Effect
 * subpaths stay lazy and share the exact same runtime instances. */
export async function buildVendor(
  outdir = at("dist/renderer/vendor"),
  startupEntries = DEFAULT_STARTUP_VENDOR,
) {
  await mkdir(at("dist/renderer"), { recursive: true });
  await mkdir(outdir, { recursive: true });
  const scratch = await mkdtemp(at("dist/renderer/vendor-src-"));
  try {
    const entries = {};
    for (const name of vendorEntries.filter((name) => !name.startsWith("@matter/ui"))) {
      const file = join(scratch, `${vendorName(name)}.js`);
      await mkdir(join(file, ".."), { recursive: true });
      await writeFile(
        file,
        name.startsWith("effect/") || name.startsWith("@effect/")
          ? `export * from ${JSON.stringify(name)};`
          : vendorSource(name, await import(name)),
      );
      entries[vendorName(name)] = file;
    }
    const startupEffectEntries = Object.fromEntries(
      startupEntries
        .filter((name) => name.startsWith("effect/") || name.startsWith("@effect/"))
        .map((name) => [vendorName(name), entries[vendorName(name)]])
        .filter(([, file]) => file !== undefined),
    );
    const startupFiles = new Set();
    if (Object.keys(startupEffectEntries).length > 0) {
      const probe = await build({
        entryPoints: startupEffectEntries,
        outdir: join(scratch, "probe"),
        bundle: true,
        splitting: true,
        format: "esm",
        platform: "browser",
        define: { "process.env.NODE_ENV": '"production"' },
        write: false,
        metafile: true,
        logLevel: "silent",
      });
      for (const file of Object.keys(probe.metafile.inputs)) {
        const abs = resolve(file);
        if (!abs.startsWith(scratch)) startupFiles.add(abs);
      }
    }
    const built = await viteBuild({
      configFile: false,
      root,
      logLevel: "silent",
      define: { "process.env.NODE_ENV": '"production"' },
      build: {
        outDir: outdir,
        emptyOutDir: false,
        minify: true,
        sourcemap: false,
        modulePreload: false,
        rolldownOptions: {
          input: entries,
          preserveEntrySignatures: "exports-only",
          output: {
            format: "esm",
            entryFileNames: "[name].js",
            chunkFileNames: "chunk-[hash].js",
            codeSplitting: {
              groups: [
                {
                  name: "effect-startup",
                  test: (id) => startupFiles.has(resolve(id.split("?")[0])),
                  priority: 20,
                },
              ],
            },
          },
        },
      },
    });
    const outputChunks = [built]
      .flat()
      .flatMap((result) => result.output)
      .filter((item) => item.type === "chunk");
    const inputs = {};
    const outputs = {};
    for (const chunk of outputChunks) {
      const outPath = relative(root, join(outdir, chunk.fileName)).split(sep).join("/");
      const chunkInputs = {};
      for (const [id, mod] of Object.entries(chunk.modules)) {
        if (!id || id.startsWith("\0")) continue;
        const clean = id.split("?")[0];
        if (!clean) continue;
        const rel = relative(root, clean).split(sep).join("/");
        if (!inputs[rel]) inputs[rel] = { bytes: mod.originalLength ?? 0, imports: [] };
        chunkInputs[rel] = { bytesInOutput: mod.renderedLength ?? 0 };
      }
      outputs[outPath] = {
        bytes: Buffer.byteLength(chunk.code),
        inputs: chunkInputs,
        imports: [
          ...chunk.imports.map((imp) => ({
            path: relative(root, join(outdir, imp)).split(sep).join("/"),
            kind: "import-statement",
            external: false,
          })),
          ...chunk.dynamicImports.map((imp) => ({
            path: relative(root, join(outdir, imp)).split(sep).join("/"),
            kind: "dynamic-import",
            external: false,
          })),
        ],
      };
    }
    return { metafile: { inputs, outputs } };
  } finally {
    await Effect.runPromise(
      removeTree(scratch).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
  }
}

/** The bootstrap imports its app after the IPC handshake; later imports stay lazy. */
function startupPreloads(html, metadata, chunks) {
  const imports = JSON.parse(html.match(/<script type="importmap">(.*?)<\/script>/s)[1]).imports;
  const imported = (name) => {
    const prefix = Object.keys(imports).find((key) => key.endsWith("/") && name.startsWith(key));
    return imports[name] ?? imports[prefix] + name.slice(prefix.length);
  };
  const vendorUrls = new Map(
    vendorEntries.map((name) => [
      at("dist/renderer/vendor", `${vendorName(name)}.js`),
      imported(name),
    ]),
  );
  const href = (file) =>
    vendorUrls.get(file) ?? `./${relative(at("dist/renderer"), file).split(sep).join("/")}`;
  const graph = new Map(
    Object.entries(metadata).map(([file, output]) => [
      href(resolve(file)),
      output.imports
        .filter((edge) => edge.kind === "import-statement")
        .map((edge) => (edge.external ? imported(edge.path) : href(resolve(edge.path)))),
    ]),
  );
  for (const chunk of chunks)
    graph.set(
      href(at("dist/renderer", chunk.fileName)),
      chunk.imports.map((name) =>
        isShared(name) ? imported(name) : href(at("dist/renderer", name)),
      ),
    );
  const startup = new Set();
  const visit = (url) => {
    if (startup.has(url)) return;
    startup.add(url);
    for (const dependency of graph.get(url)) visit(dependency);
  };
  for (const entry of chunks.filter((chunk) => chunk.isEntry))
    for (const name of [entry.fileName, ...entry.dynamicImports])
      visit(href(at("dist/renderer", name)));
  const links = [...startup]
    .sort()
    .map((url) => `<link rel="modulepreload" crossorigin href="${url}">`);
  return html.replace("</head>", `${links.join("\n")}\n</head>`);
}

/** The shell renderer and `@matter/ui`. */
export async function buildRenderer({ quiet = false } = {}) {
  const contract = await desktopContract(root);
  await rm(at("dist/renderer/vendor"), { recursive: true, force: true });
  const ui = await buildUi(at("dist/renderer/vendor/matter-ui.js"));
  const record = viteRecord();
  const outputs = [
    await viteBuild({
      logLevel: quiet ? "warn" : "info",
      define: { __MATTER_BUILD__: JSON.stringify(contract.identity) },
      css: { postcss: { plugins: [record.postcssPlugin] } },
      build: { assetsInlineLimit: record.assetsInlineLimit },
    }),
  ]
    .flat()
    .flatMap((result) => result.output);
  const index = at("dist/renderer/index.html");
  const chunks = outputs.filter((output) => output.type === "chunk");
  const vendor = await buildVendor(
    at("dist/renderer/vendor"),
    startupVendorSpecifiers(ui.metafile.outputs, chunks),
  );
  const metadata = { ...vendor.metafile.outputs, ...ui.metafile.outputs };
  await writeFile(index, startupPreloads(await readFile(index, "utf8"), metadata, chunks));
  // The page's own assets; the fonts among them carry their licences beside them.
  const assets = await placed(at("src/renderer/assets"), at("dist/renderer/assets"));
  // KaTeX's stylesheet, which the page links when an answer first shows a
  // formula, and its fonts: WOFF2 alone, the first each `@font-face` names.
  // Placed by hand, they are KaTeX's in the notices.
  const katex = at("node_modules/katex/dist");
  const katexFiles = [
    ...(await placed(join(katex, "katex.min.css"), at("dist/renderer/assets/katex/katex.min.css"))),
    ...(await placed(
      join(katex, "fonts"),
      at("dist/renderer/assets/katex/fonts"),
      (path) => !/\.(woff|ttf)$/.test(path),
    )),
  ];
  return {
    inputs: [
      ...contract.inputs,
      ...inputsOf(vendor).filter((file) => !file.startsWith(at("dist/renderer/vendor-src-"))),
      ...inputsOf(ui),
      ...chunks.flatMap((chunk) => Object.keys(chunk.modules).map((id) => id.split("?")[0])),
    ],
    shipped: [
      ...shippedOf(vendor),
      ...shippedOf(ui),
      ...record.shipped(outputs, at("dist/renderer"), at("src/renderer")),
      ...assets,
      ...katexFiles,
    ],
  };
}

export async function buildThemes() {
  return { inputs: [], shipped: await placed(at("src/themes"), at("dist/themes")) };
}

/** The server as a program of its own, run on Electron's binary as Node or
 * on Node, built into `outfile` with `define`: its packages in it, one file
 * to read in place of hundreds, as main's are. koffi, a compiled addon, is
 * required from node_modules as it runs; the CommonJS packages in it require
 * Node's own modules, so the file makes the `require` an ES module lacks. */
export const serverProgram = (outfile, define) => ({
  entryPoints: [at("src/server/server-process.ts")],
  outfile,
  bundle: true,
  format: "esm",
  platform: "node",
  banner: {
    js: 'import { createRequire as matterRequire } from "node:module";\nconst require = matterRequire(import.meta.url);',
  },
  sourcemap: true,
  metafile: true,
  define,
});

/** Electron's main process, its loader and preload script, the server's
 * program, dictation's engine, and the app's icon for a Linux launcher entry. */
export async function buildDesktop() {
  const contract = await desktopContract(root);
  const desktop = (entry, more = {}) =>
    build({
      entryPoints: [at(`src/shell/${entry}.ts`)],
      outfile: at(`dist/desktop/${entry}.cjs`),
      bundle: true,
      format: "cjs",
      platform: "node",
      external: ["electron"],
      sourcemap: true,
      metafile: true,
      ...more,
    });
  // What main and the server's program are built with, the same for both.
  const built = {
    __MATTER_BUILD__: JSON.stringify(contract.identity),
    __MATTER_RUNTIME__: JSON.stringify(await runtime()),
    // A test build's own site, for its updates and Matter's own marketplace,
    // set only as it is built and never in a release, which refuses a build
    // that has one (scripts/release.mjs).
    __MATTER_TEST_SITE__: JSON.stringify(process.env.MATTER_TEST_SITE ?? ""),
  };
  // Main's code reads `import.meta.url` as the ES module bundles do (koffi is
  // loaded from it); CommonJS has none, so it is made from the file's name.
  const main = await desktop("main", {
    // Strict mode's directive must come first, before the banner.
    banner: {
      js: '"use strict";\nconst importMetaUrl = require("node:url").pathToFileURL(__filename).href;',
    },
    define: { "import.meta.url": "importMetaUrl", ...built },
  });
  const server = await build(serverProgram(at("dist/desktop/server-process.mjs"), built));
  // Sandboxed, the preload's `require` loads only electron, and no Node module
  // or Buffer is there: built for the browser, a Node import fails the build.
  const preload = await desktop("preload", {
    platform: "browser",
    define: { __MATTER_BUILD__: JSON.stringify(contract.identity) },
  });
  // The app's `main`, which picks the code to run: the app's own main, or a
  // downloaded version's. A test build's loader trusts its throwaway keys.
  const testKeys = throwawayKeys(process.env);
  const boot = await desktop("boot", {
    define: {
      __MATTER_TEST_RELEASE_KEYS__: JSON.stringify(testKeys ? JSON.stringify(testKeys) : ""),
    },
  });
  // Dictation's engine, which main forks: its native binding loads from node_modules.
  const dictation = await build({
    entryPoints: [at("src/dictation/engine-process.ts")],
    outfile: at("dist/dictation/engine-process.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    sourcemap: true,
    metafile: true,
  });
  // What marks a test build, with the server it was built for, which a
  // release signs it for alone.
  const testSite = [];
  if (process.env.MATTER_TEST_SITE) {
    await writeFile(at("dist/test-site"), `${process.env.MATTER_TEST_SITE}\n`);
    testSite.push({ file: at("dist/test-site"), inputs: [] });
  } else await rm(at("dist/test-site"), { force: true });
  // And the keys its loader trusts, which `pnpm release` signs it against:
  // shipped in the test app beside the marker, Matter's own data with no
  // package's code in it.
  if (testKeys) {
    await writeFile(at("dist/test-release-keys.json"), `${JSON.stringify(testKeys)}\n`);
    testSite.push({ file: at("dist/test-release-keys.json"), inputs: [] });
  } else await rm(at("dist/test-release-keys.json"), { force: true });
  const icon = await placed(at("src/shell/matter.png"), at("dist/desktop/matter.png"));
  const bundles = [main, server, preload, boot, dictation];
  return {
    inputs: [...contract.inputs, ...bundles.flatMap(inputsOf), at("src/shell/matter.png")],
    shipped: [...bundles.flatMap(shippedOf), ...icon, ...testSite],
  };
}

/** A quark's process: Matter forks one from it for each quark it starts. */
export async function buildQuarkProcess() {
  const result = await build({
    entryPoints: HOST_ENTRIES.map((name) => at(`src/quark-host/${name}.ts`)),
    outdir: at("dist/quark-host"),
    outExtension: { ".js": ".mjs" },
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    plugins: [hostEffectImports()],
    sourcemap: true,
    metafile: true,
  });
  const hostEffect = await Effect.runPromise(buildHostEffect(build, at("dist/quark-host"), root));
  return {
    inputs: [...inputsOf(result), ...inputsOf(hostEffect)],
    shipped: [...shippedOf(result), ...shippedOf(hostEffect)],
  };
}

/** The agent process. */
export async function buildAgentProcess() {
  const result = await build({
    entryPoints: [at("src/agent/agent-process.ts")],
    outfile: at("dist/agent/agent-process.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    sourcemap: true,
    metafile: true,
  });
  return { inputs: inputsOf(result), shipped: shippedOf(result) };
}

/** The files in `folder`, a template the kit carries for `matter-quark new`:
 * not what a build or a test left there. */
async function templateFiles(folder) {
  const files = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (isGenerated(entry.name)) continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) files.push(...(await templateFiles(path)));
    else files.push(path);
  }
  return files;
}

/** The dev kit, and the quarks in quarks/ built with it: those Matter ships preinstalled. */
export async function buildKit() {
  const cli = await buildKitCli();
  const testing = await buildTesting();
  await packKit();
  // Node's type stripping cannot run the installer's TypeScript parameter properties.
  const tool = at("artifacts/preinstalled-build.mjs");
  const preinstalled = await build({
    entryPoints: [at("scripts/preinstalled-quarks.ts")],
    outfile: tool,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    metafile: true,
    // The packages it builds ship with this Matter: built for its runtime.
    define: { __MATTER_RUNTIME__: JSON.stringify(await runtime()) },
  });
  const { buildPreinstalledQuarks } = await import(`${pathToFileURL(tool).href}?${randomUUID()}`);
  // The kit's own home builds the quarks Matter ships, whatever home this run
  // uses: the kit command refuses a MATTER_HOME that isn't its own. Resolved,
  // as the command compares resolved paths (macOS's temp folder is a link).
  const home = await mkdtemp(join(await realpath(tmpdir()), "matter-preinstalled-kit-"));
  const selected = process.env.MATTER_HOME;
  process.env.MATTER_HOME = home;
  try {
    // A build runs once and exits: the kit is prepared here, under this
    // process's own ownership.
    const packages = await Effect.runPromise(
      prepareKit(home, KIT, process.execPath, "caller").pipe(
        Effect.provideService(
          ProcessLedger,
          ledgerOf(() => () => {}),
        ),
      ),
    );
    const quarks = await buildPreinstalledQuarks(at("quarks"), at("dist/preinstalled"), {
      packages,
      node: process.execPath,
    });
    return {
      inputs: [
        ...cli,
        ...testing.inputs,
        ...inputsOf(preinstalled),
        ...quarks,
        ...(await templateFiles(at("templates"))),
      ],
      // The kit's bundles keep their packages out (the kit carries those as
      // they are), and each quark in dist/preinstalled carries its own notices.
      shipped: [],
    };
  } finally {
    if (selected === undefined) delete process.env.MATTER_HOME;
    else process.env.MATTER_HOME = selected;
    await Effect.runPromise(
      removeTree(home).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
  }
}

/** Every file under `folder`, but the notices themselves and those of the
 * quarks in `preinstalled/`, which carry notices of their own. */
async function distFiles(folder) {
  const found = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const inside = relative(folder, path);
    if (inside.split(sep)[0] === "preinstalled" || inside === NOTICES) continue;
    if (entry.isFile()) found.push(path);
  }
  return found.sort();
}

/** Checks the third-party licences of what Matter's build wrote into `dist`
 * and writes its notices file there. Fails when a file in `dist` isn't among
 * `shipped` (a bundle or copy whose sources never reached the notices), on any package outside the allow list (and pinned exceptions),
 * any package with no licence text of its own or supplied, and any unused exception. */
export async function writeMatterNotices(
  shipped,
  {
    exceptions = MATTER_LICENCE_EXCEPTIONS,
    dist = at("dist"),
    supplied = at(SUPPLIED_LICENCES),
  } = {},
) {
  const covered = new Set(shipped.map(({ file }) => file));
  const missed = (await distFiles(dist)).filter((file) => !covered.has(file));
  if (missed.length)
    throw new Error(
      `What the build wrote here never reached the licence notices: ${missed.map((file) => relative(dist, file)).join(", ")}`,
    );
  const result = await Effect.runPromise(
    collectLicenceNotices(shippedInputs(shipped), { built: [root], exceptions, supplied }),
  );
  if (result.problems.length)
    throw new Error(
      `Bundled licence check failed:\n${result.problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  if (!result.text) throw new Error("No bundled third-party packages found for Matter's notices");
  await writeFile(join(dist, NOTICES), result.text);
  return result;
}

/** A packaged app's notices, in its folder of Matter's own files: refused
 * when missing or empty. */
export async function checkMatterNotices(files) {
  const text = await readFile(join(files, MATTER_NOTICES_FILE), "utf8").catch((error) => {
    if (error.code === "ENOENT")
      throw new Error(`${MATTER_NOTICES_FILE} is missing from the packaged app`);
    throw error;
  });
  if (!text.trim()) throw new Error(`${MATTER_NOTICES_FILE} is empty in the packaged app`);
}

/** Everything, from an empty `dist`. Resolves to each step's inputs by step
 * name: `renderer` (vendor included), `themes`, `desktop`, `quark-process`,
 * `agent` and `kit`; the notices are made from every step's shipped files. */
export async function buildAll({ quiet = false } = {}) {
  await Effect.runPromise(
    removeTree(at("dist")).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
  );
  const steps = [
    ["renderer", () => buildRenderer({ quiet })],
    ["themes", buildThemes],
    ["desktop", buildDesktop],
    ["quark-process", buildQuarkProcess],
    ["agent", buildAgentProcess],
    ["kit", buildKit],
  ];
  const inputs = new Map();
  const shipped = [];
  for (const [name, step] of steps) {
    const built = await step();
    inputs.set(name, built.inputs);
    shipped.push(...built.shipped);
  }
  await writeMatterNotices(shipped);
  return inputs;
}
