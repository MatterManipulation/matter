import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, lstat, readdir, rm } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { GitFields } from "../home/registry.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { byName, FileError, missingFile, portable, removeTree } from "../sdk/files.ts";
import { type DiskFailed, diskFailed } from "./failures.ts";

// A changed quark is one installed from a folder that records what it was
// changed from (`upstream`): the Git source of the quark it replaced, or the
// update brought into it last. Bringing an update in is Matter's agent's work,
// from the original at both commits, written where it reads them, into the
// person's own folder, which installs as a folder does.

/** A Git source's own fields, as a changed quark's `upstream` holds them. */
export const gitPart = (source: GitFields): GitFields =>
  source.list !== undefined
    ? {
        url: source.url,
        ...(source.path === undefined ? {} : { path: source.path }),
        list: source.list,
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

/** Where the originals of quark `id` are written for Matter's agent, one folder per ask. */
const upstreamRoot = (home: string, id: string) => join(home, "upstream", id);

/** A new folder of its own for one ask, bound to the update's commit. */
export const upstreamCall = (home: string, id: string, commit: string) =>
  join(upstreamRoot(home, id), `${commit}-${randomUUID().slice(0, 8)}`);

/** How long those folders stay. */
const UPSTREAM_KEPT_MS = 24 * 60 * 60_000;

/** What isn't a quark's source in a folder: what its tools write there. */
const notSource = (name: string) =>
  name === ".git" || name === "node_modules" || name.startsWith(".matter");

/** Each of a folder's source files by its `/`-separated path, with a hash of
 * its bytes. A link is refused: what's shown must be what installs. */
const contents = Effect.fn("contents")(function* (folder: string) {
  const files = new Map<string, string>();
  const visit = function* (path: string): Effect.fn.Return<void, SourceFileLinked | DiskFailed> {
    const entries = yield* Effect.tryPromise({
      try: () => readdir(join(folder, path), { withFileTypes: true }),
      catch: diskFailed,
    });
    for (const entry of entries.sort(byName)) {
      if (notSource(entry.name)) continue;
      const inside = portable(join(path, entry.name));
      if (entry.isSymbolicLink()) return yield* new SourceFileLinked({ path: inside });
      if (entry.isDirectory()) yield* visit(inside);
      else if (entry.isFile()) {
        const hash = createHash("sha256");
        yield* Stream.fromAsyncIterable(createReadStream(join(folder, inside)), diskFailed).pipe(
          Stream.runForEach((part) =>
            Effect.sync(() => {
              hash.update(part);
            }),
          ),
        );
        files.set(inside, hash.digest("hex"));
      }
    }
  };
  yield* visit("");
  return files;
});

class SourceFileLinked extends matterFailure<SourceFileLinked>()("QUARK_NOT_SELF_CONTAINED", {
  fields: { path: Schema.String },
  message: "The quark contains a file link.",
  guidance: "Ask your agent to check the quark's files.",
  agentGuidance: ({ path }) =>
    `Make ${path} a file in the quark's folder, then try again.\n${path} is a link, which could point outside the quark's folder`,
}) {}

/** One hash of a folder's source files, their paths and bytes: the same hash, the same files. */
export const sourceDigest = Effect.fn("sourceDigest")(function* (folder: string) {
  const hash = createHash("sha256");
  for (const [path, file] of yield* contents(folder)) hash.update(`${path}\0${file}\n`);
  return hash.digest("hex");
});

/** Refuses a link anywhere from `home` down to `path`: what Matter writes
 * or deletes under its home stays in its home. */
export const unlinked = Effect.fn("unlinked")(function* (home: string, path: string) {
  const inside = relative(home, path);
  if (inside.startsWith("..") || isAbsolute(inside)) throw new Error(`${path} isn't under ${home}`);
  let at = home;
  for (const name of inside.split(sep).filter(Boolean)) {
    at = join(at, name);
    const found = yield* Effect.tryPromise({
      try: () => lstat(at),
      catch: (cause) => new FileError({ cause }),
    }).pipe(
      Effect.catchIf(
        ({ cause }) => missingFile(cause),
        () => Effect.succeed(undefined),
      ),
      Effect.catch(({ cause }) => Effect.die(cause)),
    );
    if (!found) return;
    if (found.isSymbolicLink()) throw new Error(`${at} is a link, which Matter doesn't follow`);
  }
});

/** The files each side changed from what a quark was made from: the update
 * alone (yours as it was, or already as the update has it), the person alone,
 * and both, differently. */
export interface FileChanges {
  update: string[];
  yours: string[];
  both: string[];
}

/** Which files differ from `base` in `latest` (the update) and in `yours`,
 * added and deleted ones too. One the person made just as the update has it
 * is the update's: it's what bringing it in looks like. */
export const changedFiles = Effect.fn("changedFiles")(
  function* (base: string, latest: string, yours: string) {
    const [before, update, own] = yield* Effect.all(
      [contents(base), contents(latest), contents(yours)],
      { concurrency: 3 },
    );
    const paths = [...new Set([...before.keys(), ...update.keys(), ...own.keys()])].sort();
    const changes: FileChanges = { update: [], yours: [], both: [] };
    for (const path of paths) {
      const byUpdate = before.get(path) !== update.get(path);
      const byYou = before.get(path) !== own.get(path) && own.get(path) !== update.get(path);
      if (byUpdate && byYou) changes.both.push(path);
      else if (byUpdate) changes.update.push(path);
      else if (byYou) changes.yours.push(path);
    }
    return changes;
  },
  Effect.catchTag("DISK_FAILED", ({ cause }) => Effect.die(cause)),
);

/** Writes a fetched folder where the agent reads it. Writable: what the agent
 * copies into the person's folder from it stays theirs to change. */
export const writeOriginal = (folder: string, into: string) =>
  Effect.promise(() =>
    cp(folder, into, { recursive: true, errorOnExist: true, force: false }),
  ).pipe(Effect.uninterruptible);

/** Deletes what was written for Matter's agent under `<home>/upstream/`,
 * following no link and leaving nothing outside. */
const removeUpstream = Effect.fn("removeUpstream")(function* (home: string, folder: string) {
  const root = join(home, "upstream");
  const inside = relative(root, folder);
  if (inside === "" || inside.startsWith("..") || inside.includes(`..${sep}`))
    throw new Error(`${folder} isn't under ${root}`);
  yield* unlinked(home, folder);
  const found = yield* Effect.tryPromise({
    try: () => lstat(folder),
    catch: (cause) => new FileError({ cause }),
  }).pipe(
    Effect.catchIf(
      ({ cause }) => missingFile(cause),
      () => Effect.succeed(undefined),
    ),
    Effect.catch(({ cause }) => Effect.die(cause)),
  );
  if (!found) return;
  yield* removeTree(folder).pipe(Effect.catch(({ cause }) => Effect.die(cause)));
});

/** The folders under `folder` that are folders, not links. */
const folders = Effect.fn("folders")(function* (folder: string) {
  const entries = yield* Effect.tryPromise({
    try: () => readdir(folder, { withFileTypes: true }),
    catch: (cause) => new FileError({ cause }),
  }).pipe(
    Effect.catchIf(
      ({ cause }) => missingFile(cause),
      () => Effect.succeed([]),
    ),
    Effect.catch(({ cause }) => Effect.die(cause)),
  );
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(folder, entry.name));
});

/** Deletes the asks written more than a day ago, as Matter starts. A link
 * under `<home>/upstream`, or the folder itself as one, is never followed. */
export const collectUpstream = Effect.fn("collectUpstream")(function* (
  home: string,
  now = Date.now(),
) {
  const root = join(home, "upstream");
  const top = yield* Effect.tryPromise({
    try: () => lstat(root),
    catch: (cause) => new FileError({ cause }),
  }).pipe(Effect.catch(() => Effect.succeed(undefined)));
  if (!top?.isDirectory()) return;
  for (const quark of yield* folders(root)) {
    for (const ask of yield* folders(quark))
      if (now - (yield* Effect.promise(() => lstat(ask))).mtimeMs > UPSTREAM_KEPT_MS)
        yield* removeUpstream(home, ask);
    if (!(yield* Effect.promise(() => readdir(quark))).length)
      yield* Effect.promise(() => rm(quark, { recursive: true, force: true }));
  }
});
