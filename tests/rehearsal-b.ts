// Rehearsal "B" test helper: populates a copy of `tests/fixtures/home-format-7`
// with real-looking data (settings, a file to move to an absent destination, an
// absent file to create, a SQLite database with a committed row still only in
// its WAL, an empty directory, and a large unrelated tree), snapshots declared
// roots through the test snapshot maker, mutates them, and stops at chosen points.
import { createHash } from "node:crypto";
import { copyFile, cp, lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import { type Migrating, migratingFile } from "../src/home/migrating.ts";
import { homeTree } from "./home-tree.ts";
import { makeRestoreSnapshot } from "./restore-snapshot-maker.ts";

const FORMAT_7_FIXTURE = resolve("tests/fixtures/home-format-7");

/** Deterministic SHA-256 over every path, mode and file payload under `folder`. */
async function hashTree(folder: string): Promise<string> {
  const hash = createHash("sha256");
  const entries = (await readdir(folder, { recursive: true, withFileTypes: true }))
    .map((entry) => {
      const full = join(entry.parentPath, entry.name);
      return { full, rel: relative(folder, full).split(sep).join("/"), entry };
    })
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  for (const { full, rel, entry } of entries) {
    const st = await lstat(full);
    hash.update(`${rel}\0${entry.isDirectory() ? "d" : "f"}\0${st.mode & 0o777}\0`);
    if (entry.isFile()) hash.update(await readFile(full));
  }
  return hash.digest("hex");
}

/** Creates an uncheckpointed SQLite database where row 1 is in `app.db` and
 * row 2 (`wal-only-committed-row`) exists ONLY in `app.db-wal`. */
async function createWalOnlyDatabase(targetDir: string, scratchDir: string): Promise<void> {
  await mkdir(scratchDir, { recursive: true });
  await mkdir(targetDir, { recursive: true });
  const scratchDb = join(scratchDir, "app.db");
  const db = new DatabaseSync(scratchDb);
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA wal_autocheckpoint = 0;");
    db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);");
    db.exec("INSERT INTO notes (id, body) VALUES (1, 'checkpointed-row');");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    db.exec("INSERT INTO notes (id, body) VALUES (2, 'wal-only-committed-row');");
    // Copy while `db` is still open so closing `db` doesn't checkpoint the WAL.
    await copyFile(scratchDb, join(targetDir, "app.db"));
    await copyFile(`${scratchDb}-wal`, join(targetDir, "app.db-wal"));
  } finally {
    db.close();
  }
  await rm(scratchDir, { recursive: true, force: true });
  // Prove the fixture really holds row 2 ONLY in the WAL, not in the main DB.
  const mainBytes = await readFile(join(targetDir, "app.db"));
  const walBytes = await readFile(join(targetDir, "app.db-wal"));
  expect(mainBytes.includes(Buffer.from("wal-only-committed-row"))).toBe(false);
  expect(walBytes.includes(Buffer.from("wal-only-committed-row"))).toBe(true);
}

/** Reads all rows from a copy of the database so opening SQLite never
 * checkpoints the live restored home before raw-byte checks. */
async function readDatabaseRows(
  dbDir: string,
  scratchDir: string,
): Promise<{ id: number; body: string }[]> {
  await mkdir(scratchDir, { recursive: true });
  await cp(dbDir, scratchDir, { recursive: true });
  const db = new DatabaseSync(join(scratchDir, "app.db"));
  try {
    return db.prepare("SELECT id, body FROM notes ORDER BY id").all() as {
      id: number;
      body: string;
    }[];
  } finally {
    db.close();
    await rm(scratchDir, { recursive: true, force: true });
  }
}

export interface PreparedRehearsal {
  readonly rootDir: string;
  readonly home: string;
  readonly declaredRoots: readonly string[];
  readonly originalHomeJson: Buffer;
  readonly originalViewPreferences: Buffer;
  readonly originalPerson: Buffer;
  readonly originalDbBytes: Buffer;
  readonly originalWalBytes: Buffer;
  readonly originalKeepBytes: Buffer;
  readonly originalKeepIno: number;
  readonly originalUnrelatedHash: string;
}

/** Prepares a format-7 home filled with real-looking data and a large
 * unrelated tree beside the migration's declared roots. */
