// The one way a quark versions a SQLite database of its own, whole:
// `docs/quark-contract.md` (A database of its own) quotes it, and
// `tests/own-database.test.ts` runs it. As the official quarks that keep a
// database do, nothing opens it for writing until its version is known.

import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, linkSync, openSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CodedError } from "@matter/sdk";
import Database from "better-sqlite3";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const FILE = "notes.db";

/** Each step takes the database one version up: the first from a new one. */
const STEPS: readonly string[] = [
  "CREATE TABLE notes (id TEXT PRIMARY KEY, text TEXT NOT NULL) STRICT",
  "ALTER TABLE notes ADD COLUMN at TEXT",
];
/** The version this code writes: one for each step. */
export const VERSION = STEPS.length;

export class NotesTooNew extends CodedError<NotesTooNew>()("NOTES_TOO_NEW", {
  fields: { saved: Schema.Int },
  message: ({ saved }) =>
    `notes.db was saved by a newer version of this quark, as version ${saved}, and this one reads up to version ${VERSION}. It is untouched.`,
  guidance: "Update the quark, and it opens the file again.",
}) {}
/** A database this code never wrote: populated at version 0, or below it. */
export class NotesUnknown extends CodedError<NotesUnknown>()("NOTES_UNKNOWN", {
  fields: { saved: Schema.Int },
  message: "notes.db isn't a database this quark keeps. It is untouched.",
}) {}
export class NotesUnreadable extends CodedError<NotesUnreadable>()("NOTES_UNREADABLE", {
  fields: { cause: Schema.Defect() },
  message: "notes.db can't be opened. It is untouched.",
}) {}
export class NotesNotCopied extends CodedError<NotesNotCopied>()("NOTES_NOT_COPIED", {
  fields: { cause: Schema.Defect() },
  message: "notes.db couldn't be copied before updating it. It is untouched.",
}) {}
/** A step failed: the database is at its last whole step, and `copy`, where
 * it was older, holds it as it was. */
export class NotesNotMigrated extends CodedError<NotesNotMigrated>()("NOTES_NOT_MIGRATED", {
  fields: { copy: Schema.optionalKey(Schema.String), cause: Schema.Defect() },
  message: ({ copy }) =>
    copy === undefined
      ? "notes.db couldn't be made for this version."
      : `notes.db couldn't be updated for this version. A copy of it as it was is at ${copy}.`,
}) {}

/** Puts the bytes of `file` on the disk, opened for writing as Windows
 * needs to flush a file. */
const syncedFile = (file: string) => {
  const handle = openSync(file, "r+");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
};
/** Puts the names in `folder` on the disk; Windows gives no folder to sync. */
const syncedFolder = (folder: string) => {
  if (process.platform === "win32") return;
  const handle = openSync(folder, "r");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
};

/** The version `file` holds, read without write access: none where there is
 * no file, or an empty database at version 0, which is new. */
const versionOf = (file: string): number | "new" => {
  if (statSync(file, { throwIfNoEntry: false }) === undefined) return "new";
  // Read-only, it never checkpoints or removes a WAL file, nor creates the
  // database; it may leave sidecars beside it, an empty -wal and a -shm index.
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const at = Number(db.pragma("user_version", { simple: true }));
    if (at !== 0) return at;
    return db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get() === undefined ? "new" : 0;
  } finally {
    db.close();
  }
};

/** A whole copy of `file` at version `at`, on the disk, at the first of its
 * names that is free: `<file>.v<at>.bak`, then `.v<at>.2.bak`, and on.
 * VACUUM INTO fills a hidden file, made empty and private, from a read-only
 * connection; synced, it is linked to the copy's name, which never replaces
 * what is there, so no name ever shows a partial copy. The hidden file goes
 * whatever happens. */
const copied = (file: string, at: number): string => {
  const hidden = join(dirname(file), `.${basename(file)}.${process.pid}.${randomUUID()}`);
  try {
    closeSync(openSync(hidden, "wx", 0o600));
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      db.prepare("VACUUM INTO ?").run(hidden);
    } finally {
      db.close();
    }
    syncedFile(hidden);
    for (let nth = 1; ; nth++) {
      const copy = nth === 1 ? `${file}.v${at}.bak` : `${file}.v${at}.${nth}.bak`;
      try {
        linkSync(hidden, copy);
      } catch (cause) {
        if (cause && typeof cause === "object" && "code" in cause && cause.code === "EEXIST")
          continue;
        throw cause;
      }
      syncedFolder(dirname(copy));
      return copy;
    }
  } finally {
    rmSync(hidden, { force: true });
  }
};

/** Opens the quark's database in `dataDir` at VERSION for the run: a newer
 * or unknown one refused untouched, an older one copied, then stepped. */
export const openNotes = (dataDir: string) =>
  Effect.gen(function* () {
    const file = join(dataDir, FILE);
    const at = yield* Effect.try({
      try: () => versionOf(file),
      catch: (cause) => new NotesUnreadable({ cause }),
    });
    if (at !== "new" && at > VERSION) return yield* new NotesTooNew({ saved: at });
    if (at !== "new" && at < 1) return yield* new NotesUnknown({ saved: at });
    const copy =
      at === "new" || at === VERSION
        ? undefined
        : yield* Effect.try({
            try: () => copied(file, at),
            catch: (cause) => new NotesNotCopied({ cause }),
          });
    const db = yield* Effect.acquireRelease(
      Effect.try({
        try: () => new Database(file),
        catch: (cause) => new NotesUnreadable({ cause }),
      }),
      (db) => Effect.sync(() => db.close()),
    );
    yield* Effect.try({
      try: () => {
        if (process.platform !== "win32") chmodSync(file, 0o600);
        db.pragma("journal_mode = WAL");
        // Each step and its version in one transaction: a step that fails
        // leaves the database at the last whole one.
        for (const [index, step] of STEPS.entries())
          if (index >= (at === "new" ? 0 : at))
            db.transaction(() => {
              db.exec(step);
              db.pragma(`user_version = ${index + 1}`);
            })();
      },
      catch: (cause) => new NotesNotMigrated(copy === undefined ? { cause } : { copy, cause }),
    });
    return db;
  });
