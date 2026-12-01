import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import * as Schema from "effect/Schema";
import { STRICT } from "../home/file.ts";
import { isVersion } from "../sdk/date-version.ts";
import { replaceSync } from "../sdk/files.ts";

// `<home>/app/` holds the versions of Matter's code that were downloaded:
//   <version>/code/          the app's code folder, as the release packed it
//   <version>/latest.json    the signed manifest it came with, written last,
//                            before the folder was moved into place whole
//   <version>/start.json     how its starts went, which the loader writes
//   <version>.partial        a download under way, resumed at the next start
//   <version>.unpacking/     an unpack under way, which a crash leaves
//   installer-<version>/     the installer of a version that needs another
//                            Electron, checked, and the signed latest.json it
//                            came with, written last: one without it, or
//                            whose file doesn't check, is never offered
//   installer-<version>.partial  its download under way
// A folder named by a version is complete: nothing else is ever called that.

export const appFolder = (home: string) => join(home, "app");
export const versionFolder = (home: string, version: string) => join(appFolder(home), version);
export const codeOf = (home: string, version: string) => join(versionFolder(home, version), "code");
/** The file the loader runs in a code folder, the app's own or a download's. */
export const entryOf = (root: string) => join(root, "dist", "desktop", "main.cjs");
/** Whether a downloaded version's code is all there, its entry file among
 * it: the one check the loader's pick (`placedIn`), what the updates call
 * ready and the restart gate share, so none offers what the loader skips. */
export const codeComplete = (home: string, version: string) =>
  existsSync(entryOf(codeOf(home, version)));
export const manifestFile = (home: string, version: string) =>
  join(versionFolder(home, version), "latest.json");
export const partialFile = (home: string, version: string) =>
  join(appFolder(home), `${version}.partial`);
export const unpackingFolder = (home: string, version: string) =>
  join(appFolder(home), `${version}.unpacking`);
const INSTALLER = "installer-";
export const installerFolder = (home: string, version: string) =>
  join(appFolder(home), `${INSTALLER}${version}`);
export const installerPartial = (home: string, version: string) =>
  join(appFolder(home), `${INSTALLER}${version}.partial`);
const startFile = (home: string, version: string) =>
  join(versionFolder(home, version), "start.json");

/** How a downloaded version's starts went: started this many times without
 * reaching its good start, started well once (and so is never marked bad),
 * or marked bad after too many tries, never to be picked again. None yet:
 * it was never started. */
const startSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("trying"),
    tries: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  }),
  Schema.Struct({ state: Schema.Literal("good") }),
  Schema.Struct({ state: Schema.Literal("bad") }),
]);
export type StartRecord = typeof startSchema.Type;

/** The versions named in `<home>/app/` by a folder `prefix` and a version,
 * in no order; none when it isn't there. */
function namedFolders(home: string, prefix: string): string[] {
  try {
    return readdirSync(appFolder(home), { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          entry.name.startsWith(prefix) &&
          isVersion(entry.name.slice(prefix.length)),
      )
      .map((entry) => entry.name.slice(prefix.length));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The versions of the code in `<home>/app/`. */
export const placedVersions = (home: string) => namedFolders(home, "");
/** The versions of the installers in `<home>/app/`. */
export const placedInstallers = (home: string) => namedFolders(home, INSTALLER);

/** A version's start record; undefined when it was never started, and
 * "unreadable" when it can't be read, which is never run. */
export function readStart(home: string, version: string): StartRecord | "unreadable" | undefined {
  let text: string;
  try {
    text = readFileSync(startFile(home, version), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "unreadable";
  }
  try {
    return Schema.decodeUnknownSync(startSchema)(JSON.parse(text), STRICT);
  } catch {
    return "unreadable";
  }
}

/** What a file system that can't flush a folder answers the flush with:
 * tmpfs and some FUSE and overlay mounts. */
const CANT_FLUSH_FOLDER = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP"]);

/** Flushes `folder`'s entries, so a rename in it outlasts a power cut. A file
 * system that can't flush a folder is gone on from: the file's own flush
 * stands, and its name's durability is that system's. Any other refusal
 * stays one. */
export function flushFolder(folder: string, fsync: (handle: number) => void = fsyncSync): void {
  const handle = openSync(folder, "r");
  try {
    fsync(handle);
  } catch (error) {
    if (!CANT_FLUSH_FOLDER.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
  } finally {
    closeSync(handle);
  }
}

/** Written whole and at once, and on the disk before it returns: the loader
 * writes it before Matter's code runs, and a record the app removes once a
 * start is marked good must find the mark there after a power cut. Failed,
 * its temporary file goes with it. */
export function writeStart(home: string, version: string, record: StartRecord): void {
  const file = startFile(home, version);
  const temporary = `${file}.${process.pid}.${randomUUID()}`;
  try {
    const handle = openSync(temporary, "wx", 0o600);
    try {
      writeSync(
        handle,
        `${JSON.stringify(Schema.decodeUnknownSync(startSchema)(record, STRICT))}\n`,
      );
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    replaceSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  // The rename itself, on systems that let a folder be opened to flush it.
  if (process.platform !== "win32") flushFolder(dirname(file));
}

/** As if the version was never started. */
export function forgetStart(home: string, version: string): void {
  rmSync(startFile(home, version), { force: true });
}

/** The signed manifest a version came with, as it was downloaded; undefined when it can't be read. */
export function readManifestText(home: string, version: string): string | undefined {
  try {
    return readFileSync(manifestFile(home, version), "utf8");
  } catch {
    return undefined;
  }
}