export async function prepareRehearsalHome(rootDir: string): Promise<PreparedRehearsal> {
  const home = join(rootDir, "home");
  await cp(FORMAT_7_FIXTURE, home, { recursive: true });
  // The frozen fixture carries sample process records; a cleanly stopped home
  // entering a migration starts with an empty process ledger.
  await writeFile(join(home, "processes.json"), "[]\n", { mode: 0o600 });

  // SQLite database with a committed row still only in its WAL, plus an empty
  // directory and a nested file B leaves unchanged.
  const dbDir = join(home, "rehearsal-db");
  await createWalOnlyDatabase(dbDir, join(rootDir, "wal-scratch"));
  await mkdir(join(dbDir, "empty"), { recursive: true, mode: 0o700 });
  await mkdir(join(dbDir, "nested"), { recursive: true, mode: 0o700 });
  await writeFile(join(dbDir, "nested", "keep.txt"), "unchanged across migration\n", {
    mode: 0o600,
  });

  // Large unrelated tree beside the declared roots (~1 MiB across nested dirs)
  // that neither B nor the restorer may ever touch.
  const unrelated = join(home, "unrelated-tree");
  for (let i = 0; i < 8; i += 1) {
    const sub = join(unrelated, `bucket-${i}`, "nested");
    await mkdir(sub, { recursive: true, mode: 0o700 });
    await writeFile(join(sub, `blob-${i}.bin`), Buffer.alloc(128 * 1024, i + 1), { mode: 0o600 });
  }

  return {
    rootDir,
    home,
    declaredRoots: [
      "view-preferences.json",
      "person.json",
      "profile",
      "format-8-index.json",
      "rehearsal-db",
    ],
    originalHomeJson: await readFile(join(home, "home.json")),
    originalViewPreferences: await readFile(join(home, "view-preferences.json")),
    originalPerson: await readFile(join(home, "person.json")),
    originalDbBytes: await readFile(join(dbDir, "app.db")),
    originalWalBytes: await readFile(join(dbDir, "app.db-wal")),
    originalKeepBytes: await readFile(join(dbDir, "nested", "keep.txt")),
    originalKeepIno: (await lstat(join(dbDir, "nested", "keep.txt"))).ino,
    originalUnrelatedHash: await hashTree(unrelated),
  };
}

export interface RehearsalRun {
  readonly snapshotName: string;
  readonly snapshotPath: string;
  readonly snapshotTreeBefore: Awaited<ReturnType<typeof homeTree>>;
  readonly record: Migrating;
}

/** Runs rehearsal "B": snapshots declared roots through the test maker, writes
 * pending `migrating.json`, mutates the live home (settings shape, absent file,
 * moved file, SQLite DB + WAL destroyed, empty dir deleted, extra files added),
 * and stops either BEFORE or AFTER raising `home.json` to format 8. */
