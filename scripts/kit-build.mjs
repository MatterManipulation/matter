// Matter ships one relocatable kit, made from its installed packages.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import { build } from "esbuild";
import { kitDigest, packKitArchive } from "../src/installer/kit.ts";
import { entryOf } from "../src/installer/launchers.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { HOST_ENTRIES } from "../src/quark-host/entries.ts";
import { buildHostEffect, hostEffectImports } from "../src/quark-host/host-effect.ts";
import { isGenerated } from "../src/sdk/build/generated.ts";
import { KIT_PACKAGES } from "../src/sdk/build/kit-packages.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { isShared, sharedFilter } from "../src/sdk/react-modules.ts";
import { KIT } from "./kit-paths.mjs";

/** The docs under docs/ the kit carries for quark builders and their agents:
 * files, and a folder whole. */
const KIT_DOCS = ["quark-contract.md", "building-quarks.md", "architecture.md", "architecture"];

const root = resolve(import.meta.dirname, "..");
const KIT_CLI = join(root, "src", "sdk", "dist", "matter-quark.mjs");

/** Builds the command and declaration reader; their packages resolve from wherever
 * @matter/sdk is installed. Resolves to the source files it read. */
export async function buildKitCli(outfile = KIT_CLI) {
  const inputs = [];
  for (const [entry, target] of [
    ["cli", outfile],
    ["matter-cli", join(dirname(outfile), "matter.mjs")],
    ["declaration-reader", join(dirname(outfile), "declaration-reader.mjs")],
  ]) {
    const result = await build({
      entryPoints: [join(root, "src", "sdk", "build", `${entry}.ts`)],
      outfile: target,
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
      banner: { js: "#!/usr/bin/env node" },
      metafile: true,
      logLevel: "silent",
    });
    // Each is run as a command (its shebang), and the kit's digest counts
    // whether it can be: esbuild keeps a replaced file's mode, which pnpm
    // install sets only on one built before it ran.
    await chmod(target, 0o755);
    inputs.push(
      ...Object.keys(result.metafile.inputs).map((input) => resolve(process.cwd(), input)),
    );
  }
  return inputs;
}

/** `@matter/ui`'s public entry: exactly the values `src/ui/index.tsx`
 * exports, from `implementation`, the one copy both entries share. */
async function writeUiEntry(outfile, implementation) {
  const read = await build({
    entryPoints: [join(root, "src/ui/index.tsx")],
    bundle: false,
    write: false,
    metafile: true,
    format: "esm",
    jsx: "automatic",
    outdir: tmpdir(),
  });
  const names = Object.values(read.metafile.outputs).flatMap((output) => output.exports);
  await writeFile(
    outfile,
    `export { ${names.sort().join(", ")} } from ${JSON.stringify(implementation)};\n`,
  );
}

/** The UI the app and kit run, compiled once by the same builder. What it
 * imports only when used (Mermaid, KaTeX, each of Shiki's languages) is a
 * chunk of its own beside `outfile`, in `<name>-chunks/`, fetched when first
 * drawn. */
export async function buildUi(outfile) {
  const extension = extname(outfile);
  const name = basename(outfile, extension);
  // Chunks are named by their content: a rebuild's never replace the last one's.
  await Effect.runPromise(
    removeTree(join(dirname(outfile), `${name}-chunks`)).pipe(
      Effect.catch((failure) => Effect.die(fileCause(failure))),
    ),
  );
  return build({
    // Both entries' parts in one copy: `@matter/ui` and `@matter/ui/host` name it.
    entryPoints: { [name]: join(root, "src/ui/host.tsx") },
    outdir: dirname(outfile),
    outExtension: { ".js": extension },
    splitting: true,
    chunkNames: `${name}-chunks/[name]-[hash]`,
    bundle: true,
    // Browser-only dependency alternatives may touch the DOM at import.
    // The kit also loads in Node tests; rendering still happens in a window.
    platform: "neutral",
    mainFields: ["module", "main"],
    format: "esm",
    jsx: "automatic",
    // Its whitespace and long forms go, its names stay: a failure in it still
    // names the function, and the page reads a third fewer bytes at its start.
    minifyWhitespace: true,
    minifySyntax: true,
    plugins: [
      {
        name: "shared-modules",
        setup(builder) {
          builder.onResolve({ filter: sharedFilter }, ({ path }) =>
            isShared(path) ? { path, external: true } : undefined,
          );
        },
      },
    ],
    metafile: true,
    logLevel: "silent",
  });
}

const run = promisify(execFile);

/** `@matter/ui`'s types as declarations, in place of its source: a quark's
 * checks read these, never the source, whose own imports (Markdown, Mermaid,
 * diffs) are Matter's, bundled in the JS, and not in the kit. */
