import { mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { type CodedFailure, isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { problemText } from "../sdk/errors.ts";
import { fileCause, missingFile, removeTree, syncFolder, writeWhole } from "../sdk/files.ts";

/** A format a file of Matter's home holds: its value, and the JSON it is
 * written as. */
export type Stored<T> = Schema.Codec<T, unknown>;

/** A file of Matter's home that doesn't read: the person reads that much, and
 * hands it to Matter's agent; which file, and why, is the report. */
export class HomeFileUnreadable extends matterFailure<HomeFileUnreadable>()(
  "HOME_FILE_UNREADABLE",
  {
    fields: { report: Schema.String, cause: Schema.Defect() },
    message: "A file Matter keeps can't be read",
  },
) {
  // Only a file that read but didn't parse is known to need editing.
  get agentGuidance(): string | undefined {
    return this.cause instanceof SyntaxError || Schema.isSchemaError(this.cause)
      ? "It can only be edited or restored with Matter stopped: tell the person which file."
      : undefined;
  }
}
/** A value that doesn't fit its file's format: the file is left as it was. */
/** Named by the kit's declarations (`tests/kit-declarations.ts`). @public */
export class HomeRecordInvalid extends matterFailure<HomeRecordInvalid>()("HOME_RECORD_INVALID", {
  fields: { report: Schema.String },
  message: "Matter couldn't save that",
}) {}
/** A file of Matter's home that couldn't be written. */
export class HomeFileWriteFailed extends matterFailure<HomeFileWriteFailed>()(
  "HOME_FILE_WRITE_FAILED",
  {
    fields: { report: Schema.String },
    message: "Matter couldn't save that",
  },
) {}
export type Unsaved = HomeRecordInvalid | HomeFileWriteFailed;

export const fileFailure = (path: string, error: unknown) =>
  new HomeFileUnreadable({ report: `${path}: ${problemText(error)}`, cause: error });

/** A file of Matter's home that couldn't be written: which one, and why, is the report. */
export const writeFailure = (path: string, error: unknown) =>
  new HomeFileWriteFailed({ report: `${path}: ${problemText(error)}` });

/** A full disk as a quark's files or its package meet it, `QUARK_DISK_FULL`
 * with what the disk said as its report; nothing for any other failure. */
export class QuarkDiskFull extends matterFailure<QuarkDiskFull>()("QUARK_DISK_FULL", {
  fields: { report: Schema.String },
  message: "The disk is full",
  guidance: "Free some disk space, then try again.",
}) {}
export const diskFull = (error: unknown): QuarkDiskFull | undefined =>
  error instanceof Error && "code" in error && error.code === "ENOSPC"
    ? new QuarkDiskFull({ report: problemText(error) })
    : undefined;

/** A private folder of the home, made with those above it. */
export const makeFolder = (path: string): Effect.Effect<void, HomeFileWriteFailed> =>
  Effect.tryPromise({
    try: () => mkdir(path, { recursive: true, mode: 0o700 }),
    catch: (error) => writeFailure(path, error),
  }).pipe(Effect.asVoid);

/** A new private file of the home holding `bytes`, flushed to disk with its
 * folder: one already at `path` is never replaced, and the write fails. Once
 * it starts it finishes. */
export const makeFile = (
  path: string,
  bytes: Uint8Array,
): Effect.Effect<void, HomeFileWriteFailed> =>
  Effect.tryPromise({
    try: async () => {
      const handle = await open(path, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
        if (process.platform !== "win32") await handle.chmod(0o600);
        await handle.sync();
      } catch (error) {
        await handle.close().catch(() => {});
        await rm(path, { force: true }).catch(() => {});
        throw error;
      }
      await handle.close();
    },
    catch: (error) => writeFailure(path, error),
  })
    .pipe(
      Effect.andThen(
        syncFolder(dirname(resolve(path))).pipe(
          Effect.mapError((failure) => writeFailure(path, fileCause(failure))),
        ),
      ),
    )
    .pipe(Effect.uninterruptible);

/** Removes a folder of the home with all it holds; one already gone is removed. */
export const removeFolder = (path: string): Effect.Effect<void, HomeFileWriteFailed> =>
  removeTree(path).pipe(Effect.mapError((failure) => writeFailure(path, fileCause(failure))));

/** The names in a folder of the home; none when it doesn't exist yet. */
export const namesIn = (folder: string): Effect.Effect<string[], HomeFileUnreadable> =>
  Effect.tryPromise({
    try: () => readdir(folder),
    catch: (error) => fileFailure(folder, error),
  }).pipe(
    Effect.catchIf(
      (failure) => missingFile(failure.cause),
      () => Effect.succeed<string[]>([]),
    ),
  );

/** The existing coded failures a checked home record can raise. */
export type StoredFailure = CodedFailure | HomeFileUnreadable | Unsaved;

/** A record checked before it is written: coded refusals stay typed and
 * anything else it throws is a defect. */
export const checked = <A>(work: () => A): Effect.Effect<A, StoredFailure> =>
  Effect.sync(work).pipe(
    Effect.catchDefect((error) => (isCodedFailure(error) ? Effect.fail(error) : Effect.die(error))),
  );

/** Stored formats name every key they hold: one they don't refuses the file,
 * as it may be a newer Matter's. */
export const STRICT = { onExcessProperty: "error" } as const;

/** Between 1 and `most` characters, each code point one, as the formats were
 * counted before Effect: Effect's `isMaxLength` counts UTF-16 units, which
 * would refuse a stored name of 40 emoji. Arrays keep `isMaxLength`. */
export const characters = (most: number) => Schema.isBetweenCodePoints(1, most);
/** A string of 1 to `most` characters (`characters`). */
export const text = (most: number) => Schema.String.check(characters(most));

/** What the file at `path` holds in `format`, or nothing when there is none:
 * a first use. Every other failure leaves the file untouched. */
export function readStored<T>(
  path: string,
  format: Stored<T>,
): Effect.Effect<T | undefined, HomeFileUnreadable> {
  const unreadable = (error: unknown) => fileFailure(path, error);
  return Effect.tryPromise({ try: () => readFile(path, "utf8"), catch: unreadable }).pipe(
    Effect.flatMap((text) =>
      // Its throw is the file's failure, in the report's own words.
      // @effect-diagnostics-next-line globalJsonInEffect:off
      Effect.try({ try: (): unknown => JSON.parse(text), catch: unreadable }),
    ),
    Effect.flatMap((json) =>
      Effect.mapError(Schema.decodeUnknownEffect(format)(json, STRICT), unreadable),
    ),
    Effect.catchIf(
      (failure) => missingFile(failure.cause),
      () => Effect.succeed(undefined),
    ),
  );
}

/** `value` as its file holds it, encoded when asked: a value changed after
 * the call doesn't change what is written. */
export const encoded = <T>(path: string, format: Stored<T>, value: T) =>
  Effect.try({
    // Either throw is the record's failure, below.
    // @effect-diagnostics-next-line globalJsonInEffect:off schemaSyncInEffect:off
    try: () => `${JSON.stringify(Schema.encodeSync(format)(value, STRICT), null, 2)}\n`,
    catch: () =>
      new HomeRecordInvalid({
        report: `${path} was left as it was: the value doesn't fit its format`,
      }),
  });

/** The file at `path` as `text`, whole and flushed to disk with its folder:
 * once it starts it finishes, whoever stops waiting for it. */
export const writeText = (path: string, text: string) =>
  writeWhole(path, text, { sync: true })
    .pipe(
      Effect.andThen(syncFolder(dirname(resolve(path)))),
      Effect.mapError((failure) => writeFailure(path, fileCause(failure))),
    )
    .pipe(Effect.uninterruptible);

// What follows is for the formats whose owners aren't services yet (the agent
// process's, the CLI's): each of their files has one writer,
// which takes these lanes and never the home's. These span independent CLI
// calls with no shared scope; makeLanes belongs to one owner's scope.
const lanes = new Map<string, { lane: Semaphore.Semaphore; waiting: number }>();
function inLane<A, E>(path: string, work: Effect.Effect<A, E>): Effect.Effect<A, E> {
  return Effect.suspend(() => {
    const key = resolve(path);
    const held = lanes.get(key) ?? { lane: Semaphore.makeUnsafe(1), waiting: 0 };
    lanes.set(key, held);
    held.waiting += 1;
    return held.lane
      .withPermits(1)(work)
      .pipe(
        Effect.ensuring(
          Effect.sync(() => {
            held.waiting -= 1;
            if (held.waiting === 0) lanes.delete(key);
          }),
        ),
      );
  });
}

/** Writes `value` whole as `path`'s `format`, after every write to it asked before. */
export const writeStored = <T>(
  path: string,
  format: Stored<T>,
  value: T,
): Effect.Effect<void, Unsaved> =>
  Effect.flatMap(encoded(path, format, value), (text) => inLane(path, writeText(path, text)));
