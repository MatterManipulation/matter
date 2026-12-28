// Builds one quark's source folder into an installable package: its
// quark.json completed with what the build derived, and the files it made in
// `matter/`. It is the dev kit's `matter-quark build`, which Matter runs on a
// quark it installs and @matter/testing on a quark's tests.
import { randomUUID } from "node:crypto";
import {
  access,
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { BuildFailure, BuildOptions, Plugin } from "esbuild";
import { build } from "esbuild";
import { HOST_EFFECT_MODULES, sharedEffect } from "../../quark-host/host-effect.ts";
import { parsePalette } from "../appearance.ts";
import { isCodedFailure, matterFailure } from "../coded-error.ts";
import type { QuarkManifest, QuarkSkill } from "../contracts.ts";
import { portable, removeTree } from "../files.ts";
import { HOST_PACKAGES } from "../host-packages.ts";
import { newerKitRefusal } from "../kit-version.ts";
import { platformRefusal } from "../quark-platforms.ts";
import { isShared, sharedFilter } from "../react-modules.ts";
import { frontField, skillFile } from "../skill-file.ts";
import { jsonText, parseJson } from "./build-json.ts";
import { buildCardApps } from "./card-apps.ts";
import { CONTRACT_OWNER } from "./contract-identity.ts";
import { contractEntry, windowContractRefusal } from "./contract-owners.ts";
import { type QuarkDeclarations, READ_MS, readDeclarationBundle } from "./declaration-process.ts";
import {
  carriedVersionConflict,
  type InstalledPackages,
  installedPlace,
  requiredRecords,
} from "./dependency-policy.ts";
import {
  checked,
  errorOf,
  optional,
  present,
  probe,
  reading,
  recover,
  writing,
} from "./effects.ts";
import { SCRATCH } from "./generated.ts";
import {
  collectLicenceNotices,
  esbuildShipped,
  metafileInputs,
  shippedInputs,
} from "./licence-notices.ts";
import { completeManifest, QUARK_PACKAGE, readSource } from "./package-manifest.ts";
import { privateSdkImport } from "./public-imports.ts";
import { QUARK_FILE, QUARK_SOURCE } from "./source-manifest.ts";
import { styleProblems } from "./style-check.ts";
import { scopeProblems, scopeStyles } from "./style-scope.ts";
import { typeCheck as checkTypes } from "./type-check.ts";
import { nodeImports, sharedRequires } from "./window-imports.ts";

const bundling = <const Options extends BuildOptions>(
  options: Options & { [Key in Exclude<keyof Options, keyof BuildOptions>]: never },
) =>
  Effect.uninterruptible(reading(() => build<Options>(options))).pipe(
    Effect.catch(({ cause }) => {
      const failure = (cause as BuildFailure).errors
        ?.map((entry) => entry.detail)
        .find(isCodedFailure);
      return failure ? Effect.fail(failure) : Effect.die(cause);
    }),
  );

// esbuild names inputs relative to its working directory, the current one.
const inputsOf = (
  result: { metafile?: { inputs: Record<string, unknown> } },
  directory = process.cwd(),
) => Object.keys(result.metafile?.inputs ?? {}).map((input) => resolve(directory, input));
const exists = (path: string) => present(() => access(path));
/** A backend imports only the Effect modules its quark shares with Matter
 * (`HOST_EFFECT_MODULES`), each by its subpath; any other would be a second
 * copy, a stranger to the one its process runs on. */
const sharedEffectOnly: Plugin = {
  name: "shared-effect-only",
  setup(builder) {
    builder.onResolve({ filter: /^effect(\/.*)?$/ }, ({ path }) =>
      sharedEffect(path)
        ? { path, external: true }
        : {
            errors: [
              {
                text: `${path} isn't one of the Effect modules a quark shares with Matter: import one of ${HOST_EFFECT_MODULES.join(", ")}, each by its subpath`,
              },
            ],
          },
    );
  },
};

const publicSdkOnly: Plugin = {
  name: "public-sdk-only",
  setup(builder) {
    // Only files are the quark's or its packages' code; a module the build
    // makes, as sharedRequires' re-export, imports as Matter's own.
    builder.onResolve({ filter: /^@matter\/sdk(?:\/|$)/ }, (args) =>
      args.namespace === "file" && privateSdkImport(args.path)
        ? {
            errors: [
              {
                text: `${args.path} is private; import @matter/sdk, @matter/sdk/backend or @matter/sdk/window`,
              },
            ],
          }
        : undefined,
    );
  },
};
/** The build runs `ui/views.ts` in Node, so it reaches no UI code: of
 * packages, only Effect subpaths and the kit's views. */
const viewsExports: Plugin = {
  name: "views-exports",
  setup(builder) {
    builder.onResolve({ filter: /^@matter\/sdk\/window$/ }, () => ({
      path: "views",
      namespace: "matter-views",
    }));
    builder.onLoad({ filter: /.*/, namespace: "matter-views" }, () => ({
      // What of @matter/sdk/window runs in Node, where the build reads the views.
      contents: [
        `export { defineViews } from ${jsonText(fileURLToPath(new URL("../views.ts", import.meta.url)))};`,
      ].join("\n"),
      loader: "ts",
      resolveDir: process.cwd(),
    }));
  },
};
const viewsOnly: Plugin = {
  name: "views-only",
  setup(builder) {
    builder.onResolve({ filter: /^[^./]/ }, (args) =>
      isAbsolute(args.path) || /^effect\//.test(args.path) || args.path === "@matter/sdk/window"
        ? undefined
        : {
            errors: [
              {
                text: `${QUARK_SOURCE.views} imports ${args.path}: it may import only effect subpaths, @matter/sdk/window and its own files`,
              },
            ],
          },
    );
  },
};

/** Whether the package in `folder` loads a compiled addon, by the markers
 * native packages carry: a `binding.gyp`, `gypfile`, a loader of prebuilt
 * addons among its dependencies, or a `.node` file anywhere in it. An optional
 * dependency isn't one of them: it may be installed on this platform alone,
 * and its parent runs without it. */
const loadsAddon = Effect.fn("loadsAddon")(function* (folder: string) {
  const manifest = yield* probe(
    () => readFile(join(folder, "package.json"), "utf8"),
    undefined,
  ).pipe(
    Effect.map((text) =>
      text === undefined
        ? ({} as { gypfile?: unknown; dependencies?: Record<string, string> })
        : (parseJson(text) as { gypfile?: unknown; dependencies?: Record<string, string> }),
    ),
  );
  if (manifest.gypfile === true) return true;
  const loaders = manifest.dependencies ?? {};
  if ("node-gyp-build" in loaders || "prebuild-install" in loaders) return true;
  const walk = Effect.fn("addonFiles")(function* (
    at: string,
    root: boolean,
  ): Effect.fn.Return<boolean> {
    for (const entry of yield* probe(() => readdir(at, { withFileTypes: true }), [])) {
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && (yield* walk(join(at, entry.name), false)))
          return true;
      } else if (entry.name.endsWith(".node") || (root && entry.name === "binding.gyp"))
        return true;
    }
    return false;
  });
  return yield* walk(folder, true);
});

