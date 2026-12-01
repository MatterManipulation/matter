import { createHash } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { makeLanes } from "../home/home-files.ts";
import { type GitQuarkSource, sourceFollows } from "../home/registry.ts";
import { ProcessLedger } from "../owned-process.ts";
import { FileError, missingFile, removeTree } from "../sdk/files.ts";
import type { TreeEntry } from "../sdk/marketplace.ts";
import type { GitSourceInput } from "../sdk/quark-installs.ts";
import { type GitFailure, gitText, isGitError, runGit } from "./git.ts";
import type { Snapshot, Transport } from "./repositories.ts";
import { fetchInto, fetchQuark, heldTree, resolveRef } from "./sources.ts";

/** How many repositories are read from their hosts at once. */
const READS_AT_ONCE = 4;

/** Whether Matter keeps something there: absent is nothing kept, and any
 * other failure to look is unexpected. */
export const kept = (path: string) =>
  Effect.tryPromise({ try: () => stat(path), catch: (cause) => new FileError({ cause }) }).pipe(
    Effect.as(true),
    Effect.catchIf(
      ({ cause }) => missingFile(cause),
      () => Effect.succeed(false),
    ),
    Effect.catch(({ cause }) => Effect.die(cause)),
  );

const hashed = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

/** Whether the repository at `cwd` holds `object`. */
const holds = (cwd: string, object: string) =>
  runGit(["cat-file", "-e", object], { cwd }).pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  );

/** Failures that say the host couldn't be reached or let Matter in, or git
 * couldn't run, and nothing of what Matter's copy holds. */
const OUT_OF_REACH: ReadonlySet<string> = new Set([
  "GIT_NETWORK",
  "GIT_TIMEOUT",
  "GIT_AUTH",
  "GIT_HOST_KEY",
  "GIT_UNAVAILABLE",
]);

/** Whether a failure in Matter's copy of a repository says the copy is
 * wrong: anything git said of what it fetched or holds, or anything
 * unexpected. An interruption, the host out of reach, or a process Matter
 * couldn't start or end says nothing of it. */
const spoils = <E>(cause: Cause.Cause<E>) =>
  cause.reasons.some(
    (reason) =>
      Cause.isDieReason(reason) ||
      (Cause.isFailReason(reason) &&
        isGitError(reason.error) &&
        !OUT_OF_REACH.has(reason.error.code)),
  );

/**
 * Every repository but Matter's own marketplace, reached with the person's
 * Git. Matter's copy of each one it reads without installing (a
 * marketplace's, an installed quark's for its update check) is a bare
 * repository under `<home>/cache/repositories/`, one per URL, holding the
 * commit last read of each branch or tag, shallow, which a ref of Matter's
 * own names (`refs/matter/<ref>`). It is a cache: one gone costs a fetch.
 * Everything is read from Git's objects (`ls-tree`, `cat-file`): nothing is
 * checked out, so no filter, hook or attribute of the repository runs. A
 * commit already there is never fetched again; a newer one replaces the one
 * before, whose objects are pruned. Every use of one copy takes its URL's
 * lane, so a prune never meets a read; at most a few hosts are asked at
 * once. A fetch git refuses leaves no copy behind (`spoils`); one cut short,
 * or a host out of reach, leaves it as it was.
 */
