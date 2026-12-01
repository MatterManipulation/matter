// The pattern `docs/quark-contract.md` gives a quark for a SQLite database
// of its own (`tests/fixtures/own-database.ts`), run on real databases.

import { chmod, copyFile, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import Database from "better-sqlite3";
import * as Effect from "effect/Effect";
import { openNotes, VERSION } from "./fixtures/own-database.ts";
import { tempFolder } from "./temp-folder.ts";

const unix = process.platform !== "win32" && process.getuid?.() !== 0;
const folder = (name: string) => Effect.promise(() => tempFolder(`own-db-${name}`));
const names = (dir: string) => Effect.promise(async () => (await readdir(dir)).sort());
const bytes = (path: string) => Effect.promise(() => readFile(path));

/** A database at `version`, made by `sql`, closed. */
const made = (path: string, version: number, sql: string) => {
  const db = new Database(path);
  db.exec(sql);
  db.pragma(`user_version = ${version}`);
  db.close();
};
/** Its version and notes' columns, read without write access. */
const readBack = (path: string) => {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    return {
      version: Number(db.pragma("user_version", { simple: true })),
      columns: (
        db.prepare("SELECT name FROM pragma_table_info('notes')").all() as { name: string }[]
      ).map((column) => column.name),
      rows: db.prepare("SELECT * FROM notes").all(),
    };
  } finally {
    db.close();
  }
};
const VERSION_1 = "CREATE TABLE notes (id TEXT PRIMARY KEY, text TEXT NOT NULL) STRICT;";

it.effect("a new database is made at this version, private", () =>
  Effect.gen(function* () {
    const dir = yield* folder("new");
    yield* Effect.scoped(openNotes(dir));
    expect(readBack(join(dir, "notes.db"))).toEqual({
      version: VERSION,
      columns: ["id", "text", "at"],
      rows: [],
    });
    expect((yield* names(dir)).filter((name) => name.includes(".bak"))).toEqual([]);
    if (unix)
      expect((yield* Effect.promise(() => stat(join(dir, "notes.db")))).mode & 0o777).toBe(0o600);
  }),
);

it.effect("an older database is copied whole, private, then stepped, keeping its rows", () =>
  Effect.gen(function* () {
    const dir = yield* folder("older");
    const path = join(dir, "notes.db");
    made(path, 1, `${VERSION_1} INSERT INTO notes VALUES ('a', 'Buy milk');`);
    yield* Effect.scoped(openNotes(dir));
    expect(readBack(path)).toEqual({
      version: 2,
      columns: ["id", "text", "at"],
      rows: [{ id: "a", text: "Buy milk", at: null }],
    });
    // The copy is the database as version 1 had it.
    expect(readBack(join(dir, "notes.db.v1.bak"))).toEqual({
      version: 1,
      columns: ["id", "text"],
      rows: [{ id: "a", text: "Buy milk" }],
    });
    if (unix)
      expect((yield* Effect.promise(() => stat(join(dir, "notes.db.v1.bak")))).mode & 0o777).toBe(
        0o600,
      );
  }),
);

it.effect("a step that fails is rolled back, the version unchanged, the copy kept", () =>
  Effect.gen(function* () {
    const dir = yield* folder("failing");
    const path = join(dir, "notes.db");
    // Version 1 with a column step 2 adds: the step fails.
    made(path, 1, "CREATE TABLE notes (id TEXT PRIMARY KEY, text TEXT NOT NULL, at TEXT) STRICT;");
    const failed = yield* Effect.flip(Effect.scoped(openNotes(dir)));
    expect(failed).toMatchObject({
      _tag: "NOTES_NOT_MIGRATED",
      copy: join(dir, "notes.db.v1.bak"),
    });
    expect(readBack(path)).toMatchObject({ version: 1, columns: ["id", "text", "at"] });
  }),
);

it.effect("a newer database is refused untouched, its WAL file still there", () =>
  Effect.gen(function* () {
    const dir = yield* folder("newer");
    const source = yield* folder("newer-source");
    // A newer version's database with its last writes still in its WAL, as a
    // process that stopped leaves it: the files copied while it is open.
    const writer = new Database(join(source, "notes.db"));
    writer.pragma("journal_mode = WAL");
    writer.pragma("wal_autocheckpoint = 0");
    writer.exec(`${VERSION_1} INSERT INTO notes VALUES ('a', 'kept');`);
    writer.pragma("user_version = 9");
    for (const name of ["notes.db", "notes.db-wal"])
      yield* Effect.promise(() => copyFile(join(source, name), join(dir, name)));
    writer.close();
    const before = {
      db: yield* bytes(join(dir, "notes.db")),
      wal: yield* bytes(join(dir, "notes.db-wal")),
    };
    expect(before.wal.length).toBeGreaterThan(0);
    const failed = yield* Effect.flip(Effect.scoped(openNotes(dir)));
    expect(failed).toMatchObject({ _tag: "NOTES_TOO_NEW", saved: 9 });
    expect((yield* bytes(join(dir, "notes.db"))).equals(before.db)).toBe(true);
    expect((yield* bytes(join(dir, "notes.db-wal"))).equals(before.wal)).toBe(true);
    expect((yield* names(dir)).filter((name) => name.includes(".bak"))).toEqual([]);
  }),
);

it.effect("a populated database at version 0, or below it, is refused untouched", () =>
  Effect.gen(function* () {
    for (const version of [0, -1]) {
      const dir = yield* folder(`unknown${version}`);
      const path = join(dir, "notes.db");
      made(path, version, "CREATE TABLE other (id TEXT);");
      const before = yield* bytes(path);
      const failed = yield* Effect.flip(Effect.scoped(openNotes(dir)));
      expect(failed).toMatchObject({ _tag: "NOTES_UNKNOWN", saved: version });
      expect((yield* bytes(path)).equals(before)).toBe(true);
      expect(yield* names(dir)).toEqual(["notes.db"]);
    }
  }),
);

it.effect("a copy already there is never written over: the new one goes beside it", () =>
  Effect.gen(function* () {
    const dir = yield* folder("beside");
    made(join(dir, "notes.db"), 1, `${VERSION_1} INSERT INTO notes VALUES ('a', 'now');`);
    yield* Effect.promise(() => writeFile(join(dir, "notes.db.v1.bak"), "an earlier copy"));
    yield* Effect.scoped(openNotes(dir));
    expect(yield* Effect.promise(() => readFile(join(dir, "notes.db.v1.bak"), "utf8"))).toBe(
      "an earlier copy",
    );
    expect(readBack(join(dir, "notes.db.v1.2.bak")).rows).toEqual([{ id: "a", text: "now" }]);
  }),
);

it.effect.skipIf(!unix)(
  "a copy that can't be made leaves the database untouched and nothing beside it",
  () =>
    Effect.gen(function* () {
      const dir = yield* folder("no-copy");
      const path = join(dir, "notes.db");
      made(path, 1, VERSION_1);
      const before = yield* bytes(path);
      yield* Effect.promise(() => chmod(dir, 0o500));
      const failed = yield* Effect.flip(Effect.scoped(openNotes(dir))).pipe(
        Effect.ensuring(Effect.promise(() => chmod(dir, 0o700))),
      );
      expect(failed._tag).toBe("NOTES_NOT_COPIED");
      expect((yield* bytes(path)).equals(before)).toBe(true);
      expect(yield* names(dir)).toEqual(["notes.db"]);
    }),
);
