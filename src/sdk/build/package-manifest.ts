import { access, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import type { QuarkManifest, QuarkSkill } from "../contracts.ts";
import { problemText } from "../errors.ts";
import { parseJson } from "./build-json.ts";
import type { QuarkDeclarations } from "./declaration-process.ts";
import { checked, probe, present as probePresent, recover } from "./effects.ts";
import { parseManifest } from "./manifest.ts";
import {
  fieldsOf,
  parseSourceManifest,
  partsProblems,
  QUARK_FILE,
  QUARK_SOURCE,
  type SourceManifest,
  SourceProblems,
} from "./source-manifest.ts";

/** Where a built package keeps each part: what the build made in `matter/`,
 * and the skills as they are. */
export const QUARK_PACKAGE = {
  directory: "matter",
  backend: { entry: "matter/backend.mjs" },
  renderer: "matter/ui.js",
  /** Written by the renderer build when the UI imports CSS. */
  styles: "matter/ui.css",
  icon: "matter/icon.svg",
  skills: "skills",
  /** Written beside the skills: the package as a plugin of them, named
   * `matter-<id>`, which Claude and Codex both read, so Matter's agents have
   * them as `matter-<id>:<skill>`. */
  claudePlugin: ".claude-plugin/plugin.json",
  themes: "matter/themes",
  files: "matter/files",
  contract: "matter/contract",
  /** Each card's MCP App document, `<view>.html`, which Matter's endpoint serves. */
  cards: "matter/cards",
  /** Third-party licence notices generated for bundled npm packages; absent when none are bundled. */
  notices: "matter/THIRD-PARTY-NOTICES.txt",
} as const;

/** A quark's source folder, with every problem at once: its quark.json's
 * fields and the parts its files make. */
export const readSource = Effect.fn("readSource")(function* (
  folder: string,
  raw: unknown,
): Effect.fn.Return<SourceManifest, SourceProblems> {
  let manifest: SourceManifest | undefined;
  const problems: string[] = [];
  try {
    manifest = parseSourceManifest(raw);
  } catch (error) {
    problems.push(...(error instanceof SourceProblems ? error.problems : [problemText(error)]));
  }
  const present = (path: string) => probePresent(() => access(join(folder, path)));
  const themes = yield* probe(
    () => readdir(join(folder, QUARK_SOURCE.themes), { withFileTypes: true }),
    [],
  ).pipe(Effect.map((entries) => entries.some((entry) => entry.isDirectory())));
  const skills = yield* probe(
    () => readdir(join(folder, QUARK_SOURCE.skills), { withFileTypes: true }),
    [],
  ).pipe(Effect.map((entries) => entries.some((entry) => entry.isDirectory())));
  problems.push(
    ...partsProblems(
      {
        backend: yield* present(QUARK_SOURCE.backend),
        renderer: yield* present(QUARK_SOURCE.renderer),
        themes,
        skills,
      },
      {
        window: fieldsOf(raw)?.window !== undefined,
        backgrounds: fieldsOf(raw)?.backgrounds !== undefined,
        settingsPages: fieldsOf(raw)?.settingsPages !== undefined,
        secrets: fieldsOf(raw)?.secrets !== undefined,
      },
    ),
  );
  if (problems.length || !manifest) return yield* Effect.fail(new SourceProblems(problems));
  return manifest;
});

/** The installed manifest for a built package: the source's fields, the
 * parts the build made, the operations, views, cards and gluon kinds it
 * generated, and the services its definition declares. */
export const completeManifest = Effect.fn("completeManifest")(function* (
  source: SourceManifest,
  packageDirectory: string,
  built: {
    backend: boolean;
    renderer: boolean;
    themes?: string[];
    skills?: QuarkSkill[];
    contract?: string;
  },
  operations: QuarkManifest["operations"],
  /** What the build read from `ui/views.ts`, when the quark has one. */
  read: Pick<QuarkManifest, "views" | "cards" | "gluons"> | undefined,
  declarations: QuarkDeclarations = {},
) {
  const has = (file: string) => probePresent(() => access(join(packageDirectory, file)));
  const problems = partsProblems(
    {
      backend: built.backend,
      renderer: built.renderer,
      themes: Boolean(built.themes?.length),
      skills: Boolean(built.skills?.length),
    },
    {
      window: source.window !== undefined,
      backgrounds: source.backgrounds !== undefined,
      settingsPages: source.settingsPages !== undefined,
      secrets: source.secrets !== undefined,
    },
  );
  if (problems.length) throw new Error(`${source.id}: ${problems.join("; ")}`);
  const { bundleExternals: _externals, window: size, ...own } = source;
  const manifest = {
    ...declarations,
    ...own,
    ...(built.backend ? { backend: QUARK_PACKAGE.backend } : {}),
    ...(built.renderer ? { renderer: QUARK_PACKAGE.renderer } : {}),
    ...(built.renderer && size ? { window: { width: size.width, height: size.height } } : {}),
    ...((yield* has(QUARK_PACKAGE.styles)) ? { styles: [QUARK_PACKAGE.styles] } : {}),
    icon: QUARK_PACKAGE.icon,
    ...(built.themes?.length ? { themes: built.themes } : {}),
    ...(built.skills?.length ? { skills: built.skills } : {}),
    ...(built.contract ? { contract: built.contract } : {}),
    ...(read?.views ? { views: read.views } : {}),
    ...(read?.cards ? { cards: read.cards } : {}),
    ...(read?.gluons ? { gluons: read.gluons } : {}),
    operations,
  };
  for (const row of manifest.settingRows ?? []) {
    if (!row.required) continue;
    if (row.kind !== "secret" || !row.secret)
      throw new Error(`${row.key}: only a secret may be required`);
    if (row.required !== true)
      for (const action of row.required)
        if (!source.permissions?.some(({ id }) => id === action))
          throw new Error(`${row.key}: required action ${action} is not declared in quark.json`);
  }
  // Checked here so a bad package fails its build, not its installation.
  return yield* checked(() => parseManifest(manifest));
});

/** Whether a folder holds a built package rather than a quark's source: a
 * built quark.json names the parts the build derives, its icon among them,
 * which a source's may not. */
export const isBuiltPackage = Effect.fn("isBuiltPackage")(function* (directory: string) {
  return yield* Effect.gen(function* () {
    const raw = fieldsOf(
      parseJson(yield* Effect.promise(() => readFile(join(directory, QUARK_FILE), "utf8"))),
    );
    if (!raw || !("icon" in raw)) return false;
    // Only the build writes `matter/`; a source that states a derived field is
    // a source, and its build says which field to remove.
    return (yield* Effect.promise(() =>
      stat(join(directory, QUARK_PACKAGE.directory)),
    )).isDirectory();
  }).pipe(recover(() => Effect.succeed(false)));
});
