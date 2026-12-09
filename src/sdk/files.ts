import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  chmod,
  type FileHandle,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { matterFailure } from "./coded-error.ts";

/** A file written over something else than the writer read.
 * Named by kit declarations. @public */
export class FileChanged extends matterFailure<FileChanged>()("FILE_CHANGED", {
  fields: { file: Schema.String },
  message: "The file changed since it was read.",
  guidance: "Read it again and write on top of what it holds now.",
  agentGuidance: ({ file }) =>
    `Read it again and write on top of what it holds now.\n${file} changed since it was read`,
}) {}

/** A native file operation's refusal; callers keep its original cause when
 * mapping it to their own failure. Named by kit declarations. @public */
export class FileError extends Data.TaggedError("FileError")<{ cause: unknown }> {}

/** The native refusal or the checked write's existing coded failure. */
export const fileCause = (failure: FileError | FileChanged): unknown =>
  failure instanceof FileError ? failure.cause : failure;

/** A file not there yet; every other refusal remains a failure. */
export const missingFile = (cause: unknown): boolean =>
  cause !== null && typeof cause === "object" && "code" in cause && cause.code === "ENOENT";

const failed = (cause: unknown) => new FileError({ cause });

/** On Windows a rename fails while another process holds the target open, as
 * antivirus and the search indexer do for a moment; elsewhere these codes are
 * real refusals. */
const RETRY_MS = [10, 20, 50, 100, 200, 400, 600, 800];

