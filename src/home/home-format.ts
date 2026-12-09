import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemText } from "../sdk/errors.ts";
import { syncFolderSync } from "../sdk/files.ts";
import { type Migrating, MigrationUnreadable, readMigrating } from "./migrating.ts";

/** The only home format this Matter writes. */
export const HOME_FORMAT = 7;
/** The oldest home format this Matter's code opens, which a release names
 * as its `minHomeFormat`: a later release may raise it, and a home below it
 * is an older one (`HomeFormatMismatch`) that a downloaded version may still
 * open. */
export const MIN_HOME_FORMAT = 7;
/** The first public release's home format, the floor every home is read
 * against, for good: a home below it is from before the public release,
 * and its refusal says so. Frozen in every loader. */
export const FIRST_PUBLIC_HOME_FORMAT = 7;

const FILE = "home.json";
/** Read only the format. Other keys may belong to another Matter and are
 * left unread. */
const formatNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const readSchema = Schema.Struct({ format: formatNumber });

/** The formats a Matter opens, in words. */
const opens = (min: number, max: number) =>
  min === max ? `format ${min}` : `formats ${min} to ${max}`;

/** The home's own record of its format can't be read. */
class HomeFormatUnreadable extends matterFailure<HomeFormatUnreadable>()("HOME_FORMAT_UNREADABLE", {
  fields: { home: Schema.String, report: Schema.String },
  message: "Matter can't tell which Matter last opened your files",
  guidance: ({ home }) =>
    `Matter left your conversations and settings in ${home} as they were. Its home.json, which says which Matter made them, can't be read: put back a copy of that folder from before if you have one, or move it aside and open Matter again to start new.`,
}) {}
/** Shared refusal words when a pending migration has no usable backup folder,
 * used identically by the opening gate and the restorer on either side of the
 * header's rise. */
export const MISSING_BACKUP_MESSAGE =
  "An update to Matter was interrupted, and Matter couldn't find a usable backup, so it left your files closed.";

export const missingBackupGuidance = (home: string, snapshot: string) =>
  `Matter couldn't find a usable backup at ${snapshot}. It left ${home} closed so nothing is overwritten. Get Matter from the download page to finish the update, or restore a copy of ${home} from before.`;

/** A home no code here opens: newer than it, or older than it converts. */
export class HomeFormatMismatch extends matterFailure<HomeFormatMismatch>()(
  "HOME_FORMAT_MISMATCH",
  {
    fields: {
      home: Schema.String,
      newer: Schema.Boolean,
      /** The home's format, and the formats this Matter opens. */
      format: Schema.Int,
      min: Schema.Int,
      max: Schema.Int,
      /** Set when a pending migration's backup folder is missing or unusable. */
      snapshot: Schema.optionalKey(Schema.String),
      report: Schema.String,
    },
    message: ({ newer, snapshot }) =>
      snapshot !== undefined
        ? MISSING_BACKUP_MESSAGE
        : newer
          ? "These files are from a newer version of Matter, which this one can't open."
          : "These files are from an older version of Matter, which this one can't open.",
    guidance: ({ home, newer, format, min, max, snapshot }) =>
      snapshot !== undefined
        ? missingBackupGuidance(home, snapshot)
        : `They are format ${format}, and this Matter opens ${opens(min, max)}. Matter left your conversations and settings in ${home} as they were. ${newer ? "Get the newest Matter to open them" : "Get a Matter that opens them"}, or move that folder aside and open Matter again to start new.`,
  },
) {}
/** A home from before the public release: older than `FIRST_PUBLIC_HOME_FORMAT`. */
class HomeBeforeRelease extends matterFailure<HomeBeforeRelease>()("HOME_BEFORE_RELEASE", {
  fields: { home: Schema.String, format: Schema.Int, report: Schema.String },
  message:
    "These files are from a Matter from before its public release, and this one doesn't open them.",
  guidance: ({ home, format }) =>
    `They are format ${format}, and Matter opens format ${FIRST_PUBLIC_HOME_FORMAT} and later. Matter left your conversations and settings in ${home} as they were: move that folder aside and open Matter again to start new.`,
}) {}
/** A folder with files in it and no `home.json`: Matter can't tell what made it. */
class HomeNoFormat extends matterFailure<HomeNoFormat>()("HOME_NO_FORMAT", {
  fields: { home: Schema.String, report: Schema.String },
  message:
    "This folder has files in it but no home.json, so Matter can't tell what made them, and doesn't open it.",
  guidance: ({ home }) =>
    `Matter left ${home} as it was: move that folder aside and open Matter again to start new.`,
}) {}
/** The home's folder, its first file or Electron's folder in it couldn't be made. */
class HomeNotMade extends matterFailure<HomeNotMade>()("HOME_NOT_MADE", {
  fields: { home: Schema.String, why: Schema.String, report: Schema.String },
  message: "Matter couldn't make its folder, so it didn't start.",
  guidance: ({ home, why }) => `Its folder is ${home}. ${why}`,
}) {}
/** A migration of the home is still pending, and this owner may not restore
 * or finish it: only Matter itself, started under its loader, does. */