/** The quark's own dependencies that load a compiled addon, themselves or
 * through what they require (`dependencies` and required peers, never an
 * optional dependency): these stay out of the bundle, which can't hold an
 * addon, and travel in the package (`carryPackages`). A bundle that reaches an
 * addon anyway fails `QUARK_ADDON_BUNDLED`. */
export const nativeDependencies = Effect.fn("nativeDependencies")(function* (directory: string) {
  const manifest = yield* probe(
    () => readFile(join(directory, "package.json"), "utf8"),
    undefined,
  ).pipe(
    Effect.map((text) =>
      text === undefined
        ? ({} as {
            dependencies?: Record<string, string>;
            optionalDependencies?: Record<string, string>;
          })
        : (parseJson(text) as {
            dependencies?: Record<string, string>;
            optionalDependencies?: Record<string, string>;
          }),
    ),
  );
  const own = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies });
  if (own.length === 0) return [];

  const installed: InstalledPackages | undefined = yield* probe(
    () => readFile(join(directory, "node_modules", ".package-lock.json"), "utf8"),
    undefined,
  ).pipe(Effect.map((text) => (text === undefined ? undefined : parseJson(text))));
  if (!installed) return [];
  const entries = installed.packages;
  /** Each package's own markers, by its record: they don't depend on who reached it. */
  const marked = new Map<string, boolean>();
  const markedAt = Effect.fn("nativeMarker")(function* (record: string) {
    const before = marked.get(record);
    if (before !== undefined) return before;
    const known = yield* loadsAddon(join(directory, record));
    marked.set(record, known);
    return known;
  });
  /** Whether a package marked native is reachable from `root`, walked with
   * its own visited set, so a cycle reached first from another root hides nothing. */
  const reaches = Effect.fn("reachesAddon")(function* (root: string) {
    for (const record of requiredRecords(entries, root)) {
      if (yield* markedAt(record)) return true;
    }
    return false;
  });
  const kept: string[] = [];
  for (const name of own) if (yield* reaches(`node_modules/${name}`)) kept.push(name);
  return kept;
});

/** What stays out of the bundle: the dependencies that load an addon, and
 * those `bundleExternals` names, which must be the quark's own dependencies. */
const carriedPackages = Effect.fn("carriedPackages")(function* (
  directory: string,
  listed: readonly string[],
) {
  const manifest = yield* probe(
    () => readFile(join(directory, "package.json"), "utf8"),
    undefined,
  ).pipe(
    Effect.map((text) =>
      text === undefined
        ? ({} as {
            dependencies?: Record<string, string>;
            optionalDependencies?: Record<string, string>;
          })
        : (parseJson(text) as {
            dependencies?: Record<string, string>;
            optionalDependencies?: Record<string, string>;
          }),
    ),
  );
  const own = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies });
  const unknown = listed.filter((name) => !own.includes(name));
  if (unknown.length)
    throw new Error(
      `bundleExternals names ${unknown.join(", ")}, which package.json's dependencies don't: add it there`,
    );
  const carried = [...new Set([...(yield* nativeDependencies(directory)), ...listed])];
  const refused = yield* versionConflict(
    directory,
    own.filter((name) => !carried.includes(name)),
    carried,
  );
  if (refused) return yield* refused;
  return carried;
});

/** Why a bundle can't keep what it depends on, if it can't: the bundle's
 * imports of a package kept out of it load that one copy by name, so a bundled
 * dependency's own other version of it would load the wrong one. */