async function declareUi(target) {
  const scratch = await mkdtemp(join(tmpdir(), "matter-ui-types-"));
  const config = join(scratch, "tsconfig.json");
  await writeFile(
    config,
    JSON.stringify({
      extends: join(root, "tsconfig.json"),
      compilerOptions: {
        noEmit: false,
        declaration: true,
        emitDeclarationOnly: true,
        rootDir: join(root, "src"),
        outDir: join(target, "types"),
        typeRoots: [join(root, "node_modules/@types")],
        types: ["node"],
      },
      include: [],
      files: [join(root, "src/ui/index.tsx"), join(root, "src/ui/host.tsx")],
    }),
  );
  try {
    await run(process.execPath, [
      await Effect.runPromise(
        entryOf(join(root, "node_modules"), "typescript", "tsc").pipe(
          Effect.catch(({ cause }) => Effect.die(cause)),
        ),
      ),
      "-p",
      config,
    ]);
  } finally {
    await Effect.runPromise(
      removeTree(scratch).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
  }
  for (const file of await readdir(target, { recursive: true }))
    if (/\.tsx?$/.test(file) && !file.endsWith(".d.ts")) await rm(join(target, file));
}

/** `@matter/testing`'s own imports of the kit's window entry, taken from the
 * quark's installed kit by its name: what `testPeers` draws binds with the
 * one copy the quark's window uses, never a copy of the bundle's own. */
const kitWindow = {
  name: "kit-window",
  setup(build) {
    build.onResolve({ filter: /\/sdk\/window\.ts$/ }, ({ importer }) =>
      importer.startsWith(join(root, "src/testing"))
        ? { path: "@matter/sdk/window", external: true }
        : undefined,
    );
  },
};

/** Bundle the host once; the installed kit runs this exact host in tests. */
export async function buildTesting() {
  const inputs = [];
  for (const [entry, file] of [
    ["src/testing/index.ts", "index.mjs"],
    ...HOST_ENTRIES.map((name) => [`src/quark-host/${name}.ts`, `${name}.mjs`]),
  ]) {
    const result = await build({
      entryPoints: [join(root, entry)],
      outfile: join(root, "src/testing/dist", file),
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
      // By name, as tsconfig's paths would bundle it: a window in a test shares
      // the kit's one copy, and one React, with what the test draws.
      external: ["@matter/ui", "@matter/ui/host"],
      // A quark's process runs on the Effect it shares with its quark.
      plugins: entry.startsWith("src/quark-host/") ? [hostEffectImports()] : [kitWindow],
      logLevel: "silent",
      metafile: true,
    });
    inputs.push(...Object.keys(result.metafile.inputs).map((input) => resolve(input)));
  }
  await Effect.runPromise(buildHostEffect(build, join(root, "src/testing/dist"), root));
  return { inputs };
}

/** Of Effect's packages, their TypeScript sources, source maps into them and
 * docs for agents beside dist: 35 of effect's 62 MB. Every module and its
 * declarations stay, for quarks to import. */
const effectSources = (path) =>
  path.split(sep)[0] === "src" ||
  path.split(sep)[0] === "ai-docs" ||
  path.endsWith(".map") ||
  path === "AGENTS.md" ||
  path === "CLAUDE.md";

/** What of a package the kit leaves out, by its path in the package: what no
 * import or type reaches. Of @effect/tsgo the kit runs
 * only the patched compiler of the TypeScript it carries, `lib/` of the
 * machine's own package (29 of its 275 MB): its command line, its editor
 * schemas and the other compilers and linters it ships go. */
const LEFT_OUT = {
  effect: effectSources,
  "@effect/atom-react": effectSources,
  "@effect/vitest": effectSources,
  "@effect/tsgo": (path) => path !== "" && !["package.json", "LICENSE"].includes(path),
};
const leftOutOf = (name) =>
  LEFT_OUT[name] ??
  (name.startsWith("@effect/tsgo-") ? (path) => path.split(sep)[0] === "artifacts" : undefined);

/** A relocatable snapshot of the packages actually installed, including
 * pnpm's patches. Ordinary Node layout needs no symlink privilege to extract. */
export async function packKit(out = KIT) {
  await mkdir(out, { recursive: true });
  const staging = await mkdtemp(join(tmpdir(), "matter-kit-"));
  const modules = join(staging, "node_modules");
  const placed = new Map();
  const copied = new Set();
  async function copy(source, target) {
    if (copied.has(target)) return;
    copied.add(target);
    const manifest = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    const leftOut = leftOutOf(manifest.name);
    await cp(source, target, {
      recursive: true,
      filter: (path) => {
        const inside = relative(source, path);
        return !inside.split(sep).includes("node_modules") && !leftOut?.(inside);
      },
    });
    if (manifest.name === "@matter/ui") {
      // Test runners may transform source outside their project with classic
      // JSX. Ship executable JS, and its types as declarations.
      await buildUi(join(target, "index.mjs"));
      await writeUiEntry(join(target, "public.mjs"), "./index.mjs");
      await declareUi(target);
      manifest.exports = {
        ".": { types: "./types/ui/index.d.ts", default: "./public.mjs" },
        "./host": { types: "./types/ui/host.d.ts", default: "./index.mjs" },
      };
      await writeFile(join(target, "package.json"), JSON.stringify(manifest));
    }
    if (manifest.name === "@matter/sdk") {
      for (const [entry, platform] of [
        ["index", "neutral"],
        ["backend", "node"],
        ["window", "browser"],
      ]) {
        await build({
          entryPoints: [join(root, "src/sdk", `${entry}.ts`)],
          outfile: join(target, "dist", `${entry}.mjs`),
          bundle: true,
          format: "esm",
          platform,
          packages: "external",
          plugins: [
            {
              name: "shared-modules",
              setup(builder) {
                builder.onResolve({ filter: sharedFilter }, ({ path }) =>
                  isShared(path) ? { path, external: true } : undefined,
                );
              },
            },
          ],
          logLevel: "silent",
        });
        manifest.exports[entry === "index" ? "." : `./${entry}`] = {
          types: `./${entry}.ts`,
          default: `./dist/${entry}.mjs`,
        };
      }
      await writeFile(join(target, "package.json"), JSON.stringify(manifest));
      for (const doc of KIT_DOCS)
        await cp(join(root, "docs", doc), join(target, "docs", doc), { recursive: true });
      // What `matter-quark new` makes a repository from. What a build or a
      // test left in the checkout's copy isn't part of a template.
      await cp(join(root, "templates"), join(target, "templates"), {
        recursive: true,
        filter: (path) => !isGenerated(basename(path)),
      });
    }
    // A workspace's implicit peers resolve from the kit root, as in Matter.
    const required = { ...manifest.dependencies };
    const optional = { ...manifest.peerDependencies, ...manifest.optionalDependencies };
    const require = createRequire(join(source, "package.json"));
    for (const name of new Set([...Object.keys(required), ...Object.keys(optional)])) {
      const places = require.resolve.paths(`${name}/package.json`) ?? [];
      const found = places
        .map((place) => join(place, name))
        .find((place) => existsSync(join(place, "package.json")));
      if (!found) {
        if (name in required && !(name in (manifest.optionalDependencies ?? {})))
          throw new Error(`${manifest.name} needs missing package ${name}`);
        continue;
      }
      const actual = await realpath(found);
      const top = join(modules, name);
      if (!placed.has(top)) placed.set(top, actual);
      let destination;
      // Reuse the first dependency Node would find, when it is this copy.
      for (let parent = target; parent.startsWith(staging); parent = dirname(parent)) {
        const candidate = join(parent, "node_modules", name);
        if (!placed.has(candidate)) continue;
        if (placed.get(candidate) === actual) destination = candidate;
        break;
      }
      destination ??= join(target, "node_modules", name);
      placed.set(destination, actual);
      await copy(actual, destination);
    }
  }
  try {
    for (const { name } of KIT_PACKAGES)
      placed.set(join(modules, name), await realpath(join(root, "node_modules", name)));
    for (const [target, source] of placed) await copy(source, target);
    const archive = join(out, "kit.tgz");
    await Effect.runPromise(
      Effect.scoped(packKitArchive(staging, archive)).pipe(
        Effect.provideService(
          ProcessLedger,
          ledgerOf(() => () => {}),
        ),
      ),
    );
    // The kit is what it holds; the archive's own digest, which a new pack's
    // times change, only checks it arrived whole.
    const identity = await Effect.runPromise(
      kitDigest(modules).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
    );
    const packed = createHash("sha256")
      .update(await readFile(archive))
      .digest("hex");
    const own = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    await writeFile(
      join(out, "kit.json"),
      `${JSON.stringify({ version: own.version, platform: process.platform, arch: process.arch, sha256: identity, archive: packed })}\n`,
    );
    // Package files from the old kit are build artifacts, never inputs.
    for (const file of await readdir(out))
      if (file !== "kit.tgz" && file !== "kit.json") await rm(join(out, file));
    return [archive];
  } finally {
    await Effect.runPromise(
      removeTree(staging).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
  }
}