export class HomeMigrationPending extends matterFailure<HomeMigrationPending>()(
  "HOME_MIGRATION_PENDING",
  {
    fields: { home: Schema.String, report: Schema.String },
    message: "Matter was updating your files and didn't finish, so they can't be opened here.",
    guidance: ({ home }) =>
      `Matter left ${home} as it was. Open Matter so it can put your files back or finish the update, then try again.`,
  },
) {}

/** Why a home couldn't be made, in the person's words, from what the system
 * answered: a drive that can't make the hard link the first stamp is made
 * with is refused as that, never written another way. */
export function homeNotMade(home: string, error: unknown): HomeNotMade {
  const { code, syscall } = error as NodeJS.ErrnoException;
  const why =
    syscall === "link" &&
    (code === "ENOTSUP" ||
      code === "EOPNOTSUPP" ||
      code === "EPERM" ||
      code === "ENOSYS" ||
      code === "EXDEV")
      ? "This drive can't make hard links, which Matter makes its first file with: choose a folder on another drive."
      : code === "ENOSPC"
        ? "The disk is full: free some space, then open Matter again."
        : code === "EROFS"
          ? "The drive is read-only."
          : code === "EACCES" || code === "EPERM"
            ? "Matter may not write there."
            : `The system said: ${problemText(error)}.`;
  return new HomeNotMade({ home, why, report: `${home}: ${problemText(error)}` });
}

/** Why this Matter doesn't open a home. */
export type HomeRefused =
  | HomeFormatUnreadable
  | HomeBeforeRelease
  | HomeNoFormat
  | HomeFormatMismatch
  | HomeNotMade;

/** Whether `error` is one of the home's refusals, as opposed to a bug. */
export const isHomeRefused = (error: unknown): error is HomeRefused =>
  error instanceof HomeFormatUnreadable ||
  error instanceof HomeBeforeRelease ||
  error instanceof HomeNoFormat ||
  error instanceof HomeFormatMismatch ||
  error instanceof HomeNotMade;

/** `home.json`'s header as this Matter reads it: a new home, a missing or
 * empty folder; or the format it says, at least `FIRST_PUBLIC_HOME_FORMAT`. */
export type HomeHeader =
  | { readonly kind: "new" }
  | { readonly kind: "format"; readonly format: number };

/** The header, read at once, as the loader reads it before Electron writes
 * anything to the home: only the format, and nothing written. Refused
 * HOME_FORMAT_UNREADABLE when it can't be read, HOME_BEFORE_RELEASE below
 * the public floor, and HOME_NO_FORMAT for a nonempty folder without it,
 * which is never stamped. */
export function readHeader(home: string): HomeHeader {
  const path = join(home, FILE);
  const read = (): string | undefined => {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new HomeFormatUnreadable({ home, report: `${path}: ${problemText(error)}` });
    }
  };
  // Read again once the folder is seen not to be empty: whatever a start
  // makes in a home it makes after home.json, so a start racing this one has
  // stamped it by then.
  let text = read();
  if (text === undefined) {
    if (isNewHome(home)) return { kind: "new" };
    text = read();
  }
  if (text === undefined)
    throw new HomeNoFormat({ home, report: `${home} has no home.json and is not empty` });
  let format: number;
  try {
    // Whatever else a newer one holds is left unread.
    ({ format } = Schema.decodeUnknownSync(readSchema)(JSON.parse(text)));
  } catch (error) {
    throw new HomeFormatUnreadable({ home, report: `${path}: ${problemText(error)}` });
  }
  if (format < FIRST_PUBLIC_HOME_FORMAT)
    throw new HomeBeforeRelease({
      home,
      format,
      report: `${path} says format ${format}; the public release's is ${FIRST_PUBLIC_HOME_FORMAT}`,
    });
  return { kind: "format", format };
}

