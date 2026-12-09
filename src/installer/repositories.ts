import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { isOfficialQuarkRepository } from "../contract/test-quarks.ts";
import type { HomeFileUnreadable } from "../home/file.ts";
import { Home } from "../home/home.ts";
import { HomeFiles } from "../home/home-files.ts";
import { type GitQuarkSource, InstalledQuarks, sourceFollows } from "../home/registry.ts";
import { readTestBuilds } from "../home/test-builds.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemOf, problemText } from "../sdk/errors.ts";
import { FileError, missingFile, replace } from "../sdk/files.ts";
import {
  OFFICIAL_MARKETPLACE,
  officialRepository,
  officialSpelling,
  type TreeEntry,
} from "../sdk/marketplace.ts";
import type { ListedPin, Listing } from "../sdk/marketplace-site.ts";
import type { GitSourceInput } from "../sdk/quark-installs.ts";
import { gitRemoteRefusal } from "../sdk/quark-installs.ts";
import { OfficialSpelling, RemoteRefused } from "./failures.ts";
import type { GitFailure } from "./git.ts";
import { kept, makeGitTransport } from "./git-transport.ts";
import { LISTING_KEYS } from "./official-listing.ts";
import { type FetchedQuark, type QuarkFilesFailure, writtenOut } from "./quark-files.ts";
import { makeSiteTransport, type Site, type SiteFailure } from "./site-transport.ts";
import type { QuarkManifestInvalid, ResolvedRef } from "./sources.ts";

/** What Matter's log says of files it couldn't keep. */
/** A kept copy that holds another tree than its name says. */
class StoreHoldsOtherTree extends matterFailure<StoreHoldsOtherTree>()("QUARK_FILES_UNREADABLE", {
  fields: { found: Schema.String },
  message: "The saved quark files don't match the requested version.",
  agentGuidance: ({ found }) => `It holds tree ${found}`,
  guidance: "Ask your agent to check the quark's files.",
}) {}

const keptFailure = (tree: string, error: unknown) => {
  const { code, report } = problemOf(error);
  return [
    `Keeping the files of tree ${tree} failed, so building it again asks its host: ${problemText(error)}`,
    code,
    report,
  ]
    .filter(Boolean)
    .join("\n");
};

/** Every way reading a repository fails, through Git or Matter's site. */
export type ReadFailure =
  | GitFailure
  | SiteFailure
  | QuarkFilesFailure
  | QuarkManifestInvalid
  | OfficialSpelling
  | RemoteRefused;

/** Matter's own marketplace as its listing says it, and a snapshot of each
 * of its pins. */
export interface OfficialListing {
  listing: Listing;
  snapshot: (pin: ListedPin) => Effect.Effect<Snapshot>;
}

/** One commit of a repository, as a marketplace or an update check reads it. */
export interface Snapshot {
  readonly commit: string;
  /** Every file, link and submodule in the commit, with its size. */
  readonly entries: Effect.Effect<TreeEntry[], ReadFailure>;
  /** A file's bytes, at most `maxBytes`. */
  read(path: string, maxBytes: number): Effect.Effect<Buffer, ReadFailure>;
  /** Git's ID of a folder (the root when absent) at this commit, or none
   * when the commit has no such folder. */
  tree(path: string | undefined): Effect.Effect<string | undefined, ReadFailure>;
  /** Git's ID of each top-level folder, by name. */
  readonly folders: Effect.Effect<Map<string, string>, ReadFailure>;
  /** What the official marketplace's listing says of the quark at this
   * commit, so an update check reads no file; none from Git. */
  readonly listed?: { kit: string; version: string; title: string };
}

/** How Matter reaches the repositories behind some URLs. Each read ends as
 * its caller is interrupted, and what it held for the caller (`Scope`) goes
 * with the caller's scope. */
