// The homes of the A to B rehearsal (`scripts/rehearse-update.mjs`): a
// format-7 home with real-looking data, its whole-tree hash, and what its
// quark's database holds. Every home is a folder inside the system's
// temporary folder, checked before anything is written to it.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = resolve(import.meta.dirname, "..");
/** The golden format-7 home: settings changed from their defaults and a conversation. */
const FIXTURE = join(root, "tests", "fixtures", "home-format-7");
/** The quark whose stored files release B moves, and whose database it changes. */
export const NOTES = join("quarks", "notes");
/** The row only the database's write-ahead log holds. */
export const WAL_ROW = "committed, still only in the write-ahead log";

/** The homes of a person's own Matter, never a rehearsal's, wherever the temporary folder is. */
const OWN_HOMES = [".matter", ".matter-dev"].map((name) => join(homedir(), name));
/** Paths compared as the system does: without case on Windows. */
const spelled = (path) => (process.platform === "win32" ? path.toLowerCase() : path);
const under = (path, folder) =>
  spelled(path) === spelled(folder) || spelled(path).startsWith(spelled(folder + sep));
/** A path as the system resolves it: links followed and, on Windows, 8.3 short names long. */
const real = (path) => realpathSync.native(path);

/** `path`, real, when it exists inside the system's temporary folder and
 * outside the person's own Matter homes; refused otherwise. */
export function insideTemp(path) {
  const temp = real(tmpdir());
  const resolved = real(path);
  if (
    !spelled(resolved).startsWith(spelled(temp + sep)) ||
    OWN_HOMES.some((own) => under(resolved, own))
  )
    throw new Error(
      `${path} isn't a folder of its own inside the system's temporary folder (${temp}): refused`,
    );
  return resolved;
}

/** `path`, a new one whose folder is inside the temporary folder: checked before anything is written. */
function newInsideTemp(path) {
  insideTemp(dirname(path));
  if (existsSync(path)) throw new Error(`${path} exists already: refused`);
  return path;
}

/** A new folder inside the system's temporary folder. */
export async function tempFolder(prefix) {
  return insideTemp(await mkdtemp(join(real(tmpdir()), prefix)));
}

/** Copies a home into `to`, a new folder inside the temporary folder. */
export async function copyHome(from, to) {
  await cp(insideTemp(from), newInsideTemp(to), {
    recursive: true,
    verbatimSymlinks: true,
    force: false,
    errorOnExist: true,
  });
  return insideTemp(to);
}

/** The quark's database: row 1 in the main file, row 2 committed but only in
 * its write-ahead log, copied as its whole family while a writer holds it
 * open elsewhere, so no writer of the home's ever has it open. */
async function writeDatabase(folder, scratch) {
  const made = join(scratch, "notes.db");
  const db = new DatabaseSync(made);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
    db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)");
    db.prepare("INSERT INTO notes (text) VALUES (?)").run("in the main file");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.prepare("INSERT INTO notes (text) VALUES (?)").run(WAL_ROW);
    for (const name of ["notes.db", "notes.db-wal", "notes.db-shm"])
      await writeFile(join(folder, name), await readFile(join(scratch, name)));
  } finally {
    db.close();
  }
}

/** Makes a format-7 home in `home` (new, inside the temporary folder): the
 * golden home's settings and conversation, and a quark's stored data (its
 * notes, `attachmentsMiB` of attachments in 1 MiB files, and its database). */
export async function makeHome(home, { attachmentsMiB }) {
  await cp(FIXTURE, newInsideTemp(home), { recursive: true, force: false, errorOnExist: true });
  const notes = join(home, NOTES);
  await mkdir(join(notes, "attachments"), { recursive: true });
  await writeFile(
    join(notes, "notes.json"),
    `${JSON.stringify(
      {
        version: 1,
        data: {
          notes: [
            { id: "n1", text: "Ship the Alpha" },
            { id: "n2", text: "Rehearse its first update" },
          ],
        },
      },
      null,
      2,
    )}\n`,
  );
  for (let i = 0; i < attachmentsMiB; i += 1)
    await writeFile(
      join(notes, "attachments", `${String(i).padStart(5, "0")}.bin`),
      randomBytes(1 << 20),
    );
  const scratch = await tempFolder("matter-rehearse-db-");
  try {
    await writeDatabase(notes, scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Every entry under `home` but the top-level names in `leaving`, by its path
 * relative to the home: its kind, mode and, for a file, its content's sha256. */
export async function treeOf(home, leaving = []) {
  const entries = new Map();
  const walk = async (folder) => {
    for (const name of (await readdir(folder)).sort()) {
      const path = join(folder, name);
      const rel = relative(home, path).split(sep).join("/");
      if (folder === home && leaving.includes(name)) continue;
      const stat = await lstat(path);
      const mode = (stat.mode & 0o777).toString(8);
      if (stat.isDirectory()) {
        entries.set(rel, `d ${mode}`);
        await walk(path);
      } else if (stat.isFile())
        entries.set(
          rel,
          `f ${mode} ${createHash("sha256")
            .update(await readFile(path))
            .digest("hex")}`,
        );
      else if (stat.isSymbolicLink()) entries.set(rel, `l ${await readlink(path)}`);
      else entries.set(rel, `other ${mode}`);
    }
  };
  await walk(home);
  return entries;
}

/** One hash of a tree `treeOf` read. */
export const hashOf = (tree) =>
  createHash("sha256")
    .update([...tree].map(([path, what]) => `${path}\0${what}`).join("\n"))
    .digest("hex");

/** What differs between two trees `treeOf` read: each path added, removed or changed. */
export function differences(before, after) {
  const said = [];
  for (const [path, what] of before)
    if (!after.has(path)) said.push(`removed ${path}`);
    else if (after.get(path) !== what) said.push(`changed ${path}`);
  for (const path of after.keys()) if (!before.has(path)) said.push(`added ${path}`);
  return said;
}

/** The quark database's columns and rows, read from a copy of its files so
 * the home's own are never opened. */
export async function notesRows(home) {
  const scratch = await tempFolder("matter-rehearse-read-");
  try {
    for (const name of await readdir(join(home, NOTES)))
      if (name.startsWith("notes.db"))
        await writeFile(join(scratch, name), await readFile(join(home, NOTES, name)));
    const db = new DatabaseSync(join(scratch, "notes.db"));
    try {
      return {
        columns: db
          .prepare("PRAGMA table_info(notes)")
          .all()
          .map((column) => column.name),
        rows: db
          .prepare("SELECT text FROM notes ORDER BY id")
          .all()
          .map((row) => row.text),
      };
    } finally {
      db.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