const versionConflict = Effect.fn("versionConflict")(function* (
  directory: string,
  bundled: readonly string[],
  carried: readonly string[],
) {
  const installed: InstalledPackages | undefined = yield* probe(
    () => readFile(join(directory, "node_modules", ".package-lock.json"), "utf8"),
    undefined,
  ).pipe(Effect.map((text) => (text === undefined ? undefined : parseJson(text))));
  if (!installed || carried.length === 0) return undefined;
  return carriedVersionConflict(installed.packages, bundled, carried);
});

class ViewsReadTimeout extends matterFailure<ViewsReadTimeout>()("QUARK_DECLARATION_TIMEOUT", {
  message: "The quark took too long to describe its windows.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: `Move work that waits out of the views file, then build again.\nReading ${QUARK_SOURCE.views} took longer than ${READ_MS / 1000} s.`,
}) {}

/** A file of the quark's (`from`) that loads a compiled addon (`addon`). */
class AddonBundled extends matterFailure<AddonBundled>()("QUARK_ADDON_BUNDLED", {
  fields: { from: Schema.String, addon: Schema.String },
  message: "The quark includes a compiled package in a form Matter can't run.",
  agentGuidance: ({ from, addon }) =>
    `List the package that loads it in quark.json's bundleExternals: its package carries it beside the bundle, with what it depends on. The quark's own code loads an addon through such a package.\n${from} loads the compiled addon ${addon}, which a bundle can't hold.`,
  guidance: "Ask your agent to fix the quark, then try again.",
}) {}

/** Refuses a bundle that would take in a compiled addon, which only a
 * package carried beside it can load. */
const noAddons = (directory: string): Plugin => ({
  name: "no-addons",
  setup(builder) {
    builder.onResolve({ filter: /\.node$/ }, (args) => {
      const from = portable(relative(directory, args.importer));
      return {
        errors: [
          {
            text: "a compiled addon in the bundle",
            detail: new AddonBundled({ from, addon: args.path }),
          },
        ],
      };
    });
  },
});

/**
 * A quark that keeps packages of its own out of its bundle, as a native module
 * must be, carries those packages and their runtime dependencies in `node_modules/`,
 * each from where npm installed it in the quark's folder, at the same place:
 * npm's own layout, every version as the folder has it. The quark's process
 * loads them from there, so an installed package needs nothing from where it
 * was built. Matter supplies none: each is one of the quark's dependencies.
 */
const carryPackages = Effect.fn("carryPackages")(function* (
  directory: string,
  output: string,
  externals: readonly string[],
) {
  if (externals.length === 0) return;

  const installed: InstalledPackages | undefined = yield* probe(
    () => readFile(join(directory, "node_modules", ".package-lock.json"), "utf8"),
    undefined,
  ).pipe(Effect.map((text) => (text === undefined ? undefined : parseJson(text))));
  if (!installed)
    throw new Error(
      "The packages the quark keeps out of its bundle must be installed with npm, which records them in node_modules/.package-lock.json",
    );
  const entries = installed.packages;
  if (Object.keys(entries).some((place) => place.includes("node_modules/.store/")))
    throw new Error(
      "The quark's packages are installed with npm's linked strategy; install them with its default one",
    );
  const copied = new Set<string>();
  const carry = Effect.fn("carry")(function* (
    place: string,
    foundOnDisk: string,
    to: string,
    chain: readonly string[],
  ): Effect.fn.Return<void> {
    if (copied.has(to)) return;
    const entry = entries[place];
    const record = entry?.link ? entry.resolved : place;
    const metadata = record ? entries[record] : undefined;
    if (!record || !metadata)
      throw new Error(`npm's node_modules/.package-lock.json has no package record for ${place}`);
    copied.add(to);
    const real = yield* Effect.promise(() => realpath(foundOnDisk));
    yield* writing(() =>
      cp(real, join(output, to), {
        recursive: true,
        dereference: true,
        filter: (path) => !relative(real, path).split(sep).includes("node_modules"),
      }),
    );
    if (chain.includes(record)) return;
    // An optional peer is the consumer's to supply: npm may have installed it for
    // another package (a window library's React helpers). One the quark keeps out
    // of its bundle travels as this package resolves it, nested version included.
    const peers = Object.keys(metadata.peerDependencies ?? {}).filter(
      (name) => !metadata.peerDependenciesMeta?.[name]?.optional || externals.includes(name),
    );
    const required = [...Object.keys(metadata.dependencies ?? {}), ...peers];
    const optional = metadata.optionalDependencies ?? {};
    for (const name of new Set([...required, ...Object.keys(optional)])) {
      const found = installedPlace(entries, record, name);
      if (!found) {
        if (name in optional) continue;
        throw new Error(
          `npm's node_modules/.package-lock.json has no ${name} required by ${record}; run npm install`,
        );
      }
      // A local link is carried as a directory. Keep its internal layout;
      // dependencies hoisted to the quark root stay shared there.
      const destination = found.startsWith(`${record}/`)
        ? posix.join(to, posix.relative(record, found))
        : found.startsWith("node_modules/")
          ? found
          : posix.join(to, "node_modules", name);
      yield* carry(found, resolve(real, posix.relative(record, found)), destination, [
        ...chain,
        record,
      ]);
    }
  });
  for (const name of externals) {
    const place = `node_modules/${name}`;
    yield* carry(place, join(directory, place), place, []);
  }
});

