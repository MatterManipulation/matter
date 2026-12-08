import { existsSync } from "node:fs";
import { type FileHandle, open, rm, writeFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { readMigrating } from "../home/migrating.ts";
import { fileCause, removeTree, replace } from "../sdk/files.ts";
import { versionFolder, writeStart } from "./app-folder.ts";
import { FileFailed, files, reads } from "./disk.ts";
import { readHomeAt } from "./eligible.ts";

// Every change to what is under `<home>/app/` goes through this module, so
// one rule holds it: while a migration of the home holds (`migrationHolds`:
// a record pending, or one that can't be read or doesn't hold with the
// header), nothing that exists there is removed, renamed away, renamed over
// or truncated, whenever it was made. A step that would need to stops with
// `keptForMigration`, the log saying what is kept, and the next start after
// the migration commits does it. New files are only ever created, never
// written over (`writeNewInApp`, `openDownload`). The loader's own start
// record is the one thing outside it: it counts a version's tries during a
// migration too, which the fallback needs (`writeStart`, `forgetStart`,
// `app-folder.ts`), and tar writes only into the unpacking folder its own
// step made (`check.ts`). `tests/app-folder-changes.test.ts` reads the
// source to keep every other such call here.

/** Whether a migration of the home holds: then nothing under `<home>/app/`
 * is taken away, as any of it may be what a recovery needs. */
const migrationHolds = (home: string): Effect.Effect<boolean> =>
  Effect.sync(() => {
    try {
      readHomeAt(home);
      return readMigrating(home)?.phase === "migrating";
    } catch {
      return true;
    }
  });

/** What is kept, said in the log: the answer of a change the hold refused. */
const kept = (path: string) =>
  Effect.as(Effect.log(`Matter keeps ${path} while a migration of its home holds`), false);

/**
 * Removes a file, or a folder with all it holds, as `what` says (a folder
 * where a file was, as a program holding it leaves it, fails as the file
 * would). True once `path` is gone, or was never there; false, removing
 * nothing, while a migration holds.
 */
export const removeInApp = (
  home: string,
  path: string,
  what: "file" | "folder",
): Effect.Effect<boolean, FileFailed> =>
  Effect.gen(function* () {
    if (!existsSync(path)) return true;
    if (yield* migrationHolds(home)) return yield* kept(path);
    if (what === "file") yield* files(() => rm(path, { force: true }));
    else
      yield* removeTree(path).pipe(
        Effect.mapError((failure) => new FileFailed({ cause: fileCause(failure) })),
      );
    return true;
  });

/** Renames `from` to `to`, over `to` when it is there. True once done;
 * false, changing nothing, while a migration holds: `from` would be renamed
 * away, and `to`, when there, renamed over. */
export const renameInApp = (
  home: string,
  from: string,
  to: string,
): Effect.Effect<boolean, FileFailed> =>
  Effect.gen(function* () {
    if (yield* migrationHolds(home)) return yield* kept(from);
    yield* replace(from, to).pipe(
      Effect.mapError((failure) => new FileFailed({ cause: fileCause(failure) })),
    );
    return true;
  });

/** A new private file holding `text`: refused, as it was, when one is there. */
export const writeNewInApp = (path: string, text: string): Effect.Effect<void, FileFailed> =>
  files(() => writeFile(path, text, { mode: 0o600, flag: "wx" }));

/** A download's file, opened to add to what an earlier try left (`append`,
 * an empty one among it) or made new: never truncated, as what was there
 * and must go goes through `removeInApp` first. */
export const openDownload = (file: string, append: boolean): Promise<FileHandle> =>
  open(file, append ? "a" : "wx", 0o600);

/** Marks `version` bad, as the loader marks one that didn't start, so the
 * loader never picks it again: what Leave test builds does to each test
 * build on disk. Refused, `keptForMigration`, while a migration holds, as
 * the version may be what a recovery needs. */
export const markBadInApp = (home: string, version: string): Effect.Effect<void, FileFailed> =>
  Effect.gen(function* () {
    if (yield* migrationHolds(home)) return yield* keptForMigration(versionFolder(home, version));
    yield* reads(() => writeStart(home, version, { state: "bad" }));
  });

/** What a step that needed `path` removed or renamed fails with while a migration holds. */
export const keptForMigration = (path: string) =>
  new FileFailed({
    cause: new Error(`${path} is kept while a migration of the home holds`),
  });