/** What a stamp under way writes first, beside the home's `home.json`. */
const STAMPING = /^home\.json\.[0-9a-f-]{36}\.new$/;

/** Only a missing or empty folder is a new home. Another start's stamp under
 * way, or one a crash cut short, is nothing yet: its file only ever becomes
 * `home.json`. */
function isNewHome(home: string): boolean {
  try {
    return readdirSync(home).every((name) => STAMPING.test(name));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** Installs `home.json` at `format` only where there is none, whole: its
 * text is written beside it and linked in, so no Matter ever reads part of
 * it. Of two Matters starting on one empty home, the first stamp stands.
 * Refused, HOME_NOT_MADE, when the folder or the stamp can't be made. */
export function stampHome(home: string, format: number): void {
  const path = join(home, FILE);
  const written = `${path}.${randomUUID()}.new`;
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const handle = openSync(written, "wx", 0o600);
    try {
      writeFileSync(handle, `${JSON.stringify({ format }, null, 2)}\n`);
      if (process.platform !== "win32") fchmodSync(handle, 0o600);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    try {
      linkSync(written, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    rmSync(written, { force: true });
    syncFolderSync(home);
  } catch (error) {
    throw homeNotMade(home, error);
  } finally {
    rmSync(written, { force: true });
  }
}

/** Why a standalone owner (`claimHome`) refuses a home. */
export type ClaimRefusal = HomeRefused | MigrationUnreadable | HomeMigrationPending;

/** Checks that a migration record holds with `home.json`'s `format`, by the
 * loader's exact rule: `from < to`, header at `from` or `to` while pending,
 * and at `to` once committed. Throws `MigrationUnreadable` otherwise. */
export function checkMigratingRecord(home: string, format: number, record: Migrating): void {
  const { from, to, phase } = record;
  const holds =
    from < to && (phase === "committed" ? format === to : format === from || format === to);
  if (!holds)
    throw new MigrationUnreadable({
      home,
      report: `migrating.json says ${phase} from ${from} to ${to}, and home.json says ${format}`,
    });
}

/** Read-only check of `<home>/migrating.json` alone for standalone CLI tools
 * (`matter-quark`, `matter mcp`): refuses a pending or unreadable record and
 * tells the person to open Matter. A committed or absent record returns undefined. */
export function pendingMigrationRefusal(
  home: string,
): MigrationUnreadable | HomeMigrationPending | undefined {
  let record: Migrating | undefined;
  try {
    record = readMigrating(home);
  } catch (error) {
    if (error instanceof MigrationUnreadable) return error;
    throw error;
  }
  if (record?.phase === "migrating")
    return new HomeMigrationPending({
      home,
      report: `${home} has a pending migration (${record.from} -> ${record.to} by ${record.by})`,
    });
  return undefined;
}

export const formatMismatch = (home: string, format: number) =>
  new HomeFormatMismatch({
    home,
    newer: format > HOME_FORMAT,
    format,
    min: HOME_FORMAT,
    max: HOME_FORMAT,
    report: `${join(home, FILE)} says format ${format}; this Matter writes format ${HOME_FORMAT}`,
  });

/** This code's own check of a home, as the server and the kit's command open
 * one: only `HOME_FORMAT`, and never a pending migration (only Matter started
 * under its loader restores one). A new home is stamped at `HOME_FORMAT`, then
 * read again in case another Matter stamped it first. */
export function claimHome(home: string): ClaimRefusal | undefined {
  try {
    if (readHeader(home).kind === "new") stampHome(home, HOME_FORMAT);
    const header = readHeader(home);
    if (header.kind !== "format") return formatMismatch(home, 0);
    const record = readMigrating(home);
    if (record) {
      checkMigratingRecord(home, header.format, record);
      if (record.phase === "migrating")
        return new HomeMigrationPending({
          home,
          report: `${home} has a pending migration (${record.from} -> ${record.to} by ${record.by})`,
        });
    }
    if (header.format === HOME_FORMAT) return undefined;
    return formatMismatch(home, header.format);
  } catch (error) {
    if (isHomeRefused(error) || error instanceof MigrationUnreadable) return error;
    throw error;
  }
}

/** Makes an empty home at today's format, or checks an existing one. */
export function startHome(home: string): void {
  const problem = claimHome(home);
  if (problem) throw problem;
}

/** Opens today's format, makes an empty home, or refuses it unchanged. */
export const openHome = Effect.fn("openHome")(function* (home: string) {
  const problem = claimHome(home);
  if (problem) return yield* problem;
});