/** What Claude and Codex name a quark's skills under, `matter-<id>:<skill>`,
 * from the plugin manifest the build writes (`QUARK_PACKAGE.claudePlugin`). */
const pluginName = (id: string) => `matter-${id}`;
/** The longest `matter-<id>:<skill>` Codex takes: it leaves out a longer one. */
const QUALIFIED_SKILL_MAX = 129;
const SKILL_REFUSED = "This quark's skills can't be given to agents as they are.";
/** A plugin manifest (`manifest`) inside skills/, which would name its
 * skills otherwise than `plugin`:<skill>. */
class SkillsHoldManifest extends matterFailure<SkillsHoldManifest>()("QUARK_SKILL_REFUSED", {
  fields: { manifest: Schema.String, plugin: Schema.String },
  message: SKILL_REFUSED,
  agentGuidance: ({ manifest, plugin }) =>
    `Remove ${manifest}: a plugin manifest inside skills/ would name its skills otherwise than ${plugin}:<skill>, as the build names them.`,
}) {}
/** A skill whose name as agents read it (`qualified`) is too long. */
class SkillNameTooLong extends matterFailure<SkillNameTooLong>()("QUARK_SKILL_REFUSED", {
  fields: { skill: Schema.String, qualified: Schema.String },
  message: SKILL_REFUSED,
  agentGuidance: ({ skill, qualified }) =>
    `Shorten the quark's ID or skills/${skill}'s name: agents read it as ${qualified}, ${qualified.length} characters, and Codex takes at most ${QUALIFIED_SKILL_MAX}.`,
}) {}

/** Each skill is a folder holding a `SKILL.md` whose front matter names it and
 * says when to use it, as the Agent Skills format asks. Resolves to each one's
 * name and description, which Matter lists for agents. */
export const checkSkills = Effect.fn("checkSkills")(function* (directory: string, id: string) {
  const root = join(directory, QUARK_SOURCE.skills);
  if (!(yield* exists(root))) return [];
  // Codex names a skill by the nearest plugin manifest above it, whatever
  // folder it is in: one inside skills/ would name its skills as another's.
  for (const entry of yield* Effect.promise(() =>
    readdir(root, { recursive: true, withFileTypes: true }),
  ))
    if (entry.name.toLowerCase() === "plugin.json")
      return yield* new SkillsHoldManifest({
        manifest: portable(relative(directory, join(entry.parentPath, entry.name))),
        plugin: pluginName(id),
      });
  const skills: QuarkSkill[] = [];
  for (const entry of yield* Effect.promise(() => readdir(root, { withFileTypes: true }))) {
    if (!entry.isDirectory()) continue;
    const file = join(root, entry.name, "SKILL.md");
    if (!(yield* exists(file))) throw new Error(`${id}: skills/${entry.name} has no SKILL.md`);
    const text = yield* Effect.promise(() => readFile(file, "utf8"));
    const { front } = skillFile(text);
    const field = (key: string) => frontField(front, key);
    if (field("name") !== entry.name)
      throw new Error(`${id}: skills/${entry.name}/SKILL.md must name itself "${entry.name}"`);
    const qualified = `${pluginName(id)}:${entry.name}`;
    if (qualified.length > QUALIFIED_SKILL_MAX)
      return yield* new SkillNameTooLong({ skill: entry.name, qualified });
    const description = field("description");
    // A block's marker (`>-`): its text is on the lines below, which nothing here reads.
    if (!description || /^[>|][-+0-9]*$/.test(description))
      throw new Error(`${id}: skills/${entry.name}/SKILL.md needs a one-line description`);
    skills.push({ name: entry.name, description });
  }
  return skills;
});

/** Each theme is a folder holding a `colors.toml` palette that parses, named
 * as a quark's other IDs are. Resolves to their names. */
