import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { type CallTarget, idOf, type QuarkIdentity } from "../contract/quark-identity.ts";
import { manifestObject, manifestSchema, parseManifest } from "../sdk/build/manifest.ts";
import { QUARK_PACKAGE } from "../sdk/build/package-manifest.ts";
import { QUARK_FILE } from "../sdk/build/source-manifest.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import { issuesText, type Problem, problemText } from "../sdk/errors.ts";
import { byName, fileCause, missingFile, portable, removeTree, replace } from "../sdk/files.ts";
import { OFFICIAL_MARKETPLACE } from "../sdk/marketplace.ts";
import { quarkIdSchema } from "../sdk/quark-id.ts";
import { platformRefusal } from "../sdk/quark-platforms.ts";
import {
  diskFull,
  fileFailure,
  type HomeFileUnreadable,
  namesIn,
  type QuarkDiskFull,
  type Unsaved,
  writeFailure,
} from "./file.ts";
import { Home } from "./home.ts";
import { HomeFiles } from "./home-files.ts";
import { type Marketplace, marketplaceFormat, marketplaceSchema } from "./marketplaces.ts";

const objectId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/));
const named = Schema.String.check(Schema.isMinLength(1));

/** Where an installed package came from. A Git source is the exact commit
 * that was reviewed and built; it follows EITHER a marketplace `list`'s pin
 * (Matter's official marketplace or a third-party list, with no `ref`) OR a
 * Git `ref` (a branch, tag or commit, with no `list`), never both. `path` is
 * the quark's folder in the repository (absent: the root), and `tree` is
 * Git's ID of that folder at `commit`: a newer commit is an update only when
 * it changes the folder. `matter`: it comes with Matter, which installs the
 * package it ships as it starts (`installer/preinstalled.ts`). */
const gitRefFields = {
  url: named,
  ref: named,
  path: Schema.optional(named),
  commit: objectId,
  tree: objectId,
};
const gitListFields = {
  url: named,
  path: Schema.optional(named),
  list: marketplaceSchema,
  commit: objectId,
  tree: objectId,
};
const upstreamSchema = Schema.Union([
  Schema.Struct({ ...gitRefFields, version: Schema.String, title: named }),
  Schema.Struct({ ...gitListFields, version: Schema.String, title: named }),
]);
/** A folder's quark may record what it was changed from (`upstream`): the
 * Git source it replaced, or the update brought into it last, with that
 * version. Matter sets it, never what an agent writes. */
const quarkSourceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("folder"),
    path: named,
    upstream: Schema.optional(upstreamSchema),
  }),
  Schema.Struct({ kind: Schema.Literal("matter") }),
  Schema.Struct({ kind: Schema.Literal("git"), ...gitRefFields }),
  Schema.Struct({ kind: Schema.Literal("git"), ...gitListFields }),
]);
interface GitBase {
  url: string;
  path?: string;
  commit: string;
  tree: string;
}
export type GitFields =
  | (GitBase & { ref: string; list?: undefined })
  | (GitBase & { list: Marketplace; ref?: undefined });
/** What a changed quark was made from: a Git source, and the original's
 * version and title there. */
export type Upstream = GitFields & { version: string; title: string };
export type QuarkSource =
  | { kind: "folder"; path: string; upstream?: Upstream }
  | { kind: "matter" }
  | ({ kind: "git" } & GitFields);
export type GitQuarkSource = Extract<QuarkSource, { kind: "git" }>;

/** What a stored Git source follows for updates: Matter's official
 * marketplace listing, a third-party marketplace list's pin, or a Git ref. */
export type FollowedSource =
  | { readonly kind: "official" }
  | { readonly kind: "list"; readonly list: Marketplace }
  | { readonly kind: "ref"; readonly ref: string };

/** The one decision of what a stored Git source follows. */
export function sourceFollows(
  source:
    | { readonly ref: string; readonly list?: undefined }
    | { readonly list: Marketplace; readonly ref?: undefined },
): FollowedSource {
  if (source.list !== undefined)
    return source.list.url === OFFICIAL_MARKETPLACE.url && source.list.ref === undefined
      ? { kind: "official" }
      : { kind: "list", list: source.list };
  return { kind: "ref", ref: source.ref };
}

/** A quark is its ID together with this: the same key means the same place,
 * whatever the commit or ref. */