/** Whether Windows refused a file as another process holds it open. */
export const inUse = (error: unknown) =>
  process.platform === "win32" &&
  ["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "");

/** The machine's own clock, whatever clock the caller runs on: another
 * program lets go of a file in real time, as `replaceSync` waits for it,
 * which no test clock moves. */
const MACHINE_CLOCK = Clock.Clock.defaultValue();

/** Retries `work` on the machine's clock while Windows refuses a file as in use. */
export const retryInUse = <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  work.pipe(
    Effect.retry({
      while: (error) => inUse(error instanceof FileError ? error.cause : error),
      schedule: RETRY_MS.map(Schedule.duration).reduce((before, after) =>
        Schedule.concat(before, after),
      ),
    }),
    Effect.provideService(Clock.Clock, MACHINE_CLOCK),
  );

/** Renames `from` over `to`, a file or a folder, waiting out a moment's hold
 * on Windows on the machine's clock; `ready`, when given, runs before each
 * try, on the caller's clock, and stops it by failing. */
export const replace = <E = never, R = never>(
  from: string,
  to: string,
  ready: Effect.Effect<void, E, R> = Effect.void,
): Effect.Effect<void, FileError | E, R> =>
  Effect.clockWith((callers) =>
    retryInUse(
      ready.pipe(
        Effect.provideService(Clock.Clock, callers),
        Effect.andThen(Effect.tryPromise({ try: () => rename(from, to), catch: failed })),
      ),
    ),
  ).pipe(
    // A caller may remove the staging folder as soon as this returns.
    Effect.uninterruptible,
  );

/** `replace`, at once: for what must be on disk before anything else runs. */
export function replaceSync(from: string, to: string): void {
  for (const wait of [...RETRY_MS, undefined])
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (wait === undefined || !inUse(error)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
}

/** What `file` holds, or null when there is none. */
const contentOf = (file: string): Effect.Effect<string | null, FileError> =>
  Effect.tryPromise({ try: () => readFile(file, "utf8"), catch: failed }).pipe(
    Effect.catchIf(
      (failure) => missingFile(failure.cause),
      () => Effect.succeed(null),
    ),
  );

/** Writes `text` as the whole of `file`: a new file, its own name each time so
 * two writes never share one, renamed over the old; never a truncated file.
 * Its folder is made if missing, private to the person. The file takes
 * `mode`; without one, a file it replaces keeps its own, and a new one is the
 * person's alone.
 *
 * With `over`, only while `file` still holds `over`, or for null while there
 * is none (undefined matches nothing); FILE_CHANGED otherwise, for the caller
 * to read it again. It is
 * checked before the new file is written and before each rename, so another
 * program's change is kept unless it lands in the instant before the rename:
 * the person's files have no lock to share. Give each quark-owned file one writer,
 * through its stored state or its own serial lane.
 *
 * With `sync`, Matter asks the system to flush the new file's bytes to the
 * drive before the rename (`FileHandle.sync`: on macOS through the drive's
 * own cache; where a file system refuses that, the weaker sync it offers).
 * The folder isn't synced, so a power cut can still undo the rename: the
 * earlier whole file is back, or a first write is absent, never a partial
 * file. A caller that needs the
 * rename kept syncs the folder after it (`syncFolder`). Without `sync`, a
 * file system that keeps the rename but not the bytes may leave the file
 * empty. A sync costs a few milliseconds a write. */
export const writeWhole = (
  file: string,
  text: string | Iterable<string> | Uint8Array,
  options: { over?: string | null; mode?: number; sync?: true } = {},
): Effect.Effect<void, FileError | FileChanged> =>
  Effect.gen(function* () {
    const unchanged = Effect.gen(function* () {
      // Given at all, even as undefined, it is checked: a read that came back
      // empty-handed never turns the check off.
      if ("over" in options && (yield* contentOf(file)) !== options.over)
        return yield* Effect.fail(new FileChanged({ file }));
    });
    yield* unchanged;
    yield* Effect.tryPromise({
      try: () => mkdir(dirname(file), { recursive: true, mode: 0o700 }),
      catch: failed,
    });
    // Beside the file, so the rename stays on one disk, and named as hidden on
    // macOS and Linux: a process that dies mid-write leaves it out of sight.
    const target = resolve(file);
    const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}`);
    // Set after writing, so the umask doesn't narrow it; a file replaced keeps
    // an executable's bit.
    const mode =
      options.mode ??
      (yield* Effect.tryPromise({
        try: () => stat(target),
        catch: failed,
      }).pipe(
        Effect.map((found) => found.mode & 0o777),
        Effect.catchIf(
          (failure) => missingFile(failure.cause),
          () => Effect.succeed(0o600),
        ),
      ));
    yield* Effect.gen(function* () {
      yield* Effect.tryPromise({
        try: () =>
          options.sync
            ? writeSynced(temporary, text, mode)
            : writeFile(temporary, text, { mode: 0o600 }),
        catch: failed,
      });
      if (!options.sync)
        yield* Effect.tryPromise({ try: () => chmod(temporary, mode), catch: failed });
      yield* replace(temporary, file, unchanged);
    }).pipe(
      Effect.catch((failure) =>
        Effect.tryPromise({
          try: () => rm(temporary, { force: true }),
          catch: failed,
        }).pipe(Effect.andThen(Effect.fail(failure))),
      ),
    );
  }).pipe(Effect.uninterruptible);

/** Writes a new file whose bytes and mode are on the disk once it resolves. */
const writeSynced = async (
  file: string,
  text: string | Iterable<string> | Uint8Array,
  mode: number,
) => {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(text);
    if (process.platform !== "win32") await handle.chmod(mode);
    await handle.sync();
  } finally {
    await handle.close();
  }
};

/** What a file system that can't flush a folder answers the flush with:
 * tmpfs and some FUSE and overlay mounts. */
const CANT_FLUSH_FOLDER = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP"]);

/** Puts `folder`'s entries on the disk: a file made or renamed there is
 * still there after a power cut. Windows gives no folder to sync: there the
 * rename lasts as its file system keeps renames. A file system that can't
 * flush a folder (`EINVAL`, `ENOTSUP`, `EOPNOTSUPP`) is gone on from: the
 * file's own flush stands. Any other refusal stays one. */
export const syncFolder = (
  folder: string,
  flush: (handle: FileHandle) => Promise<void> = (handle) => handle.sync(),
): Effect.Effect<void, FileError> =>
  process.platform === "win32"
    ? Effect.void
    : Effect.tryPromise({
        try: async () => {
          const handle = await open(folder, "r");
          try {
            await flush(handle);
          } catch (error) {
            if (!CANT_FLUSH_FOLDER.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
          } finally {
            await handle.close();
          }
        },
        catch: failed,
      });

/** `syncFolder`, synchronously: for startup stamping and the synchronous
 * process ledger. Windows gives no folder to sync. */
export function syncFolderSync(folder: string, fsync: (handle: number) => void = fsyncSync): void {
  if (process.platform === "win32") return;
  const handle = openSync(folder, "r");
  try {
    fsync(handle);
  } catch (error) {
    if (!CANT_FLUSH_FOLDER.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
  } finally {
    closeSync(handle);
  }
}

/** `writeWhole`, synchronously: writes a new private temporary file beside
 * `file`, sets its mode and flushes its bytes (with `sync`), renames it over
 * `file` with Windows's hold retries (`replaceSync`), and flushes the folder
 * (with `syncFolder`, defaulting to `sync`). Removes the temporary copy on
 * any failure. */
export function writeWholeSync(
  file: string,
  text: string | Uint8Array,
  options: { mode?: number; sync?: boolean; syncFolder?: boolean } = {},
): void {
  const target = resolve(file);
  const folder = dirname(target);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const temporary = join(folder, `.${basename(target)}.${process.pid}.${randomUUID()}`);
  const mode = options.mode ?? 0o600;
  try {
    const handle = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(handle, text);
      if (process.platform !== "win32") fchmodSync(handle, mode);
      if (options.sync) fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    replaceSync(temporary, file);
    if (options.syncFolder ?? options.sync) syncFolderSync(folder);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Keep the original write, flush or rename failure.
    }
    throw error;
  }
}

/** Removes what a `writeWhole` of `file` left in a process that died writing
 * it: a whole copy, out of sight. This process's own may be writing. */
export const removeLeftCopies = (file: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const target = resolve(file);
    const folder = dirname(target);
    const prefix = `.${basename(target)}.`;
    const names = yield* Effect.tryPromise({ try: () => readdir(folder), catch: failed }).pipe(
      Effect.catch(() => Effect.succeed<string[]>([])),
    );
    for (const name of names)
      if (name.startsWith(prefix) && !name.startsWith(`${prefix}${process.pid}.`))
        yield* Effect.tryPromise({
          try: () => rm(join(folder, name), { force: true }),
          catch: failed,
        }).pipe(Effect.catch(() => Effect.void));
  }).pipe(Effect.uninterruptible);

/** Removes `path`, a file or a folder and all in it, if it is there, waiting
 * out on Windows a moment's hold on a file just written, as antivirus takes. */
export const removeTree = (path: string): Effect.Effect<void, FileError> =>
  Effect.tryPromise({
    try: () =>
      rm(path, {
        recursive: true,
        force: true,
        ...(process.platform === "win32" ? { maxRetries: 10, retryDelay: 100 } : {}),
      }),
    catch: failed,
  }).pipe(Effect.uninterruptible);

/** A path relative to a folder, written with `/` on every system: what a
 * hash of a folder's files names them by, so the same files hash the same. */
export const portable = (relative: string) => relative.split(sep).join("/");

/** The order a hash of a folder's files takes them in: one language's, so it
 * is the same whatever the machine's, and between names it holds equal (é and
 * e with an accent mark) their code units'. Another order changes every
 * package's hash, and installed packages are checked against theirs. */
export const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, "en") || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