const checkThemes = Effect.fn("checkThemes")(function* (directory: string, id: string) {
  const root = join(directory, QUARK_SOURCE.themes);
  if (!(yield* exists(root))) return [];
  const names: string[] = [];
  for (const entry of yield* Effect.promise(() => readdir(root, { withFileTypes: true }))) {
    if (!entry.isDirectory()) continue;
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(entry.name))
      throw new Error(`${id}: themes/${entry.name} needs a lowercase name`);
    const file = join(root, entry.name, "colors.toml");
    yield* Effect.promise(() => readFile(file, "utf8")).pipe(
      Effect.flatMap((text) => Effect.sync(() => parsePalette(text))),
      recover((cause) => {
        const error = errorOf(cause);
        return Effect.die(
          new Error(
            `${id}: themes/${entry.name}/colors.toml can't be used: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      }),
    );
    names.push(entry.name);
  }
  return names.sort();
});

/** The contract package a provider offers, named `@matter/<id>`, when its
 * folder has one. */
const contractOf = Effect.fn("contractOf")(function* (directory: string, id: string) {
  const text = yield* optional(() =>
    readFile(join(directory, QUARK_SOURCE.contract, "package.json"), "utf8"),
  );
  if (text === undefined) return undefined;
  let manifest: { name?: unknown; version?: unknown };
  try {
    manifest = parseJson(text);
  } catch (error) {
    throw new Error(`${id}: ${QUARK_SOURCE.contract}/package.json doesn't parse: ${error}`);
  }
  if (manifest.name !== `@matter/${id}`)
    throw new Error(`${id}: ${QUARK_SOURCE.contract}/package.json must be named @matter/${id}`);
  // npm packs nothing without one, and a consumer's lockfile records it.
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+/.test(manifest.version))
    throw new Error(
      `${id}: ${QUARK_SOURCE.contract}/package.json needs a version, such as "1.0.0"`,
    );
  return manifest.name;
});

/** The glyph of a quark with no icon.svg: a square, drawn as Matter's glyphs are. */
const DEFAULT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"/></svg>\n';

/** A quark's window bundled into `outfile`, refusing what a window can't
 * import or run. */
const bundleWindow = Effect.fn("bundleWindow")(function* (
  directory: string,
  quarkId: string,
  outfile: string,
) {
  const nodeCode = nodeImports(directory);
  const bundled = yield* bundling({
    entryPoints: [join(directory, QUARK_SOURCE.renderer)],
    outfile,
    bundle: true,
    format: "esm",
    platform: "browser",
    jsx: "automatic",
    plugins: [
      publicSdkOnly,
      sharedRequires,
      {
        name: "shared-window-modules",
        setup(builder) {
          builder.onResolve({ filter: sharedFilter }, ({ path }) =>
            isShared(path) ? { path, external: true } : undefined,
          );
        },
      },
      nodeCode.plugin,
    ],
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    sourcemap: true,
    metafile: true,
  });
  const refused =
    nodeCode.refusal(bundled.metafile, process.cwd()) ??
    (yield* windowContractRefusal(bundled.metafile, process.cwd(), directory, quarkId));
  if (refused) return yield* refused;
  return bundled;
});

/** Whether `target` (a real path) lies strictly inside `root` (a real path). */
const pathWithin = (root: string, target: string) => {
  const rel = relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** The real path a `files` entry must lie inside: the quark's folder, or for a
 * file inside an installed package (`node_modules/<pkg>/...` or
 * `node_modules/@<scope>/<pkg>/...`), that package's own real path — provided
 * `node_modules` (and `@<scope>`) stays inside the quark's folder AND the
 * package's real path itself lies inside the quark's folder or the original
 * source folder the installer staged from (`stagedFrom`). A plain build has no
 * `stagedFrom`, so only the quark's folder counts; a package linked to a
 * sibling folder outside the quark is refused in both plain and staged builds,
 * and a link inside a package escaping that package is refused too. */
const carriedFileRoot = Effect.fn("carriedFileRoot")(function* (
  directory: string,
  inside: string,
  stagedFrom: string | undefined,
  file: string,
) {
  const parts = posix.normalize(file).split("/");
  if (parts[0] === "node_modules") {
    const scoped = parts[1]?.startsWith("@") ?? false;
    const pkgIndex = scoped ? 2 : 1;
    const pkgName = parts[pkgIndex];
    if (parts.length > pkgIndex + 1 && pkgName && !pkgName.startsWith(".")) {
      const parent = scoped
        ? join(directory, "node_modules", parts[1] ?? "")
        : join(directory, "node_modules");
      const parentReal = yield* Effect.promise(() => realpath(parent));
      if (pathWithin(inside, parentReal)) {
        const pkgReal = yield* Effect.promise(() => realpath(join(parent, pkgName)));
        if (
          pathWithin(inside, pkgReal) ||
          (stagedFrom !== undefined && pathWithin(stagedFrom, pkgReal))
        )
          return pkgReal;
      }
    }
  }
  return inside;
});

/** `matter-quark check`: whatever the build refuses of the quark in
 * `directory`, its declarations' wire shapes among them, and the types of
 * every file its project includes, its tests too. The package it builds to
 * find out is thrown away. */
export const checkQuark = Effect.fn("checkQuark")(function* (given: string) {
  const directory = yield* Effect.promise(() => realpath(given));
  const output = join(directory, SCRATCH, `check-${randomUUID()}`);
  const { warnings } = yield* buildQuarkPackage({ directory, output, check: true }).pipe(
    Effect.ensuring(removeTree(output).pipe(Effect.catch(({ cause }) => Effect.die(cause)))),
  );
  return warnings;
});

/** Builds the quark in `directory` into `output`, a complete package whose
 * quark.json lists everything the build derived. Resolves to the manifest and
 * the source files the build read. */
export const buildQuarkPackage = Effect.fn("buildQuarkPackage")(function* ({
  directory: given,
  output: wanted,
  sourceRoot,
  check = false,
  typeCheck = true,
}: {
  directory: string;
  output: string;
  /** Original quark source folder when the installer stages a copy whose
   * `node_modules` packages link back into it. Omitted for plain builds. */
  sourceRoot?: string;
  /** For `checkQuark`: the whole project is type-checked, its tests too. */
  check?: boolean;
  /** Tests of built-package behaviour may omit diagnostics; the CLI always checks. */
  typeCheck?: boolean;
}) {
  // The bundlers name files by their real paths (the temporary folder an
  // install builds in is behind a link on macOS), so the folder is read by
  // its real path too, or no source map is relative to it; and the output
  // too, or the way from one to the other crosses the temporary folder's
  // name, which then changes every bundle's hashed name and the package's revision.
  const directory = yield* Effect.promise(() => realpath(given));
  yield* writing(() => mkdir(wanted, { recursive: true }));
  const output = yield* Effect.promise(() => realpath(wanted));
  const scratch = join(directory, SCRATCH);

  const raw: unknown = parseJson(
    yield* Effect.promise(() => readFile(join(directory, QUARK_FILE), "utf8")),
  );
  // Before the rest: a newer kit's quark.json may hold fields this kit doesn't know.
  const newer = newerKitRefusal(raw);
  if (newer) return yield* newer;
  const source = yield* readSource(directory, raw);
  const elsewhere = platformRefusal(source.title, source.platforms, process.platform);
  if (elsewhere) throw new Error(`${source.id}: ${elsewhere}`);
  const inputs: string[] = [];
  /** The files whose code reached the package's bundles, for third-party licence notices. */
  const bundledInputs: string[] = [];
  const own = join(output, QUARK_PACKAGE.directory);
  yield* writing(() => mkdir(own, { recursive: true }));
  yield* writing(() => mkdir(scratch, { recursive: true }));
  const themes = yield* checkThemes(directory, source.id);
  const has = {
    backend: yield* exists(join(directory, QUARK_SOURCE.backend)),
    renderer: yield* exists(join(directory, QUARK_SOURCE.renderer)),
  };
  const entries = [
    ...(has.backend ? [QUARK_SOURCE.backend] : []),
    ...(has.renderer ? [QUARK_SOURCE.renderer] : []),
    ...((yield* exists(join(directory, QUARK_SOURCE.views))) ? [QUARK_SOURCE.views] : []),
  ];
  if (typeCheck)
    yield* checked(() =>
      checkTypes(
        directory,
        check ? "project" : entries.map((entry) => join(directory, entry)),
        source,
      ),
    );
  const carried = has.backend
    ? yield* carriedPackages(directory, source.bundleExternals ?? [])
    : [];
  // The host packages are the quark process's own copy, and the
  // declaration reader's (`HOST_PACKAGES`).
  const backendExternals = [...HOST_PACKAGES.flatMap((name) => [name, `${name}/*`]), ...carried];
  let operations: QuarkManifest["operations"] = [];
  let declarations: QuarkDeclarations = {};
  if (has.backend) {
    const temporary = join(scratch, `${source.id}-declarations-${randomUUID()}.mjs`);
    const entry = join(directory, QUARK_SOURCE.backend);
    const readOptions: BuildOptions = {
      entryPoints: [entry],
      outfile: temporary,
      bundle: true,
      format: "esm",
      platform: "node",
      metafile: true,
      external: backendExternals,
      logLevel: "silent",
      plugins: [
        publicSdkOnly,
        viewsExports,
        noAddons(directory),
        {
          name: "reading-progress",
          setup(builder) {
            builder.onLoad({ filter: /\.[cm]?[jt]s$/ }, async (args) => {
              const own = relative(directory, args.path);
              if (own.startsWith("..") || own.split(sep).includes("node_modules")) return;
              const contents = await readFile(args.path, "utf8");
              return {
                contents: `globalThis.process.send?.({kind:"reading",file:${jsonText(args.path)}});\n${contents}`,
                loader: args.path.endsWith("ts") ? "ts" : "js",
              };
            });
          },
        },
      ],
      banner: {
        js: 'import { createRequire as matterCreateRequire } from "node:module"; const require = matterCreateRequire(import.meta.url);',
      },
    };
    const read = yield* bundling(readOptions);
    inputs.push(...inputsOf(read));
    yield* Effect.gen(function* () {
      // The first bundle tells us which contract modules were actually imported.
      // Rebundle their namespaces with the entry to retain the same version objects.
      const owned = yield* contractEntry(entry, inputsOf(read));
      if (owned) {
        const checked = yield* bundling({
          ...readOptions,
          entryPoints: undefined,
          stdin: { contents: owned, resolveDir: directory, loader: "js" },
        });
        inputs.push(...inputsOf(checked));
      }
      ({ declarations, operations } = yield* reading(() =>
        readDeclarationBundle(temporary, entry, source.id, {
          checkContracts: true,
        }),
      ).pipe(
        Effect.catch(({ cause }) =>
          isCodedFailure(cause) ? Effect.fail(cause) : Effect.die(cause),
        ),
        // Its protected finally owns termination; scratch waits for it.
        Effect.uninterruptible,
      ));
    }).pipe(
      Effect.ensuring(removeTree(temporary).pipe(Effect.catch(({ cause }) => Effect.die(cause)))),
    );
  }
  // A window's places, the cards and the gluon kinds: the manifest carries
  // their titles and the places' parameter shapes, so Matter lists them with
  // no window open.
  // The build runs only the views, never the UI; the quark's defineUi takes
  // them from the same file.
  let views: Pick<QuarkManifest, "views" | "cards" | "gluons"> | undefined;
  if (yield* exists(join(directory, QUARK_SOURCE.views))) {
    const temporary = join(scratch, `${source.id}-views-${randomUUID()}.mjs`);
    const read = yield* bundling({
      stdin: {
        contents: `import * as source from "./${QUARK_SOURCE.views}";

import { cardsManifest, gluonsManifest, viewsManifest } from ${jsonText(fileURLToPath(new URL("../views.ts", import.meta.url)))};
export default source.views === undefined ? undefined : { views: viewsManifest(source.views), cards: cardsManifest(source.views), gluons: gluonsManifest(source.views) };`,
        resolveDir: directory,
        loader: "ts",
      },
      outfile: temporary,
      bundle: true,
      format: "esm",
      platform: "node",
      metafile: true,
      plugins: [publicSdkOnly, viewsExports, viewsOnly],
      logLevel: "silent",
    }).pipe(
      recover((cause) => {
        const error = errorOf(cause) as { errors?: { text: string }[] };
        return Effect.die(
          new Error(
            `${source.id}: ${error.errors?.map((problem) => problem.text).join("\n") ?? String(error)}`,
          ),
        );
      }),
    );
    // The entry is the build's own, which no watch can follow.
    inputs.push(...inputsOf(read).filter((path) => !path.endsWith("<stdin>")));
    // The module cannot be unloaded in this process. Race its native import
    // against the same deadline and release the temporary bundle either way.
    views = (yield* Effect.promise(() => import(pathToFileURL(temporary).href)).pipe(
      Effect.timeoutOrElse({
        duration: READ_MS,
        orElse: () => Effect.fail(new ViewsReadTimeout()),
      }),
      Effect.ensuring(removeTree(temporary).pipe(Effect.catch(({ cause }) => Effect.die(cause)))),
    )).default;
    if (!views)
      throw new Error(
        `${source.id}: ${QUARK_SOURCE.views} must export views = defineViews(…) from @matter/sdk/window`,
      );
    if (views.views && source.window === undefined)
      throw new Error(
        `${source.id}: ${QUARK_SOURCE.views} defines places in a window, and ${QUARK_FILE} has no window { width, height } for them`,
      );
  }
  if (source.window !== undefined && !views?.views)
    throw new Error(
      `${source.id}: ${QUARK_FILE} opens a window, and no ${QUARK_SOURCE.views} defines a place for it: export const views = defineViews({ main: { title: "${source.title}", params: Schema.Struct({}) } }) there, and draw it with defineUi({ views, components: { main: View } })`,
    );
  if (has.backend) {
    const bundled = yield* bundling({
      entryPoints: [join(directory, QUARK_SOURCE.backend)],
      outfile: join(output, QUARK_PACKAGE.backend.entry),
      absWorkingDir: directory,
      bundle: true,
      platform: "node",
      format: "esm",
      external: backendExternals,
      plugins: [sharedEffectOnly, publicSdkOnly, viewsExports, noAddons(directory)],
      sourcemap: true,
      metafile: true,
      banner: {
        js: 'import { createRequire as matterCreateRequire } from "node:module"; const require = matterCreateRequire(import.meta.url);',
      },
    });
    inputs.push(...metafileInputs(bundled.metafile, directory));
    bundledInputs.push(...shippedInputs(esbuildShipped(bundled.metafile, directory)));
  }

  if (has.backend) yield* carryPackages(directory, output, carried);
  if (has.renderer) {
    const renderer = yield* bundleWindow(
      directory,
      source.id,
      join(output, QUARK_PACKAGE.renderer),
    );
    const rendererInputs = metafileInputs(renderer.metafile);
    inputs.push(...rendererInputs);
    bundledInputs.push(...shippedInputs(esbuildShipped(renderer.metafile)));
    // Every CSS file the UI imports applies to the quark's UI only, and the
    // quark's own also follows the person's theme and font: every problem is
    // named at once.
    const problems: string[] = [];
    for (const path of rendererInputs)
      if (path.endsWith(".css")) {
        const css = yield* Effect.promise(() => readFile(path, "utf8"));
        const file = portable(relative(directory, path));
        problems.push(...scopeProblems(css, file, source.id));
        if (!relative(directory, path).split(sep).includes("node_modules"))
          problems.push(...styleProblems(css, file));
      }
    // An import the bundle didn't take in is CSS from elsewhere, which no scope holds.
    for (const imported of Object.values(renderer.metafile.outputs).flatMap(
      (output) => output.imports,
    ))
      if (imported.kind === "import-rule" && imported.external)
        problems.push(
          `@import "${imported.path}" brings CSS from outside the quark, which Matter can't keep to its UI; put what it needs in the quark's own CSS`,
        );
    if (problems.length)
      throw new Error(`${source.id}'s styles can't be used:\n${problems.join("\n")}`);
    const styles = join(output, QUARK_PACKAGE.styles);
    if (yield* exists(styles)) {
      const scoped = scopeStyles(yield* Effect.promise(() => readFile(styles, "utf8")), source.id);
      yield* writing(() => writeFile(styles, scoped));
      // Its source map, then, starts a line further down.

      const map = parseJson(yield* Effect.promise(() => readFile(`${styles}.map`, "utf8")));
      map.mappings = `;${map.mappings}`;

      yield* writing(() => writeFile(`${styles}.map`, jsonText(map)));
    }
  }
  // Each card is an MCP App too, which any client that shows them draws.
  if (has.renderer && views?.cards) {
    const cardApps = yield* buildCardApps({
      directory,
      output,
      quark: { id: source.id, title: source.title },
      cards: Object.keys(views.cards),
      // Its UI is the window's, which `bundleWindow` has checked above.
      plugins: [publicSdkOnly],
    });
    inputs.push(...cardApps.inputs);
    bundledInputs.push(...cardApps.shipped);
  }
  // A quark that draws no glyph of its own gets a plain one.
  yield* reading(() =>
    cp(join(directory, QUARK_SOURCE.icon), join(output, QUARK_PACKAGE.icon)),
  ).pipe(
    Effect.catch(({ cause }) =>
      (cause as NodeJS.ErrnoException).code === "ENOENT"
        ? writing(() => writeFile(join(output, QUARK_PACKAGE.icon), DEFAULT_ICON))
        : Effect.die(cause),
    ),
  );
  const skills = yield* checkSkills(directory, source.id);
  if (skills.length) {
    yield* writing(() =>
      cp(join(directory, QUARK_SOURCE.skills), join(output, QUARK_PACKAGE.skills), {
        recursive: true,
      }),
    );
    const plugin = join(output, QUARK_PACKAGE.claudePlugin);
    yield* writing(() => mkdir(dirname(plugin), { recursive: true }));

    yield* writing(() =>
      writeFile(plugin, `${jsonText({ name: pluginName(source.id) }, null, 2)}\n`),
    );
  }
  for (const name of themes)
    yield* writing(() =>
      cp(
        join(directory, QUARK_SOURCE.themes, name, "colors.toml"),
        join(output, QUARK_PACKAGE.themes, name, "colors.toml"),
      ),
    );
  // By their real paths and their bytes: a link can't reach out of the folder
  // (or, for a file under `node_modules/<pkg>/...`, out of that package),
  // and two names a disk may read as one can't overwrite each other.
  const names = new Set<string>();
  const inside = yield* Effect.promise(() => realpath(directory));
  const stagedFrom = sourceRoot ? yield* Effect.promise(() => realpath(sourceRoot)) : undefined;
  for (const file of source.files ?? []) {
    const name = basename(file);
    const key = name.normalize("NFC").toLowerCase();
    if (names.has(key)) throw new Error(`${source.id}: files names two files called ${name}`);
    names.add(key);
    yield* Effect.gen(function* () {
      const root = yield* carriedFileRoot(directory, inside, stagedFrom, file);
      const real = yield* Effect.promise(() => realpath(join(directory, file)));
      if (!pathWithin(root, real)) throw new Error("it is outside the quark's folder");
      yield* writing(() => mkdir(join(output, QUARK_PACKAGE.files), { recursive: true }));
      yield* writing(() => copyFile(real, join(output, QUARK_PACKAGE.files, name)));
    }).pipe(
      recover((cause) => {
        const error = errorOf(cause);
        return Effect.die(
          new Error(
            `${source.id}: files lists ${file}, which it can't copy: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      }),
    );
  }
  // A provider's contract travels with its package, so a quark Matter builds
  // can use the contract of any provider Matter has installed.
  const contract = yield* contractOf(directory, source.id);
  if (contract) {
    yield* writing(() =>
      cp(join(directory, QUARK_SOURCE.contract), join(output, QUARK_PACKAGE.contract), {
        recursive: true,
        filter: (path) => !path.split(sep).includes("node_modules"),
      }),
    );
    // The built contract says whose it is, from quark.json: a consumer's build
    // reads it to know which quark serves each interface it uses.
    const file = join(output, QUARK_PACKAGE.contract, "package.json");

    const fields = parseJson(yield* Effect.promise(() => readFile(file, "utf8")));
    yield* writing(() =>
      writeFile(
        file,

        `${jsonText({ ...fields, [CONTRACT_OWNER]: source.id }, null, 2)}\n`,
      ),
    );
  }
  const manifest = yield* completeManifest(
    source,
    output,
    { ...has, themes, skills, ...(contract ? { contract } : {}) },
    operations,
    views,
    declarations,
  );

  yield* writing(() => writeFile(join(output, QUARK_FILE), `${jsonText(manifest, null, 2)}\n`));
  // Each map names its sources from the quark's folder (`src/index.ts`),
  // not from where this build ran, so a crash's stack reads the same wherever
  // the package is installed, and the package carries no path of this machine.
  const maps = [
    ...(yield* Effect.promise(() => readdir(own)))
      .filter((file) => file.endsWith(".map"))
      .map((file) => join(own, file)),
  ];
  for (const path of maps) {
    const map = parseJson(yield* Effect.promise(() => readFile(path, "utf8")));
    const sources = (map.sources as string[]).map((source) => resolve(dirname(path), source));
    // A source map names its sources as URLs do, with `/`.
    map.sources = sources.map((source) => portable(relative(directory, source)));
    delete map.sourceRoot;

    yield* writing(() => writeFile(path, jsonText(map)));
  }
  // Bundled third-party npm packages' licence notices: omitted when none were bundled.
  const notices = yield* collectLicenceNotices(bundledInputs, { built: [directory] });
  if (notices.text !== undefined) {
    const text = notices.text;
    yield* writing(() => writeFile(join(output, QUARK_PACKAGE.notices), text));
  }
  return {
    manifest,
    inputs: [...new Set(inputs)].filter((path) => !path.startsWith(scratch)),
    warnings: [...notices.problems],
  };
});