function sourceIdentity(source: QuarkSource): string {
  if (source.kind === "folder") return `folder:${source.path}`;
  if (source.kind === "matter") return "matter";
  return gitIdentity(source);
}
const gitIdentity = (source: { url: string; path?: string | undefined }) =>
  `git:${source.url}:${source.path ?? ""}`;

interface InstalledPackage {
  manifest: QuarkManifest;
  enabled: boolean;
  directory: string;
  /** The package's content hash. Asset URLs carry it, so a changed package is
   * never served to the renderer from its cache under the old one's URL. */
  revision: string;
  /** This installation of the quark: minted when its ID is installed, kept
   * through updates, so a quark installed again after a removal is another
   * one, whatever its source and package. */
  readonly installation: string;
  source: QuarkSource;
}
/** An installed quark. `error` says why it can't run; with `rebuild`, it is
 * that its package was built for another `runtime`, which Matter builds again
 * from its source, or that this build failed: nothing reads or runs that package. */
export type InstalledQuark = InstalledPackage &
  ({ error?: string; rebuild?: undefined } | { error: string; rebuild: { failed?: Problem } });
const isHash = (text: string) => /^[a-f0-9]{64}$/.test(text);
const hash = Schema.String.check(Schema.makeFilter(isHash));
// Each entry's manifest is kept as it was installed and read on its own
// (`entryManifest`): one this Matter's rules refuse leaves that quark
// unavailable, saying why, never the whole registry unreadable, until Matter
// builds it again from its source if another Matter built it (`rebuilds`).
const registrySchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    hash,
    manifest: Schema.Record(Schema.String, Schema.Unknown),
    source: quarkSourceSchema,
    enabled: Schema.Boolean,
    installation: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)),
  }),
);

/** What a person sees of a quark and allowed it, which a stored manifest
 * Matter's rules refuse still gives: its windows, settings pages and menu row
 * stay and say it can't run, and its update's review compares with the
 * allowed actions it declared, the ones the person granted or left off. */
const SHOWN = [
  "title",
  "version",
  "description",
  "icon",
  "renderer",
  "styles",
  "window",
  "views",
  "settingsPages",
  "permissions",
] as const satisfies readonly (keyof QuarkManifest)[];

/** An entry's manifest as Matter's rules read it now, or why it can't run
 * under them, with what the person sees of it (`SHOWN`), each field where its
 * own schema reads it. A refused one names no `runtime`: whatever it was
 * built for, this Matter doesn't run it, so Matter builds it again
 * (`builtElsewhere`), as when an epoch bump that a tightened manifest schema
 * needed was missed. */