export interface Transport {
  /** The commit a source's ref names now: a branch's, a tag's, or the commit given. */
  resolve(
    source: Pick<GitSourceInput, "url" | "ref" | "list">,
  ): Effect.Effect<ResolvedRef, ReadFailure>;
  /** Whether the repository has no branch or tag at all, as a new one has. */
  isEmpty(url: string): Effect.Effect<boolean, ReadFailure>;
  /** The repository at `resolved.commit`. */
  at(
    source: Pick<GitSourceInput, "url" | "ref" | "list">,
    resolved: ResolvedRef,
  ): Effect.Effect<Snapshot, ReadFailure>;
  /** A commit's quark folder, held to review and build. */
  fetchQuark(
    source: GitSourceInput,
    resolved: ResolvedRef,
  ): Effect.Effect<FetchedQuark, ReadFailure, Scope.Scope>;
  /** An installed quark's files, at the commit it records, from its host. */
  fetchInstalled(source: GitQuarkSource): Effect.Effect<FetchedQuark, ReadFailure, Scope.Scope>;
  /** The files Git's `tree` names from a copy of `url` Matter keeps, asking no
   * host; undefined when it keeps none that holds them. */
  copyTree(
    url: string,
    tree: string,
  ): Effect.Effect<FetchedQuark | undefined, ReadFailure, Scope.Scope>;
  /** Drops Matter's copy of a repository no longer listed. */
  forget(url: string): Effect.Effect<void>;
}

/** Where the files Git's `tree` names are kept, by its name. A tree is
 * Git's hex ID, as the registry records it, never a path. */
function storeName(tree: string) {
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(tree)) throw new Error(`Not a Git tree: ${tree}`);
  return `${tree}.tar`;
}

/**
 * The repositories Matter reads and installs from. Matter's own marketplace
 * and the repositories it lists come from Matter's site, with no Git
 * (`makeSiteTransport`); every other URL through the person's Git
 * (`makeGitTransport`). Official quark repositories also route through Git
 * only when `<home>/test-builds.json` opts in with an explicit `ref` and no
 * marketplace `list`, or when rebuilding an already-installed branch quark.
 * `via` alone picks the transport after checking spelling and remote safety.
 *
 * Apart from either, under `<home>/cache/installed/<tree>.tar`, the files
 * of each installed quark from either, in the tar a fetch holds them in, so
 * building one again needs no host. A store is a cache, checked against its
 * tree whenever it is read: one gone or damaged costs a fetch, never another
 * build. Stores are kept, read and collected in one lane.
 */
export class Repositories extends Context.Service<
  Repositories,
  {
    readonly resolve: Transport["resolve"];
    readonly isEmpty: Transport["isEmpty"];
    readonly at: Transport["at"];
    readonly fetchQuark: Transport["fetchQuark"];
    /** An installed quark's files, from what Matter keeps when it keeps
     * them, else from its host, at the commit it records. */
    readonly installed: (
      source: GitQuarkSource,
    ) => Effect.Effect<FetchedQuark, ReadFailure, Scope.Scope>;
    /** Keeps the files of Git's `tree`, an installed quark's folder, from
     * `files`, the tar a fetch held them in. A store is written apart and
     * moved into place whole: one that fails leaves nothing. A cache: what
     * isn't kept is fetched from its host when it is built again, so a
     * failure is only logged. */
    readonly keep: (tree: string, files: string) => Effect.Effect<void>;
    /** Drops every store whose tree no installed quark records, read as it
     * runs, so a keep after it was asked isn't undone; and whatever else is
     * there, as a store being made when Matter stopped left. An unreadable
     * registry collects nothing. */
    readonly collect: Effect.Effect<void, HomeFileUnreadable>;
    readonly forget: Transport["forget"];
    /** The official marketplace's listing, when `url` is that marketplace:
     * one request to Matter's site, and the snapshot of each pin it holds,
     * made from that pin alone with no Git; none for any other URL. */
    readonly listing: (url: string) => Effect.Effect<OfficialListing | undefined, ReadFailure>;
  }