export const makeGitTransport = (home: string) =>
  Effect.gen(function* () {
    const ledger = yield* ProcessLedger;
    const lanes = yield* makeLanes;
    const hosts = yield* Semaphore.make(READS_AT_ONCE);
    const asking = hosts.withPermit;
    const folderOf = (url: string) => join(home, "cache", "repositories", hashed(url));
    /** Everything git does here records its processes in Matter's ledger. */
    const owned = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.provideService(effect, ProcessLedger, ledger);

    /** Matter's copy, holding `resolved.commit` under a ref of its own; in
     * the URL's lane. */
    const hold = (source: Pick<GitSourceInput, "url" | "ref">, resolved: ResolvedRefOf) =>
      Effect.gen(function* () {
        const repository = folderOf(source.url);
        yield* Effect.promise(() => mkdir(repository, { recursive: true }));
        // No git runs in the copy outside its lane: a lock found at its turn
        // was left by one that was ended, which would refuse the next fetch.
        for (const name of yield* Effect.promise(() => readdir(repository)))
          if (name.endsWith(".lock"))
            yield* Effect.promise(() => rm(join(repository, name), { force: true }));
        // `init` on a repository that exists only says so.
        yield* runGit(["init", "-q", "--bare"], { cwd: repository });
        const present = yield* holds(repository, `${resolved.commit}^{commit}`);
        if (!present) yield* asking(fetchInto(repository, source, resolved));
        yield* runGit(
          ["update-ref", `refs/matter/${hashed(resolved.ref ?? resolved.commit)}`, resolved.commit],
          { cwd: repository },
        );
        // The commit this ref named before is no one's now.
        if (!present) yield* runGit(["gc", "--quiet", "--prune=now"], { cwd: repository });
        return repository;
      }).pipe(
        Effect.onError((cause) =>
          spoils(cause)
            ? removeTree(folderOf(source.url)).pipe(Effect.catch(({ cause }) => Effect.die(cause)))
            : Effect.void,
        ),
      );

    const resolve = (source: Pick<GitSourceInput, "url" | "ref">) =>
      owned(asking(resolveRef(source)));

    const transport: Transport = {
      resolve,
      isEmpty: (url) =>
        owned(asking(gitText(["ls-remote", "--", url]))).pipe(
          Effect.map((listed) => listed.trim() === ""),
        ),
      at: (source, resolved) =>
        Effect.map(owned(lanes.inLane(source.url, hold(source, resolved))), (repository) =>
          gitSnapshot(repository, resolved.commit, (effect) =>
            owned(lanes.inLane(source.url, effect)),
          ),
        ),
      // From Matter's copy of the repository when it keeps one, which then
      // holds that commit, else from the host, with no copy kept: a quark
      // reviewed from a marketplace, or updated, asks the host only for what
      // Matter lacks. All of it is one turn of the copy, so no newer commit
      // prunes this one meanwhile.
      fetchQuark: (source, resolved) =>
        owned(
          lanes.inLane(
            source.url,
            Effect.gen(function* () {
              if (!(yield* kept(folderOf(source.url))))
                return yield* asking(fetchQuark(source, resolved));
              const repository = yield* hold(source, resolved);
              return yield* fetchQuark(
                { url: repository, ...(source.path === undefined ? {} : { path: source.path }) },
                { ref: resolved.commit, commit: resolved.commit, pinned: true },
              );
            }),
          ),
        ),
      // The commit it records, by its ID, from the host: one that serves only
      // named refs is asked for the branch or tag it came from, as Git says that is.
      fetchInstalled: (source: GitQuarkSource) =>
        Effect.gen(function* () {
          const follows = sourceFollows(source);
          const input = {
            url: source.url,
            ref: follows.kind === "ref" ? follows.ref : source.commit,
            ...(source.path ? { path: source.path } : {}),
          };
          const { ref, pinned } = yield* resolve(input);
          return yield* owned(asking(fetchQuark(input, { ref, commit: source.commit, pinned })));
        }),
      // From the copy of `url`, as a marketplace's holds a quark's files while
      // they are unchanged there, in the copy's turn.
      copyTree: (url, tree) =>
        owned(
          lanes.inLane(
            url,
            Effect.gen(function* () {
              const copy = folderOf(url);
              if (!(yield* kept(copy)) || !(yield* holds(copy, `${tree}^{tree}`))) return undefined;
              return yield* heldTree(copy, tree);
            }),
          ),
        ),
      forget: (url) =>
        lanes.inLane(
          url,
          removeTree(folderOf(url)).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
        ),
    };
    return { transport, lanes: lanes.size };
  });

type ResolvedRefOf = Parameters<Transport["at"]>[1];

/** One commit of a repository, read from its objects in its copy's lane
 * (`inLane`). A read after a newer commit replaced it fails, as Git finds
 * the objects gone. */
function gitSnapshot(
  repository: string,
  commit: string,
  inLane: <A>(effect: Effect.Effect<A, GitFailure, ProcessLedger>) => Effect.Effect<A, GitFailure>,
): Snapshot {
  const git = (args: string[], maxBytes?: number) =>
    inLane(runGit(args, { cwd: repository, ...(maxBytes === undefined ? {} : { maxBytes }) }));
  const text = (args: string[]) => Effect.map(git(args), (bytes) => bytes.toString("utf8"));
  return {
    commit,
    entries: Effect.map(
      git(["ls-tree", "-r", "-l", "-z", "--full-tree", commit], 16 * 1024 * 1024),
      (listed) => parseTreeListing(listed.toString("utf8")),
    ),
    read: (path, maxBytes) => git(["cat-file", "blob", `${commit}:${path}`], maxBytes),
    tree: (path) =>
      path === undefined
        ? Effect.map(text(["rev-parse", "--verify", `${commit}^{tree}`]), (tree) => tree.trim())
        : Effect.map(text(["ls-tree", "-z", commit, "--", path]), (listed) => {
            const [line] = listed.split("\0");
            const tab = line?.indexOf("\t") ?? -1;
            const [, type, object] = line?.slice(0, tab).split(" ") ?? [];
            return tab > 0 && type === "tree" ? object : undefined;
          }),
    folders: Effect.map(text(["ls-tree", "-z", "--full-tree", commit]), (listed) => {
      const folders = new Map<string, string>();
      for (const line of listed.split("\0")) {
        const tab = line.indexOf("\t");
        const [, type, object] = line.slice(0, tab).split(" ");
        if (tab > 0 && type === "tree" && object) folders.set(line.slice(tab + 1), object);
      }
      return folders;
    }),
  };
}

const KINDS: Record<string, TreeEntry["kind"] | undefined> = {
  "100644": "file",
  "100755": "file",
  "120000": "link",
  "160000": "submodule",
};

/** `git ls-tree -r -l -z` as entries: `<mode> <type> <object> <size>\t<path>`,
 * each ended by NUL. A submodule's size is `-`. */
function parseTreeListing(listing: string): TreeEntry[] {
  return listing
    .split("\0")
    .filter((line) => line !== "")
    .flatMap((line) => {
      const tab = line.indexOf("\t");
      const [mode = "", , , size = ""] = line.slice(0, tab).split(/ +/);
      const kind = KINDS[mode];
      if (tab < 0 || !kind) return [];
      return [{ path: line.slice(tab + 1), kind, size: size === "-" ? 0 : Number(size) }];
    });
}