function entryManifest(
  quarkId: string,
  stored: Record<string, unknown>,
): { manifest: QuarkManifest; problem?: string } {
  const parsed = Schema.decodeUnknownResult(manifestSchema, {
    onExcessProperty: "error",
    errors: "all",
  })(stored);
  if (Result.isSuccess(parsed) && parsed.success.id === quarkId)
    return { manifest: parsed.success };
  const shown: Partial<Pick<QuarkManifest, (typeof SHOWN)[number]>> = Object.fromEntries(
    SHOWN.flatMap((key) => {
      const read = Schema.decodeUnknownResult(manifestObject.fields[key], {
        onExcessProperty: "error",
      })(stored[key]);
      return Result.isSuccess(read) && read.success !== undefined ? [[key, read.success]] : [];
    }),
  );
  // The providers it named, by ID alone, so Matter builds it again after them.
  const providers = (key: string) => {
    const named = stored[key];
    if (typeof named !== "object" || named === null || Array.isArray(named)) return undefined;
    const ids = Object.keys(named).filter((id) => Schema.is(quarkIdSchema)(id));
    return ids.length ? Object.fromEntries(ids.map((id) => [id, {}])) : undefined;
  };
  const optionalDependencies = providers("optionalDependencies");
  return {
    manifest: {
      id: quarkId,
      title: quarkId,
      version: "",
      kit: "",
      description: "",
      icon: "",
      operations: [],
      ...shown,
      ...(optionalDependencies ? { optionalDependencies } : {}),
    },
    problem: `Its installed package doesn't fit Matter's rules (${
      Result.isSuccess(parsed) ? `its ID isn't ${quarkId}` : issuesText(parsed.failure)
    }). Install it again.`,
  };
}
interface RegistryEntry {
  readonly hash: string;
  readonly enabled: boolean;
  readonly installation: string;
  readonly manifest: Record<string, unknown>;
  readonly source: QuarkSource;
}
type Registry = Readonly<Record<string, RegistryEntry>>;
/** A Git source's own fields alone, as a changed quark's `upstream` holds them too. */
export const gitFormat = (source: GitFields): GitFields =>
  source.list !== undefined
    ? {
        url: source.url,
        ...(source.path === undefined ? {} : { path: source.path }),
        list: marketplaceFormat(source.list),
        commit: source.commit,
        tree: source.tree,
      }
    : {
        url: source.url,
        ref: source.ref,
        ...(source.path === undefined ? {} : { path: source.path }),
        commit: source.commit,
        tree: source.tree,
      };
const sourceFormat = (source: QuarkSource): typeof quarkSourceSchema.Type =>
  source.kind === "folder"
    ? {
        kind: "folder",
        path: source.path,
        ...(source.upstream
          ? {
              upstream: {
                ...gitFormat(source.upstream),
                version: source.upstream.version,
                title: source.upstream.title,
              },
            }
          : {}),
      }
    : source.kind === "matter"
      ? { kind: "matter" }
      : { kind: "git", ...gitFormat(source) };
/** A copy of the entries, each in its stored shape: the same both ways, from
 * the file and to it, so nothing shared with a caller is written or kept. */
const copied = (registry: Registry): Registry =>
  Object.fromEntries(
    Object.entries(registry).map(([id, entry]) => [
      id,
      {
        hash: entry.hash,
        enabled: entry.enabled,
        installation: entry.installation,
        manifest: structuredClone(entry.manifest),
        source: sourceFormat(entry.source),
      },
    ]),
  );
/** The entry under exactly that ID: one a later Matter refuses can still be
 * turned off or removed. */
const entryOf = (registry: Registry, quarkId: string) =>
  Object.hasOwn(registry, quarkId) ? registry[quarkId] : undefined;
const FILE = "installed.json";
/** The content hash of a package directory, its revision once installed:
 * every file's path, whether its owner may run it, its size and its bytes,
 * each file read a part at a time, however large. A helper made a program
 * with the same bytes is another package, so the stored copy becomes one. */
export const packageHash = Effect.fn("packageHash")(function* (directory: string) {
  const hash = createHash("sha256");
  const visit = Effect.fn(function* (path: string): Effect.fn.Return<void, PackageUnreadable> {
    const entries = yield* Effect.tryPromise({
      try: () => readdir(join(directory, path), { withFileTypes: true }),
      catch: unreadable,
    });
    for (const entry of entries.sort(byName)) {
      const relative = portable(join(path, entry.name));
      if (entry.isDirectory()) yield* visit(relative);
      else if (entry.isFile()) {
        const file = join(directory, relative);
        const { mode, size } = yield* Effect.tryPromise({
          try: () => stat(file),
          catch: unreadable,
        });
        hash.update(`${relative.length}:${relative}:${mode & 0o100 ? "x" : "-"}${size}:`);
        yield* Stream.fromAsyncIterable(createReadStream(file), unreadable).pipe(
          Stream.runForEach((part) =>
            Effect.sync(() => {
              hash.update(part);
            }),
          ),
        );
      } else
        return yield* unreadable(
          new Error("Quark packages must contain only regular files and directories"),
        );
    }
  });
  yield* visit("");
  return hash.digest("hex");
});
/** Reads a built package's `quark.json` and checks what its schema can't:
 * that every file it names is there. */
export const readManifest = Effect.fn("readManifest")(function* (directory: string) {
  const text = yield* Effect.tryPromise({
    try: () => readFile(join(directory, QUARK_FILE), "utf8"),
    catch: unreadable,
  });
  const manifest = yield* Effect.try({
    // The parser's own error words are part of the package's failure.
    // @effect-diagnostics-next-line globalJsonInEffect:off
    try: () => parseManifest(JSON.parse(text)),
    catch: unreadable,
  });
  for (const file of [
    ...(manifest.backend ? [manifest.backend.entry] : []),
    ...(manifest.renderer ? [manifest.renderer] : []),
    manifest.icon,
    ...(manifest.styles ?? []),
    ...(manifest.themes ?? []).map((name) => `${QUARK_PACKAGE.themes}/${name}/colors.toml`),
    ...(manifest.contract ? [`${QUARK_PACKAGE.contract}/package.json`] : []),
  ]) {
    const isFile = yield* Effect.tryPromise({
      try: () => stat(join(directory, file)),
      catch: unreadable,
    }).pipe(
      Effect.map((found) => found.isFile()),
      // The stable package-level error is more useful than an absolute staging path.
      Effect.catch(() => Effect.succeed(false)),
    );
    if (!isFile) return yield* unreadable(new Error(`Missing package entrypoint: ${file}`));
  }
  return manifest;
});
/** Whether installing from `source` is refused: an ID installed from one place
 * isn't overwritten from another by accident, as by an agent's new quark that
 * took an ID in use. An install that means to replace it says so. */
export function identityConflict(installed: { source: QuarkSource }, source: QuarkSource): boolean {
  return sourceIdentity(installed.source) !== sourceIdentity(source);
}

/** Whether installing from `source` over `installed` makes it the person's
 * own version of that same quark: a folder that records, as what it was
 * changed from, the Git source it replaces. The allowed actions the person
 * decided for it that it still declares stay as they are; a replacement from
 * anywhere else starts with every action off. */
export function ownVersion(installed: QuarkSource, source: QuarkSource): boolean {
  return (
    installed.kind === "git" &&
    source.kind === "folder" &&
    source.upstream !== undefined &&
    gitIdentity(source.upstream) === gitIdentity(installed)
  );
}

/** Where a quark came from, as people read it. */
export function sourceText(source: QuarkSource): string {
  if (source.kind === "folder") return source.path;
  if (source.kind === "matter") return "Matter";
  return `${source.url}${source.path ? ` (${source.path})` : ""}`;
}

/** `installedFrom`: where the installed one came from (`sourceText`). */
class QuarkIdTakenError extends matterFailure<QuarkIdTakenError>()("QUARK_ID_TAKEN", {
  fields: { title: Schema.String, installedFrom: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} is already installed from somewhere else`,
  guidance: "Remove the installed one first.",
  agentGuidance: ({ installedFrom }) =>
    `It is installed from ${installedFrom}. Give this quark another ID, or remove the installed one first.`,
}) {}