>()("@matter/Repositories") {
  /** Matter's repositories, its own marketplace reached through `site`, its
   * listing checked against `keys`: the ones compiled in, unless a test
   * gives its own. */
  static readonly layer = (site: Site, keys: ReadonlyMap<string, string> = LISTING_KEYS) =>
    Layer.effect(Repositories, make(site, keys));
}

const make = (site: Site, keys: ReadonlyMap<string, string>) =>
  Effect.gen(function* () {
    const { path: home } = yield* Home;
    const files = yield* HomeFiles;
    const installedQuarks = yield* InstalledQuarks;
    const { transport: git } = yield* makeGitTransport(home);
    const official = yield* makeSiteTransport(home, site, keys, files);
    type Mode = "official" | "git";
    /** The one decision of how a URL is reached: each of Matter's own
     * repositories on GitHub through Matter's site unless `mode` is `"git"`
     * (explicit branch installs opted in via `<home>/test-builds.json`, or
     * rebuilding an installed branch quark); every other URL through Git.
     * Non-canonical spellings and refused remotes fail before either transport. */
    const via = (
      url: string,
      mode: Mode = "official",
    ): Effect.Effect<Transport, OfficialSpelling | RemoteRefused> => {
      if (officialRepository(url) !== undefined)
        return Effect.succeed(mode === "git" ? git : official.transport);
      // Another spelling of one of Matter's own would follow its branch through Git.
      const spelled = officialSpelling(url);
      if (spelled) return Effect.fail(new OfficialSpelling({ url, canonical: spelled.canonical }));
      // Git takes no address that could be read as one of its options.
      const refused = gitRemoteRefusal(url);
      if (refused !== undefined) return Effect.fail(new RemoteRefused({ url, reason: refused }));
      return Effect.succeed(git);
    };
    /** Official quark repos (never Matter's marketplace repo itself, in any case)
     * reach Git only with an explicit `ref`, no `list`, and `<home>/test-builds.json` enabled. */
    const modeFor = (source: Pick<GitSourceInput, "url" | "ref" | "list">): Effect.Effect<Mode> =>
      isOfficialQuarkRepository(source.url) && source.list === undefined && source.ref !== undefined
        ? Effect.map(readTestBuilds(home, files), (enabled) => (enabled ? "git" : "official"))
        : Effect.succeed("official");
    const viaSource = (source: Pick<GitSourceInput, "url" | "ref" | "list">) =>
      Effect.flatMap(modeFor(source), (mode) => via(source.url, mode));
    const stores = (yield* Semaphore.make(1)).withPermit;
    const root = join(home, "cache", "installed");
    const storeOf = (tree: string) => join(root, storeName(tree));

    const keep = (tree: string, files: string) =>
      stores(
        Effect.gen(function* () {
          const store = storeOf(tree);
          if (yield* kept(store)) return;
          yield* Effect.tryPromise({
            try: () => mkdir(root, { recursive: true }),
            catch: (cause) => new FileError({ cause }),
          });
          const making = `${store}.making-${randomUUID()}`;
          yield* Effect.tryPromise({
            try: () => copyFile(files, making),
            catch: (cause) => new FileError({ cause }),
          }).pipe(
            Effect.andThen(replace(making, store)),
            Effect.catchCause((cause) =>
              Effect.tryPromise({
                try: () => rm(making, { force: true }),
                catch: (cause) => new FileError({ cause }),
              }).pipe(Effect.andThen(Effect.failCause(cause))),
            ),
            Effect.uninterruptible,
          );
        }),
      ).pipe(Effect.catch((error) => Effect.logWarning(keptFailure(tree, error.cause))));

    /** The quark folder Git's `tree` names, written out from what Matter
     * keeps: the store of an installed quark's files, or a copy of `url` that
     * holds them, which then keeps them in a store too. No host is asked.
     * Undefined when Matter keeps neither. */
    const quarkTree = (url: string, tree: string, mode: Mode) =>
      Effect.gen(function* () {
        const store = storeOf(tree);
        const stored = yield* stores(
          Effect.gen(function* () {
            if (!(yield* kept(store))) return undefined;
            return yield* writtenOut(store, tree, (found) =>
              Effect.fail(new StoreHoldsOtherTree({ found })),
            ).pipe(
              // A cache: one that doesn't hold what its name says goes. A
              // read cut short says nothing of it.
              Effect.catch((error) =>
                Effect.gen(function* () {
                  yield* Effect.logWarning(
                    `The files kept for tree ${tree} were damaged, so they go: ${problemText(error)}`,
                  );
                  yield* Effect.promise(() => rm(store, { force: true }));
                  return undefined;
                }),
              ),
            );
          }),
        );
        if (stored) return stored;
        const copied = yield* Effect.flatMap(via(url, mode), (it) => it.copyTree(url, tree));
        if (copied) yield* keep(tree, copied.files);
        return copied;
      });

    return Repositories.of({
      resolve: (source) => Effect.flatMap(viaSource(source), (it) => it.resolve(source)),
      isEmpty: (url) => Effect.flatMap(via(url, "official"), (it) => it.isEmpty(url)),
      at: (source, resolved) => Effect.flatMap(viaSource(source), (it) => it.at(source, resolved)),
      fetchQuark: (source, resolved) =>
        Effect.flatMap(viaSource(source), (it) => it.fetchQuark(source, resolved)),
      installed: Effect.fn("Repositories.installed")(function* (source: GitQuarkSource) {
        const follows = sourceFollows(source);
        // A branch/tag ref on an official quark repo only ever came from Git;
        // a commit-SHA ref stays on the site transport unless test builds are on.
        const isCommitRef =
          follows.kind === "ref" && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(follows.ref);
        const mode: Mode =
          follows.kind === "ref" &&
          isOfficialQuarkRepository(source.url) &&
          (!isCommitRef || (yield* readTestBuilds(home)))
            ? "git"
            : "official";
        return (
          (yield* quarkTree(source.url, source.tree, mode)) ??
          (yield* Effect.flatMap(via(source.url, mode), (it) => it.fetchInstalled(source)))
        );
      }),
      keep,
      collect: stores(
        Effect.gen(function* () {
          const wanted = new Set(
            // A changed quark's original too: the base its update is brought in from.
            (yield* installedQuarks.load).flatMap(({ source }) =>
              source.kind === "git"
                ? [storeName(source.tree)]
                : source.kind === "folder" && source.upstream
                  ? [storeName(source.upstream.tree)]
                  : [],
            ),
          );
          const kept = yield* Effect.tryPromise({
            try: () => readdir(root),
            catch: (cause) => new FileError({ cause }),
          }).pipe(
            Effect.catchIf(
              ({ cause }) => missingFile(cause),
              () => Effect.succeed([] as string[]),
            ),
            Effect.catch(({ cause }) => Effect.die(cause)),
          );
          yield* Effect.forEach(
            kept.filter((store) => !wanted.has(store)),
            (store) =>
              Effect.promise(() => rm(join(root, store), { recursive: true, force: true })),
            { concurrency: 16, discard: true },
          );
        }),
      ),
      // An official repo may have both a site archive copy and a Git bare copy
      // from a test-branch install; drop both without touching the network.
      forget: (url) =>
        officialRepository(url) !== undefined
          ? Effect.all([official.transport.forget(url), git.forget(url)], {
              concurrency: 2,
              discard: true,
            })
          : via(url, "official").pipe(
              Effect.flatMap((it) => it.forget(url)),
              Effect.catch(() => Effect.void),
            ),
      listing: (url) =>
        url === OFFICIAL_MARKETPLACE.url
          ? Effect.map(official.listing, (listing) => ({ listing, snapshot: official.snapshot }))
          : Effect.succeed(undefined),
    });
  });
