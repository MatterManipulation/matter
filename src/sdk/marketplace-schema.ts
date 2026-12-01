import { MARKETPLACE_LIMITS } from "./marketplace.ts";
import {
  MARKETPLACE_FILE,
  REPOSITORY_FOLDER_MAX,
  REPOSITORY_FOLDER_PATTERN,
  repositorySegments,
} from "./marketplace-rules.ts";

/** A folder inside a repository, as a Git source names it: plain segments,
 * never `.` or `..`. A marketplace folder that isn't one can't be installed. */
export const repositoryFolderSchema = Schema.String.check(
  Schema.isMaxCodePoints(REPOSITORY_FOLDER_MAX),
)
  .check(
    Schema.isPattern(REPOSITORY_FOLDER_PATTERN, {
      message: "A folder inside the repository, such as quarks/reports",
    }),
  )
  .check(Schema.makeFilter(repositorySegments));

import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { manifestObject } from "./build/manifest.ts";
import { parseSourceManifest, QUARK_FILE, SourceProblems } from "./build/source-manifest.ts";
import { stripObject } from "./build/strip-object.ts";
import { DATE_VERSION } from "./date-version.ts";
import type { QuarkSummary } from "./desktop.ts";
import { problemText } from "./errors.ts";
import { declaredKit, kitStanding } from "./kit-version.ts";

import type { Parsed } from "./marketplace.ts";

// A marketplace is a Git repository of quarks. What counts as a quark in one,
// and what its creator may show beside it, is decided here, from the
// repository's tree alone: Matter reads that tree from Git's objects and the
// website's Worker from GitHub's API, and both list the same quarks.

/** A list's entry as this Matter reads it: a repository's Git URL, which
 * follows its default branch; a pin, the exact commit and Git's ID of the
 * quark's tree there (`path`'s folder, else the root), with the kit its
 * quark.json names when the list says it; one refused, with why; or one in
 * a shape a later Matter reads. */
export type ListEntry =
  | { kind: "url"; url: string }
  | { kind: "pin"; url: string; commit: string; tree: string; kit?: string; path?: string }
  | { kind: "refused"; url?: string; problem: string }
  | { kind: "unknown"; url?: string };

export interface MarketplaceManifest {
  name: string;
  description?: string;
  /** For a list, its entries in the order it shows them. */
  quarks?: ListEntry[];
}

const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** A marketplace's own name and line, its format's version, and, for a
 * list, its entries. Fields this Matter doesn't know are dropped, and each
 * entry is read on its own, so one this Matter refuses is that entry's
 * problem alone. */
const marketplaceManifestSchema = stripObject(
  Schema.Struct({
    name: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(60)),
    description: Schema.optional(
      Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(200)),
    ),
    version: Schema.optional(Schema.Literal(1)),
    quarks: Schema.optional(
      Schema.Array(Schema.Unknown).check(Schema.isMaxLength(MARKETPLACE_LIMITS.listed)),
    ),
  }),
);

const pinSchema = stripObject(
  Schema.Struct({
    url: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(2048)),
    commit: Schema.String.check(Schema.isPattern(OBJECT_ID, { message: "Not a commit's ID" })),
    tree: Schema.String.check(Schema.isPattern(OBJECT_ID, { message: "Not a tree's ID" })),
    kit: Schema.optional(
      Schema.String.check(Schema.isPattern(DATE_VERSION, { message: "Not a kit's version" })),
    ),
    path: Schema.optional(repositoryFolderSchema),
  }),
);

function listEntry(raw: unknown): ListEntry {
  if (typeof raw === "string") return { kind: "url", url: raw };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { kind: "unknown" };
  const named = "url" in raw && typeof raw.url === "string" ? { url: raw.url } : {};
  if (!("commit" in raw) || !("tree" in raw))
    return {
      kind: "refused",
      ...named,
      problem: "A pinned entry names both its commit and its tree",
    };
  const pin = Schema.decodeUnknownResult(pinSchema)(raw);
  return Result.isSuccess(pin)
    ? { kind: "pin", ...pin.success }
    : { kind: "refused", ...named, problem: problemText(pin.failure) };
}

/** A marketplace's `marketplace.json`, or why it can't be read: one of a
 * later version is refused whole, as needing a newer Matter. */
export function parseMarketplaceManifest(
  text: string,
): Parsed<MarketplaceManifest> | { ok: false; newer: true; problem: string } {
  const raw = parseJson(text, MARKETPLACE_FILE);
  if (!raw.ok) return raw;
  const version =
    raw.value !== null && typeof raw.value === "object" && "version" in raw.value
      ? raw.value.version
      : undefined;
  if (typeof version === "number" && Number.isInteger(version) && version > 1)
    return { ok: false, newer: true, problem: "This marketplace needs a newer Matter" };
  const parsed = Schema.decodeUnknownResult(marketplaceManifestSchema)(raw.value);
  if (Result.isFailure(parsed))
    return {
      ok: false,
      problem: `${MARKETPLACE_FILE} doesn't fit: ${problemText(parsed.failure)}`,
    };
  const { name, description, quarks } = parsed.success;
  return {
    ok: true,
    value: {
      name,
      ...(description === undefined ? {} : { description }),
      ...(quarks === undefined ? {} : { quarks: quarks.map(listEntry) }),
    },
  };
}

/** What every kit's quark.json says, read leniently from one written for a newer kit. */
const everyKit = stripObject(
  manifestObject.mapFields(Struct.pick(["id", "title", "version", "description", "platforms"])),
);

/** A quark's entry in a marketplace, from its quark.json as the build reads it. */
export function parseQuarkSummary(text: string): Parsed<Omit<QuarkSummary, "icon">> {
  const raw = parseJson(text, QUARK_FILE);
  if (!raw.ok) return raw;
  try {
    // A source written for a newer kit may hold fields this Matter doesn't
    // know: its listing reads only the fields every kit has, and says it needs
    // a newer Matter.
    const newer = kitStanding(raw.value) === "newer";
    const { id, title, version, description, platforms, kit } = newer
      ? { ...Schema.decodeUnknownSync(everyKit)(raw.value), kit: declaredKit(raw.value) }
      : parseSourceManifest(raw.value);
    return {
      ok: true,
      value: {
        id,
        title,
        version,
        summary: description,
        ...(platforms ? { platforms } : {}),
        ...(kit ? { kit } : {}),
      },
    };
  } catch (error) {
    const problems = error instanceof SourceProblems ? error.problems : [problemText(error)];
    return { ok: false, problem: `${QUARK_FILE} doesn't fit: ${problems.join("; ")}` };
  }
}

function parseJson(text: string, file: string): Parsed<unknown> {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, problem: `${file} isn't JSON: ${problemText(error)}` };
  }
}
