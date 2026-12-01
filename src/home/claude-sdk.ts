import { randomUUID } from "node:crypto";
import { mkdir, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  FileError,
  fileCause,
  missingFile,
  removeTree,
  replace,
  syncFolder,
  writeWhole,
} from "../sdk/files.ts";
import { encoded, readStored } from "./file.ts";
import { packageHash } from "./registry.ts";

// The copies of Claude's SDK that Matter downloaded from npm, one folder per
// version, `<home>/claude-sdk/<version>/`: its `package/` holds the tarball's
// files, and `copy.json`, written last, says which version and tarball they
// came from. A folder is put in place whole, by renaming the one it was
// unpacked in, so a version's folder holds a whole copy or isn't there. A
// fetch unpacks in a folder of its own, `.fetching-<started>-<uuid>/`, and
// removes that one; one older than any fetch can last was left by a fetch
// that ended without removing it (a crash), and the next fetch removes it.
//
// It is a cache, outside the home's format: `HOME_FORMAT` doesn't count it,
// and nothing in it is converted. A copy that doesn't verify, or a record of
// another format, is left unused; the next fetch of that version replaces it,
// and once the pinned version's copy verifies every other version's goes.
// Verifying finds a damaged or half-written copy; a program running as the
// person can write the home, and so a copy and its record together.

/** The format `copy.json` is written in, the one this Matter reads. */
const COPY_FORMAT = 2;

/** Which version a copy is, and npm's integrity of the tarball it came from. */
const copyRecord = Schema.Struct({
  format: Schema.Literal(COPY_FORMAT),
  version: Schema.String.check(Schema.isMaxLength(64)),
  integrity: Schema.String.check(Schema.isMaxLength(200)),
});
type CopyRecord = typeof copyRecord.Type;

/** A native refusal, its cause kept whole: a full disk stays one. */
const failed = (cause: unknown) => new FileError({ cause });

/** The folder of every copy. */
const copiesIn = (home: string) => join(home, "claude-sdk");

/** Where a version's copy is, and its package's files in it. */
const copyOf = (home: string, version: string) => {
  const folder = join(copiesIn(home), version);
  return { folder, files: join(folder, "package") };
};

const FETCHING = /^\.fetching-(\d+)-/;

/** A new folder for one fetch begun at `started` (ms), beside the copies:
 * the caller's alone, which it removes however the fetch ends. */
export const fetchingFolder = Effect.fn("ClaudeSdkCopies.fetching")(function* (
  home: string,
  started: number,
) {
  const folder = join(copiesIn(home), `.fetching-${started}-${randomUUID()}`);
  yield* Effect.tryPromise({
    try: () => mkdir(folder, { recursive: true, mode: 0o700 }),
    catch: failed,
  });
  return { folder, files: join(folder, "package") };
});

/** The names in the copies' folder; none when there is none yet. */
const names = (home: string) =>
  Effect.tryPromise({ try: () => readdir(copiesIn(home)), catch: failed }).pipe(
    Effect.catchIf(
      (failure) => missingFile(failure.cause),
      () => Effect.succeed<string[]>([]),
    ),
  );

/** Removes the folders of fetches begun before `before` (ms), and of any
 * whose name says no start: none of them can be under way. */
export const removeStaleFetching = Effect.fn("ClaudeSdkCopies.removeStale")(function* (
  home: string,
  before: number,
) {
  for (const name of yield* names(home)) {
    if (!name.startsWith(".fetching-")) continue;
    const started = Number(FETCHING.exec(name)?.[1] ?? 0);
    if (started < before) yield* removeTree(join(copiesIn(home), name));
  }
});

/** Whether `version`'s copy is there, and whole: its record reads, names
 * that version and the pinned `integrity`, and its files hash as the
 * pinned version's (`files`, compiled into this Matter). Why not, otherwise. */
export const verifiedCopy = Effect.fn("ClaudeSdkCopies.verified")(function* (
  home: string,
  pin: { readonly version: string; readonly integrity: string; readonly files: string },
) {
  const { folder, files } = copyOf(home, pin.version);
  const read = yield* readStored(join(folder, "copy.json"), copyRecord).pipe(
    Effect.catch((failure) => Effect.succeed(failure.report)),
  );
  if (read === undefined) return { kind: "missing" as const };
  const unverified = (why: string) => ({ kind: "unverified" as const, why });
  if (typeof read === "string") return unverified(read);
  if (read.version !== pin.version) return unverified(`its copy.json names ${read.version}`);
  if (read.integrity !== pin.integrity)
    return unverified(`it came from a tarball of ${read.integrity}`);
  const found = yield* packageHash(files).pipe(Effect.option);
  if (found._tag === "None" || found.value !== pin.files)
    return unverified("its files aren't the pinned version's");
  return { kind: "verified" as const, files };
});

/** The hash of a fetch's unpacked files, as `verifiedCopy` compares them. */
export const filesHash = (fetching: { files: string }) =>
  packageHash(fetching.files).pipe(Effect.mapError(({ cause }) => failed(cause)));

/** Puts a fetch's folder in `version`'s place, its record written last,
 * replacing a copy that didn't verify. The removal and the rename are one
 * step: once it ends, the version's folder is the old one or the new one,
 * or, cut between the two, none, which the next load fetches again. */
export const placeCopy = Effect.fn("ClaudeSdkCopies.place")(function* (
  home: string,
  fetching: { folder: string; files: string },
  record: Omit<CopyRecord, "format">,
) {
  const path = join(fetching.folder, "copy.json");
  const text = yield* encoded(path, copyRecord, { format: COPY_FORMAT, ...record }).pipe(
    Effect.orDie,
  );
  yield* writeWhole(path, text, { mode: 0o600, sync: true }).pipe(
    Effect.andThen(syncFolder(fetching.folder)),
    Effect.mapError((failure) => failed(fileCause(failure))),
  );
  const { folder } = copyOf(home, record.version);
  yield* Effect.uninterruptible(
    removeTree(folder).pipe(
      Effect.andThen(replace(fetching.folder, folder)),
      Effect.andThen(syncFolder(dirname(folder))),
    ),
  );
});

/** Removes a version's copy, as one that verified but didn't load. */
export const removeCopy = (home: string, version: string) =>
  removeTree(copyOf(home, version).folder);

/** Removes the folder of one fetch. */
export const removeFetching = (fetching: { folder: string }) => removeTree(fetching.folder);

/** Removes every other version's copy, once `version`'s verified: never a
 * fetch's folder, which its fetch, or a later one once it is stale, removes. */
export const removeOtherCopies = Effect.fn("ClaudeSdkCopies.removeOthers")(function* (
  home: string,
  version: string,
) {
  for (const name of yield* names(home))
    if (name !== version && !name.startsWith(".")) yield* removeTree(join(copiesIn(home), name));
});
