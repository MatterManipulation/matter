import { lstat, readdir, rm, stat, utimes } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SNAPSHOT_READY } from "../sdk/build/snapshot-path.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { fileCause, inUse, missingFile, removeTree } from "../sdk/files.ts";
import { DiskFailed, diskFailed, onDisk } from "./failures.ts";

/** How many files of a folder being removed are removed at once, in the
 * whole of it: about as fast as removeTree (0.5 to 1.5 s for the kit's 10,273
 * files on a busy Mac, where one at a time took 1.2 s and more). */
const REMOVALS_AT_ONCE = 16;

/** Every file under `folder`, the caller's interruption ending the walk
 * between entries. */
const filesUnder = (folder: string): Effect.Effect<string[], CodedFailure | DiskFailed> =>
  Effect.flatMap(
    onDisk(() => readdir(folder, { withFileTypes: true })),
    (entries) =>
      Effect.map(
        Effect.forEach(entries, (entry) => {
          const path = join(folder, entry.name);
          return entry.isDirectory() ? filesUnder(path) : Effect.succeed([path]);
        }),
        (each) => each.flat(),
      ),
  );

/** Deletes a snapshot, its ready file first, so a deletion cut short never
 * leaves a snapshot that says it is complete. Its files go a few at once in
 * the whole of it, so the caller's interruption ends it between them, as a
 * kit holds thousands; then the folders they leave empty. */
export const removeSnapshot = (directory: string) =>
  Effect.gen(function* () {
    yield* onDisk(() => rm(join(directory, SNAPSHOT_READY), { force: true }));
    const present = yield* onDisk(() => lstat(directory)).pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error instanceof DiskFailed && missingFile(error.cause),
        () => Effect.succeed(false),
      ),
    );
    if (!present) return;
    const files = yield* filesUnder(directory);
    yield* Effect.forEach(
      files,
      (file) => removeTree(file).pipe(Effect.mapError((failure) => diskFailed(fileCause(failure)))),
      {
        concurrency: REMOVALS_AT_ONCE,
        discard: true,
      },
    );
    yield* removeTree(directory).pipe(Effect.mapError((failure) => diskFailed(fileCause(failure))));
  });

/** Marks `directory` as the snapshot just selected, as each selection does,
 * an old one taken up again included: the latest marked besides the one
 * selected now is the one selected before it, which collection keeps. */
export const selectSnapshot = (directory: string) =>
  Effect.suspend(() => {
    const now = new Date();
    return onDisk(() => utimes(join(directory, SNAPSHOT_READY), now, now));
  });

/** At startup, one collector per home: keeps the selected snapshot and the
 * one selected before it (`selectSnapshot`), for a command or editor the
 * previous Matter started, and deletes the rest, staging a crash or a quit
 * left among them. A command still running on an older one fails, and is run
 * again. The caller's interruption ends it between files; the next
 * collection removes what it leaves. */
class SnapshotCollectionFailed extends matterFailure<SnapshotCollectionFailed>()(
  "SNAPSHOT_COLLECTION_FAILED",
  {
    fields: { root: Schema.String, reason: Schema.String },
    unsent: ["reason"],
    message: "Matter couldn't remove its unused quark files.",
    guidance: "Restart Matter.",
    agentGuidance: ({ root, reason }) =>
      `Restart Matter; if it still fails, read its log.\nMatter couldn't collect ${root}: ${reason}`,
  },
) {}
export const collectSnapshots = (root: string, selected: string) =>
  collect(root, selected).pipe(
    Effect.mapError(
      (error) =>
        new SnapshotCollectionFailed({ root, reason: error.agentGuidance ?? error.message }),
    ),
  );

const collect = (root: string, selected: string) =>
  Effect.gen(function* () {
    if ((yield* onDisk(() => lstat(root))).isSymbolicLink())
      return yield* Effect.fail(
        diskFailed(new Error(`${root} links elsewhere; choose a Matter home of its own`)),
      );
    const entries = yield* onDisk(() => readdir(root, { withFileTypes: true }));
    const candidates = yield* Effect.forEach(
      entries.filter((entry) => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name)),
      (entry) =>
        Effect.gen(function* () {
          const directory = join(root, entry.name);
          const ready = yield* onDisk(() => stat(join(directory, SNAPSHOT_READY))).pipe(
            Effect.catchIf(
              (error) => error instanceof DiskFailed && missingFile(error.cause),
              () => Effect.succeed(undefined),
            ),
          );
          return { directory, ready };
        }),
      { concurrency: REMOVALS_AT_ONCE },
    );
    const previous = candidates
      .filter(({ directory, ready }) => resolve(directory) !== resolve(selected) && ready)
      .sort((a, b) => (b.ready?.mtimeMs ?? 0) - (a.ready?.mtimeMs ?? 0))[0]?.directory;
    for (const entry of entries) {
      const directory = join(root, entry.name);
      if (resolve(directory) === resolve(selected) || directory === previous) continue;
      yield* (
        entry.isDirectory()
          ? removeSnapshot(directory)
          : removeTree(directory).pipe(Effect.mapError((failure) => diskFailed(fileCause(failure))))
      ).pipe(
        // One a command still running holds open on Windows, an older kit's
        // esbuild among them, goes at a later start.
        Effect.catch((error) =>
          inUse(error instanceof DiskFailed ? error.cause : error)
            ? Effect.void
            : Effect.fail(error),
        ),
      );
    }
  });
