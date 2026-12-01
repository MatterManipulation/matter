import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { DATE_VERSION } from "../sdk/date-version.ts";
import { issuesText, problemText } from "../sdk/errors.ts";

// `<home>/migrating.json`: a migration of the home under way, written by the
// version migrating it after its snapshot is made and before its first live
// write, and rewritten whole, once, as that version commits. The loader reads
// `from`, `by`, `phase` and `snapshot` of it, and that reading is frozen
// (`eligible.ts`): while the record says "migrating" and its snapshot is
// there, every version but `by` opens the home as format `from`, so an older
// one can run, put the snapshot back and open the home as it was. The app
// writes it, the loader never does.

/** Where the record is. */
export const migratingFile = (home: string) => join(home, "migrating.json");
/** Where a migration's snapshots are, each a folder directly inside it. */
export const backupsFolder = (home: string) => join(home, "backups");

/** A snapshot's folder name, directly inside `backups/`: one name, never a
 * path. Any a system can make a folder of is read, as later Matters may name
 * their snapshots otherwise. */
const snapshotName = Schema.String.check(Schema.isBetweenCodePoints(1, 255)).check(
  Schema.makeFilter(
    (name) =>
      (name !== "." && name !== ".." && !/[/\\\0]/.test(name)) ||
      "a folder name directly inside backups/, not a path",
  ),
);

const homeFormat = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/** The record: the home's format before (`from`) and after (`to`), the
 * version migrating it (`by`), whether that version has committed, and its
 * snapshot's folder name in `backups/`. */
const migratingSchema = Schema.Struct({
  from: homeFormat,
  to: homeFormat,
  by: Schema.String.check(Schema.isPattern(DATE_VERSION)),
  phase: Schema.Literals(["migrating", "committed"]),
  snapshot: snapshotName,
});
export type Migrating = typeof migratingSchema.Type;

/** A record of a migration that can't be read, or whose snapshot isn't a
 * folder name directly inside `backups/`: Matter can't tell which code may
 * open the home, so none does. It is never passed over. */
export class MigrationUnreadable extends matterFailure<MigrationUnreadable>()(
  "HOME_MIGRATION_UNREADABLE",
  {
    fields: { home: Schema.String, report: Schema.String },
    message:
      "Matter can't read the record of an update it was making to your files, so it didn't open them.",
    guidance: ({ home }) =>
      `Matter left your conversations and settings in ${home} as they were, with that record, migrating.json, beside them. The newest Matter may read it: get it from the download page.`,
  },
) {}

/** The record as the loader reads it, at once and writing nothing: none when
 * there is none. Keys a later Matter adds are left unread. Refused,
 * HOME_MIGRATION_UNREADABLE, when it can't be read or doesn't fit, a
 * snapshot that is a path among them. */
export function readMigrating(home: string): Migrating | undefined {
  const path = migratingFile(home);
  const refused = (why: string) => new MigrationUnreadable({ home, report: `${path}: ${why}` });
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw refused(problemText(error));
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw refused(problemText(error));
  }
  const decoded = Schema.decodeUnknownResult(migratingSchema)(json);
  if (Result.isFailure(decoded)) throw refused(issuesText(decoded.failure));
  return decoded.success;
}

/** Whether the record's snapshot is there: a real folder, not a link,
 * directly inside a real `backups/` folder, not a link either. Refused,
 * HOME_MIGRATION_UNREADABLE, when that can't be told. */
export function snapshotThere(home: string, record: Migrating): boolean {
  const realFolder = (path: string) => {
    try {
      return lstatSync(path).isDirectory();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return false;
      throw new MigrationUnreadable({ home, report: `${path}: ${problemText(error)}` });
    }
  };
  return realFolder(backupsFolder(home)) && realFolder(join(backupsFolder(home), record.snapshot));
}
