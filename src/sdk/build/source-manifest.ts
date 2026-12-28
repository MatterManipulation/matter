import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { issuesText } from "../errors.ts";
import {
  fieldProblems,
  guide,
  guidesOf,
  manifestObject,
  settingsPage,
  settingsPagesOf,
} from "./manifest.ts";

// What a quark's source folder holds, read from text alone: no file system
// here, so a marketplace's reader and the website's Worker parse a quark.json
// exactly as Matter's build does.

/** A quark's manifest, one flat object: in its source folder what a person
 * writes, and in its built package that with every field the build derived. */
export const QUARK_FILE = "quark.json";

/** Where the build finds a quark's parts in its folder, by convention, so no
 * manifest states them. Each part is optional; a quark has a backend, a UI,
 * themes or skills. */
export const QUARK_SOURCE = {
  backend: "src/index.ts",
  renderer: "ui/index.tsx",
  /** Exports `views = defineViews(…)`: a window's places, the quark's cards
   * and its gluon kinds, which the build reads without running the UI. */
  views: "ui/views.ts",
  icon: "icon.svg",
  skills: "skills",
  /** `themes/<name>/colors.toml`, one folder per theme. */
  themes: "themes",
  /** A provider's contract for other quarks, a package named `@matter/<id>`. */
  contract: "public",
} as const;

const shape = manifestObject.fields;

/** What a person writes in `quark.json`: everything with no convention. */
const sourceSchema = Schema.Struct({
  id: shape.id,
  title: shape.title,
  version: shape.version,
  kit: shape.kit,
  description: shape.description,
  platforms: shape.platforms,
  // As written: a key either doesn't name is refused, as in `window`.
  settingsPages: settingsPagesOf(settingsPage),
  guides: guidesOf(guide),
  permissions: shape.permissions,
  secrets: shape.secrets,
  files: shape.files,
  backgrounds: shape.backgrounds,
  /** How a UI's windows open; a quark with no window, or no UI, leaves it out. */
  window: Schema.optional(
    Schema.Struct({
      width: Schema.Int.check(Schema.isGreaterThanOrEqualTo(300)).check(
        Schema.isLessThanOrEqualTo(2400),
      ),
      height: Schema.Int.check(Schema.isGreaterThanOrEqualTo(200)).check(
        Schema.isLessThanOrEqualTo(1600),
      ),
    }).mapFields(Struct.map(Schema.mutableKey)),
  ),
  /** Packages left out of the bundle besides those that load a compiled
   * addon, which the build finds: one the quark runs as a program from its
   * folder, or that reads its own files. Each is one of the quark's
   * dependencies, which its package carries whole from disk. */
  bundleExternals: Schema.optional(
    Schema.mutable(
      Schema.Array(
        Schema.String.check(
          Schema.isPattern(/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/, {
            message: "an npm package's name",
          }),
        ),
      ),
    ),
  ),
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(
    Schema.makeFilter((fields) => fieldProblems(fields).map((issue) => ({ path: [], issue }))),
  );
export type SourceManifest = typeof sourceSchema.Type;

const DERIVED = [
  "backend",
  "renderer",
  "styles",
  "icon",
  "themes",
  "contract",
  "operations",
  "views",
  "cards",
  "gluons",
  "services",
  "settingRows",
  "commands",
  "exports",
  "optionalDependencies",
  "forks",
  "builtWith",
  "runtime",
];

/** Every problem a quark's source has, each said once, so one round of fixes
 * is enough. */
export class SourceProblems extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(problems.join("; "));
    this.problems = problems;
  }
}

export const fieldsOf = (raw: unknown): Record<string, unknown> | undefined =>
  raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;

/** Reads a source `quark.json`, refusing the fields the build derives so each
 * has one source: the files present, the conventions above, or the code. All
 * its problems are named at once. */
export function parseSourceManifest(raw: unknown): SourceManifest {
  const fields = fieldsOf(raw);
  const derived = fields ? DERIVED.filter((field) => field in fields) : [];
  const problems = derived.map((field) =>
    field === "icon"
      ? `the icon is ${QUARK_SOURCE.icon} beside ${QUARK_FILE}; remove icon`
      : `${field} is derived by the build; remove it from ${QUARK_FILE}`,
  );
  // A derived field is named above; the schema reads the rest.
  const parsed = Schema.decodeUnknownResult(sourceSchema, {
    onExcessProperty: "error",
    errors: "all",
  })(
    fields
      ? Object.fromEntries(Object.entries(fields).filter(([field]) => !derived.includes(field)))
      : raw,
  );
  if (Result.isFailure(parsed)) problems.push(issuesText(parsed.failure));
  if (problems.length || Result.isFailure(parsed)) throw new SourceProblems(problems);
  return parsed.success;
}

/** What a quark's parts need of each other: a backend, a UI, themes or skills,
 * a UI for a window to open, backgrounds to draw or settings pages to show,
 * and a backend for secrets to keep. A UI with no window still draws its
 * settings pages, backgrounds, cards, gluons and Controller. */
export function partsProblems(
  parts: { backend: boolean; renderer: boolean; themes: boolean; skills: boolean },
  fields: { window?: unknown; backgrounds?: unknown; settingsPages?: unknown; secrets?: unknown },
): string[] {
  return [
    ...(!parts.backend && !parts.renderer && !parts.themes && !parts.skills
      ? [
          `a quark has a backend (${QUARK_SOURCE.backend}), a UI (${QUARK_SOURCE.renderer}), themes (${QUARK_SOURCE.themes}/) or skills (${QUARK_SOURCE.skills}/)`,
        ]
      : []),
    ...(!parts.renderer && fields.window !== undefined
      ? [`window is for a UI, and there is no ${QUARK_SOURCE.renderer}`]
      : []),
    ...(!parts.renderer && fields.backgrounds !== undefined
      ? [`backgrounds are drawn by a UI, and there is no ${QUARK_SOURCE.renderer}`]
      : []),
    ...(!parts.renderer && fields.settingsPages !== undefined
      ? [`settingsPages are a UI's, and there is no ${QUARK_SOURCE.renderer}`]
      : []),
    ...(!parts.backend && fields.secrets !== undefined
      ? [`secrets are kept by a backend, and there is no ${QUARK_SOURCE.backend}`]
      : []),
  ];
}