export async function runRehearsalB(
  prepared: PreparedRehearsal,
  options: {
    readonly stopAt: "before-header" | "after-header";
    readonly snapshotName?: string;
    readonly by?: string;
  },
): Promise<RehearsalRun> {
  const { home, declaredRoots } = prepared;
  const snapshotName = options.snapshotName ?? "format-7-rehearsal";
  const by = options.by ?? "2026.12.01.00";

  const { snapshotPath } = await makeRestoreSnapshot(home, snapshotName, declaredRoots, {
    extraTopLevel: { from: 7, to: 8, by },
  });
  const snapshotTreeBefore = await homeTree(snapshotPath);

  const record: Migrating = {
    from: 7,
    to: 8,
    by,
    phase: "migrating",
    snapshot: snapshotName,
  };
  await writeFile(migratingFile(home), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });

  // 1. Change settings file's shape (Alpha's strict reader would refuse this).
  await writeFile(
    join(home, "view-preferences.json"),
    `${JSON.stringify({ version: 8, notifications: { mode: "both" }, clock: 24 }, null, 2)}\n`,
    { mode: 0o600 },
  );

  // 2. Create a file that was absent.
  await writeFile(
    join(home, "format-8-index.json"),
    `${JSON.stringify({ createdBy: by, format: 8 })}\n`,
    { mode: 0o600 },
  );

  // 3. Move a populated file (`person.json`) to a previously absent place (`profile/person-v8.json`).
  const person = JSON.parse(await readFile(join(home, "person.json"), "utf8"));
  await mkdir(join(home, "profile"), { recursive: true, mode: 0o700 });
  await writeFile(
    join(home, "profile", "person-v8.json"),
    `${JSON.stringify({ v: 8, person })}\n`,
    { mode: 0o600 },
  );
  await rm(join(home, "person.json"));

  // 4. Mutate SQLite database (deleting the WAL-only row and checkpointing/removing WAL),
  //    remove empty directory, and add extra files inside `rehearsal-db/`.
  const dbDir = join(home, "rehearsal-db");
  const db = new DatabaseSync(join(dbDir, "app.db"));
  try {
    db.exec("ALTER TABLE notes ADD COLUMN migrated INTEGER NOT NULL DEFAULT 1;");
    db.exec("DELETE FROM notes WHERE id = 2;");
    db.exec("INSERT INTO notes (id, body, migrated) VALUES (3, 'written-by-b', 1);");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    db.exec("PRAGMA journal_mode = DELETE;");
  } finally {
    db.close();
  }
  await rm(join(dbDir, "empty"), { recursive: true, force: true });
  await writeFile(join(dbDir, "extra-from-b.txt"), "extra file created by B\n");
  await mkdir(join(dbDir, "extra-dir"), { recursive: true });
  await writeFile(join(dbDir, "extra-dir", "nested.txt"), "extra nested file\n");

  if (options.stopAt === "after-header") {
    await writeFile(join(home, "home.json"), `${JSON.stringify({ format: 8 }, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  return { snapshotName, snapshotPath, snapshotTreeBefore, record };
}

/** Verifies every post-restore invariant after a successful restore of a
 * rehearsal home. */
export async function assertRestoredRehearsal(
  prepared: PreparedRehearsal,
  run: RehearsalRun,
  options: { readonly keepReplaced?: boolean } = {},
): Promise<void> {
  const { home, rootDir } = prepared;
  const dbDir = join(home, "rehearsal-db");

  // Original files' bytes restored exactly.
  expect(await readFile(join(home, "view-preferences.json"))).toEqual(
    prepared.originalViewPreferences,
  );
  expect(await readFile(join(home, "person.json"))).toEqual(prepared.originalPerson);
  expect(await readFile(join(dbDir, "app.db"))).toEqual(prepared.originalDbBytes);
  expect(await readFile(join(dbDir, "app.db-wal"))).toEqual(prepared.originalWalBytes);
  expect(await readFile(join(dbDir, "nested", "keep.txt"))).toEqual(prepared.originalKeepBytes);
  // In-place by hash: an unchanged file inside a directory root was never rewritten.
  if (!options.keepReplaced && process.platform !== "win32")
    expect((await lstat(join(dbDir, "nested", "keep.txt"))).ino).toBe(prepared.originalKeepIno);

  // Absent destinations are absent again, and extra entries under roots are gone.
  await expect(lstat(join(home, "format-8-index.json"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(lstat(join(home, "profile"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(lstat(join(dbDir, "extra-from-b.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(lstat(join(dbDir, "extra-dir"))).rejects.toMatchObject({ code: "ENOENT" });

  // Empty directory inside directory root recreated.
  const emptyStat = await lstat(join(dbDir, "empty"));
  expect(emptyStat.isDirectory()).toBe(true);
  expect(await readdir(join(dbDir, "empty"))).toEqual([]);

  // Row that was ONLY in the WAL is readable again.
  const rows = await readDatabaseRows(dbDir, join(rootDir, `verify-db-${Date.now()}`));
  expect(rows).toEqual([
    { id: 1, body: "checkpointed-row" },
    { id: 2, body: "wal-only-committed-row" },
  ]);

  // Unrelated tree is byte-for-byte untouched.
  expect(await hashTree(join(home, "unrelated-tree"))).toBe(prepared.originalUnrelatedHash);

  // `home.json` is byte-identical to its original, and `migrating.json` is gone.
  expect(await readFile(join(home, "home.json"))).toEqual(prepared.originalHomeJson);
  await expect(lstat(migratingFile(home))).rejects.toMatchObject({ code: "ENOENT" });

  // The snapshot is byte-identical to before (never consumed or modified).
  expect(await homeTree(run.snapshotPath)).toEqual(run.snapshotTreeBefore);

  // No leftover `.mr.*` temporary sibling files anywhere in the home.
  const allEntries = await readdir(home, { recursive: true });
  const leftovers = allEntries.filter((entry) =>
    entry.split(sep).some((part) => part.startsWith(".mr.")),
  );
  expect(leftovers).toEqual([]);
}