/** A quark Matter comes with can be turned off, never removed or replaced: the
 * person always sees what Matter is made of. */
export class QuarkComesWithMatterError extends matterFailure<QuarkComesWithMatterError>()(
  "QUARK_COMES_WITH_MATTER",
  {
    fields: { title: Schema.String },
    unsent: ["title"],
    message: ({ title }) => `${title} comes with Matter. You can turn it off but not replace it`,
    guidance: "Turn it off in Settings → Quarks.",
    agentGuidance: "A quark of your own takes another ID.",
  },
) {}

/** Why another source can't take the ID `installed` holds. */
export function idTakenError(installed: {
  title: string;
  source: QuarkSource;
}): QuarkComesWithMatterError | QuarkIdTakenError {
  return installed.source.kind === "matter"
    ? new QuarkComesWithMatterError({ title: installed.title })
    : new QuarkIdTakenError({
        title: installed.title,
        installedFrom: sourceText(installed.source),
      });
}

/** The installed entry is not the one the person reviewed; nothing was
 * changed. `title` is what the person knows it by: its title, or "That quark"
 * once it is gone. */
export class QuarkChangedError extends matterFailure<QuarkChangedError>()("QUARK_CHANGED", {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} changed since you looked at it; nothing was done`,
  guidance: "Look at it again, then try again.",
}) {}

/** What an install was asked for, from when the person saw it or chose it
 * to the registry's change: the quark, by ID, and what held that ID then.
 * `over` null: nothing did. Else that installation, at `revision` when its
 * package was what they saw; without one, at whatever package it has by
 * then, as for a folder asked with no review, whose own install asked just
 * before lands first. */
export interface InstallTarget {
  id: string;
  over: { installation: string; revision?: string } | null;
}

/** Whether what holds a quark's ID now, `held` (none: undefined), is still
 * what an install was asked over. */
export const stillHeld = (
  held: { installation: string; revision: string } | undefined,
  over: InstallTarget["over"],
): boolean =>
  over === null
    ? held === undefined
    : held?.installation === over.installation &&
      (over.revision === undefined || held.revision === over.revision);

/** The source holds another quark than the install was asked for; nothing
 * was installed. */
export class QuarkHoldsAnotherError extends matterFailure<QuarkHoldsAnotherError>()(
  "QUARK_CHANGED",
  {
    fields: { found: Schema.String, asked: Schema.String },
    message: ({ found, asked }) =>
      `Its source now holds ${found}, not ${asked}; nothing was installed`,
    guidance: "Install it again, to be asked about what it holds now.",
  },
) {}

/** A quark that doesn't run on this computer. */
/** `description`: why not, as `platformRefusal` says it. */
export class QuarkPlatformUnsupported extends matterFailure<QuarkPlatformUnsupported>()(
  "QUARK_PLATFORM_UNSUPPORTED",
  {
    fields: { description: Schema.String },
    unsent: ["description"],
    message: ({ description }) => description,
  },
) {}

/** A package that doesn't read as one: a file it names is missing, or its
 * `quark.json` doesn't fit. */
class PackageUnreadable extends Data.TaggedError("PackageUnreadable")<{ cause: unknown }> {}
const unreadable = (cause: unknown) => new PackageUnreadable({ cause });
/** A package Matter built or ships that doesn't read is a bug in what made it. */
const builtWrong = <A, E, R>(read: Effect.Effect<A, E | PackageUnreadable, R>) =>
  Effect.catchIf(
    read,
    (failure): failure is PackageUnreadable => failure instanceof PackageUnreadable,
    ({ cause }) => Effect.die(cause),
  );

/** What installs left being copied couldn't be deleted: the next start tries again. */
export class LeftoversKept extends Data.TaggedError("LeftoversKept")<{ cause: unknown }> {}

const removed = (path: string) =>
  removeTree(path).pipe(Effect.catch((failure) => Effect.die(fileCause(failure))));
/** A write into the packages' folder, at `path`: a full disk is
 * `QUARK_DISK_FULL`, as a quark's files say it, anything else the home's
 * write failure. */
const writing = <A>(path: string, work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => diskFull(error) ?? writeFailure(path, error) });

/** An install's copy, in the packages' folder until it has its hash. */
const STAGING_PREFIX = ".install-";

export interface InstallOptions<E = never> {
  /** Where the package came from: by default, the folder it was copied from. */
  readonly source?: QuarkSource;
  /** Binds the change to what was asked: a package of another ID, or an ID
   * that anything else holds by now, installs nothing. */
  readonly target: InstallTarget;
  /** Lets it replace the quark installed under its ID from another source,
   * which keeps its installation, unless that quark comes with Matter. It
   * runs with that installation, and the allowed actions whose decisions
   * stay (`kept`: the new package's, for the person's own version, else
   * none), before the registry records the new package, and one that fails
   * installs nothing; what it holds in its scope is released once the
   * registry is written, or failed to be. */
  readonly replace?: (
    installation: string,
    kept: readonly string[],
  ) => Effect.Effect<void, E, Scope.Scope>;
}

export type InstallRefused =
  | QuarkPlatformUnsupported
  | QuarkChangedError
  | QuarkHoldsAnotherError
  | QuarkComesWithMatterError
  | QuarkIdTakenError;

/**
 * The quarks installed in Matter's home: `installed.json`, and their packages
 * in `packages/`, each under its content hash. Main is their one writer,
 * since one Matter runs on a home at a time, and a change reads the list and
 * writes it whole, so changes run one at a time, each once every change asked
 * before it has settled. Every read reads the disk.
 */
export class InstalledQuarks extends Context.Service<
  InstalledQuarks,
  {
    /** Every installed quark, each checked against its package. */
    readonly load: Effect.Effect<InstalledQuark[], HomeFileUnreadable>;
    /** The quark installed under `quarkId`, checked as `load` checks each. */
    readonly loadOne: (
      quarkId: string,
    ) => Effect.Effect<InstalledQuark | undefined, HomeFileUnreadable>;
    /** `load`, for what shows the quarks whatever happened: a list that can't
     * be read is none, with why for the person and for Matter's log. */
    readonly loadForMatter: Effect.Effect<{
      quarks: InstalledQuark[];
      error?: string;
      report?: string;
    }>;
    /** Copies a built package into the content-addressed store and records
     * it. A package it replaces goes at the next `collectPackages`. */
    readonly install: <E = never>(
      directory: string,
      options: InstallOptions<E>,
    ) => Effect.Effect<
      QuarkManifest,
      InstallRefused | HomeFileUnreadable | Unsaved | QuarkDiskFull | E
    >;
    /** Removes the entry installed at `revision`, and from `source` when the
     * person was shown where it came from; one that changed since is refused,
     * and so is one Matter comes with. Its data folder (`quark-data.ts`) is
     * not touched here; its packages go at the next `collectPackages`. */
    readonly remove: (
      identity: QuarkIdentity,
      source?: QuarkSource,
    ) => Effect.Effect<
      void,
      QuarkChangedError | QuarkComesWithMatterError | HomeFileUnreadable | Unsaved
    >;
    /** Turns the quark on or off: by its ID, whatever package of it is
     * installed, or only while `target`'s installation and package are. */
    readonly setEnabled: (
      target: CallTarget,
      enabled: boolean,
    ) => Effect.Effect<void, QuarkChangedError | HomeFileUnreadable | Unsaved>;
    /** Removes every quark from source matter that `shipped` doesn't name:
     * one a later Matter no longer comes with, which nothing else may remove.
     * Its data folder stays, and its packages go at the next
     * `collectPackages`. Answers the titles it removed. */
    readonly forgetUnshipped: (
      shipped: readonly string[],
    ) => Effect.Effect<string[], HomeFileUnreadable | Unsaved>;
    /** Deletes the stored packages no registry entry uses, except `keep`:
     * the revisions the quark host runs now. */
    readonly collectPackages: (keep: Iterable<string>) => Effect.Effect<void, HomeFileUnreadable>;
    /** Deletes what installs a crash ended left being copied. Only as Matter
     * starts, before anything installs: at any other time one may be running. */
    readonly collectInstallLeftovers: Effect.Effect<void, LeftoversKept>;
    /** Runs `use` while no change to the registry or its packages runs, so
     * the packages it reads stay where they are: a build copying a provider's
     * contract can't lose it to a collection meanwhile. */
    readonly holdingPackages: <A, E, R>(use: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("@matter/InstalledQuarks") {
  static readonly layer: Layer.Layer<InstalledQuarks, never, Home | HomeFiles> = Layer.effect(
    InstalledQuarks,
    Effect.gen(function* () {
      const home = (yield* Home).path;
      const files = yield* HomeFiles;
      const packages = join(home, "packages");
      const changes = yield* Semaphore.make(1);
      const oneAtATime = changes.withPermits(1);
      // Closing the home waits for a change asked: it reads before it writes,
      // and the files must still be open when it does.
      yield* Effect.addFinalizer(() => oneAtATime(Effect.void));

      const read = Effect.gen(function* () {
        const format = yield* files.read(FILE, registrySchema);
        if (format) return copied(format);
        // A quark's data outlives its removal, and removing the last quark
        // leaves an empty list, so data with no list means the list was lost,
        // not a first use. It stops here because every store's collection
        // reads "not listed" as "gone": reading it as empty would delete
        // every quark's secrets and conversations.
        const data = join(home, "quarks");
        const kept = yield* Effect.tryPromise({
          try: () => readdir(data),
          catch: (error) => fileFailure(data, error),
        }).pipe(
          Effect.catchIf(
            (failure) => missingFile(failure.cause),
            () => Effect.succeed<string[]>([]),
          ),
        );
        if (kept.length > 0)
          return yield* fileFailure(join(home, FILE), new Error("It is missing"));
        return {};
      });
      const save = (registry: Registry) => files.write(FILE, registrySchema, copied(registry));

      const installedQuark = Effect.fnUntraced(function* (quarkId: string, entry: RegistryEntry) {
        const directory = join(packages, entry.hash);
        const { manifest, problem } = entryManifest(quarkId, entry.manifest);
        // Its files are hashed once, as it installs: an installed package
        // edited in place runs as edited, its revision still what was installed.
        const error =
          problem ??
          (yield* readManifest(directory).pipe(
            Effect.map((packaged) =>
              packaged.id !== quarkId || !isDeepStrictEqual(packaged, manifest)
                ? `Installed package changed: ${quarkId}`
                : undefined,
            ),
            Effect.catch(({ cause }) =>
              Effect.succeed(`Installed package unavailable: ${quarkId}: ${problemText(cause)}`),
            ),
          ));
        const quark: InstalledQuark = {
          manifest,
          enabled: entry.enabled,
          directory,
          revision: entry.hash,
          installation: entry.installation,
          source: entry.source,
          error,
        };
        return quark;
      });
      // Agents name tools globally; each quark's carry its prefix (`toolPrefix`, `tool-names.ts`), so none clash.
      const load = Effect.flatMap(read, (registry) =>
        Effect.forEach(Object.entries(registry), ([quarkId, entry]) =>
          installedQuark(quarkId, entry),
        ),
      );

      /** Puts the staged copy in the store under its hash, unless the same
       * package is there already, and records it; a refused or failed
       * install leaves no package behind. */
      const record = <E>(
        staging: string,
        hash: string,
        manifest: QuarkManifest,
        source: QuarkSource,
        options: InstallOptions<E>,
      ) =>
        Effect.gen(function* () {
          const registry = yield* read;
          const current = entryOf(registry, manifest.id);
          const held = current && { installation: current.installation, revision: current.hash };
          if (!stillHeld(held, options.target.over))
            return yield* Effect.fail(new QuarkChangedError({ title: manifest.title }));
          const replaced = current && identityConflict(current, source) ? current : undefined;
          if (replaced && (!options.replace || replaced.source.kind === "matter"))
            return yield* Effect.fail(
              idTakenError({
                title: entryManifest(manifest.id, replaced.manifest).manifest.title,
                source: replaced.source,
              }),
            );
          const destination = join(packages, hash);
          // The same package may be there already, unless a crash left part
          // of one under its name: that one is replaced.
          const there = yield* Effect.catch(packageHash(destination), () =>
            Effect.succeed(undefined),
          );
          const stored = Effect.gen(function* () {
            if (replaced && options.replace)
              yield* options.replace(
                replaced.installation,
                ownVersion(replaced.source, source)
                  ? (manifest.permissions ?? []).map(({ id }) => id)
                  : [],
              );
            yield* save({
              ...registry,
              [manifest.id]: {
                hash,
                enabled: current?.enabled ?? true,
                installation: current ? current.installation : randomUUID(),
                manifest: { ...manifest },
                source,
              },
            });
          }).pipe(Effect.scoped);
          if (there === hash) return yield* stored;
          yield* removed(destination);
          yield* replace(staging, destination).pipe(
            Effect.mapError(
              (failure) =>
                diskFull(fileCause(failure)) ?? writeFailure(destination, fileCause(failure)),
            ),
          );
          // Only a record that wasn't written: an install is never given up
          // part way (`install`), so no package the list names goes here.
          yield* Effect.onError(stored, () => removed(destination));
        });

      return {
        load,
        loadOne: Effect.fn("InstalledQuarks.loadOne")(function* (quarkId) {
          const entry = entryOf(yield* read, quarkId);
          return entry && (yield* installedQuark(quarkId, entry));
        }),
        loadForMatter: load.pipe(
          Effect.map((quarks) => ({ quarks })),
          Effect.catch((unreadable) =>
            Effect.succeed({
              quarks: [],
              error: "Matter can't read its list of installed quarks",
              report: [unreadable.code, unreadable.message, unreadable.report].join(": "),
            }),
          ),
        ),
        install: Effect.fn("InstalledQuarks.install")(function* <E = never>(
          directory: string,
          options: InstallOptions<E>,
        ) {
          const from = resolve(directory);
          const source = options.source ?? { kind: "folder", path: from };
          const staging = join(packages, `${STAGING_PREFIX}${randomUUID()}`);
          // The whole of it is one change, its copy too: closing the home
          // waits for it from the moment it is asked. And once asked it is
          // carried through, as it was before installs were Effects: a copy
          // or a rename can't be called back, and what cleans up after them
          // must not run while they still do.
          return yield* Effect.gen(function* () {
            yield* writing(packages, () => mkdir(packages, { recursive: true, mode: 0o700 }));
            // Validate before copying, then hash the exact installed snapshot,
            // not the moving source.
            yield* packageHash(from);
            yield* writing(staging, () =>
              cp(from, staging, { recursive: true, dereference: false }),
            );
            const hash = yield* packageHash(staging);
            const manifest = yield* readManifest(staging);
            const elsewhere = platformRefusal(manifest.title, manifest.platforms, process.platform);
            if (elsewhere)
              return yield* Effect.fail(new QuarkPlatformUnsupported({ description: elsewhere }));
            const { target } = options;
            if (manifest.id !== target.id)
              return yield* Effect.fail(
                new QuarkHoldsAnotherError({ found: manifest.id, asked: target.id }),
              );
            // Already in the change's one turn (below): not a turn of its own.
            yield* record(staging, hash, manifest, source, options);
            return manifest;
          }).pipe(
            builtWrong,
            Effect.ensuring(removed(staging)),
            oneAtATime,
            Effect.uninterruptible,
          );
        }),
        remove: Effect.fn("InstalledQuarks.remove")(
          ({ id: quarkId, revision, installation }, source) =>
            oneAtATime(
              Effect.gen(function* () {
                const registry = yield* read;
                const entry = entryOf(registry, quarkId);
                if (
                  entry?.hash !== revision ||
                  entry.installation !== installation ||
                  (source !== undefined && !isDeepStrictEqual(entry.source, source))
                )
                  return yield* Effect.fail(
                    new QuarkChangedError({
                      title: entry
                        ? entryManifest(quarkId, entry.manifest).manifest.title
                        : "That quark",
                    }),
                  );
                const { title } = entryManifest(quarkId, entry.manifest).manifest;
                if (entry.source.kind === "matter")
                  return yield* Effect.fail(new QuarkComesWithMatterError({ title }));
                // Recorded first: a record that can't be written removes nothing.
                const { [quarkId]: _gone, ...rest } = registry;
                yield* save(rest);
              }),
            ),
        ),
        setEnabled: Effect.fn("InstalledQuarks.setEnabled")((target, enabled) =>
          oneAtATime(
            Effect.gen(function* () {
              const registry = yield* read;
              const quarkId = idOf(target);
              const entry = entryOf(registry, quarkId);
              if (!entry) return yield* Effect.die(new Error(`Quark is not installed: ${quarkId}`));
              if (
                typeof target !== "string" &&
                (entry.hash !== target.revision || entry.installation !== target.installation)
              )
                return yield* new QuarkChangedError({
                  title: entryManifest(quarkId, entry.manifest).manifest.title,
                });
              yield* save({ ...registry, [quarkId]: { ...entry, enabled } });
            }),
          ),
        ),
        forgetUnshipped: Effect.fn("InstalledQuarks.forgetUnshipped")((shipped) =>
          oneAtATime(
            Effect.gen(function* () {
              const registry = yield* read;
              const unshipped = ([quarkId, entry]: [string, RegistryEntry]) =>
                entry.source.kind === "matter" && !shipped.includes(quarkId);
              const gone = Object.entries(registry).filter(unshipped);
              if (!gone.length) return [];
              yield* save(
                Object.fromEntries(Object.entries(registry).filter((each) => !unshipped(each))),
              );
              return gone.map(
                ([quarkId, entry]) => entryManifest(quarkId, entry.manifest).manifest.title,
              );
            }),
          ),
        ),
        collectPackages: Effect.fn("InstalledQuarks.collectPackages")((keep) =>
          oneAtATime(
            Effect.gen(function* () {
              const used = new Set(keep);
              for (const entry of Object.values(yield* read)) used.add(entry.hash);
              for (const name of yield* namesIn(packages))
                if (isHash(name) && !used.has(name)) yield* removed(join(packages, name));
            }),
          ),
        ),
        collectInstallLeftovers: oneAtATime(
          Effect.gen(function* () {
            const names = yield* Effect.tryPromise({
              try: () => readdir(packages),
              catch: (cause) => new LeftoversKept({ cause }),
            });
            for (const name of names)
              if (name.startsWith(STAGING_PREFIX))
                yield* removeTree(join(packages, name)).pipe(
                  Effect.mapError((failure) => new LeftoversKept({ cause: fileCause(failure) })),
                );
          }).pipe(
            Effect.catchIf(
              ({ cause }) => missingFile(cause),
              () => Effect.void,
            ),
          ),
        ).pipe(Effect.withSpan("InstalledQuarks.collectInstallLeftovers")),
        holdingPackages: oneAtATime,
      };
    }),
  );
}
