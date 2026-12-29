import { createReadStream } from "node:fs";
import { appendFile, open, readFile, truncate } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { isQueued, keepEntry } from "../contract/queued-entries.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemOf, problemText } from "../sdk/errors.ts";
import { fileCause, missingFile, removeLeftCopies, syncFolder, writeWhole } from "../sdk/files.ts";
import { comparePlaces } from "../sdk/queue-places.ts";
import { fileFailure, type HomeFileUnreadable, STRICT } from "./file.ts";
import { type Entry, entrySchema, type QueuedEntry } from "./transcript-schema.ts";

export {
  type CardRowEntry,
  type Delivery,
  ENTRY_ID_LIMIT,
  type Entry,
  type MatterReport,
  type MessageDraft,
  type MessageEntry,
  type PageDraft,
  type PlanEntry,
  type QueuedEntry,
  type QueuePlace,
  type Sender,
  type SendingEntry,
  SUBAGENT_LINE_LIMIT,
  type ToolEntry,
  type TurnEntry,
} from "./transcript-schema.ts";

/** The line the file keeps for `entry`, or why it couldn't be read back:
 * a value JSON doesn't keep, or a field its kind doesn't have. */
function lineOf(entry: Entry): { line: string } | { problem: string } {
  const line = JSON.stringify(entry);
  try {
    Schema.decodeUnknownSync(entrySchema)(JSON.parse(line), STRICT);
    return { line };
  } catch (error) {
    return { problem: problemText(error) };
  }
}

/** Why the conversation couldn't read `entry` back, if it couldn't. */
export function invalidEntry(entry: Entry): string | undefined {
  const written = lineOf(entry);
  return "problem" in written ? written.problem : undefined;
}

/** Where a transcript lives: Matter's file in use, a fault-injecting one in tests. */
export interface TranscriptFile {
  /** The whole file in pieces, as it may be longer than one string can hold;
   * nothing when there is none yet. */
  readonly read: Stream.Stream<string | Uint8Array, HomeFileUnreadable>;
  /** Appends `text`; with `sync`, flushes the file and its folder to disk
   * (used at turn ends so the journal is durable ahead of the session file). */
  append(
    text: string,
    options?: { readonly sync?: true },
  ): Effect.Effect<void, TranscriptFileFailure>;
  /** Cuts the file back to `bytes`, without needing room for another copy. */
  truncate(bytes: number): Effect.Effect<void, TranscriptFileFailure>;
  /** Writes `pieces` as the whole file, flushed with its folder: a new file renamed over the old. */
  replace(pieces: Iterable<string>): Effect.Effect<void, TranscriptFileFailure>;
}

/** A native transcript operation's refusal, kept until its owner adds the
 * operation's existing coded failure. */
export class TranscriptFileFailure extends Data.TaggedError("TranscriptFileFailure")<{
  cause: unknown;
}> {}

/** The one note saying a conversation has lines it can't read. */
const DAMAGED_NOTE = "damaged-lines";
const isJson = (line: string) => {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
};
/** The record a whole line holds, or nothing when it's damaged or isn't one this Matter reads. */
function readEntry(line: string): Entry | undefined {
  if (!isJson(line)) return undefined;
  return Schema.decodeUnknownOption(entrySchema)(JSON.parse(line), STRICT).pipe(
    Option.getOrUndefined,
  );
}

/**
 * Matter's conversation, independent of any engine's sessions.
 * `put` writes before it shows: an entry the file refused isn't kept, so the
 * conversation never runs ahead of its record. Writes run one at a time, in
 * the order asked, so an older record never lands after a newer one.
 */
/** Named by the journal's inferred failure types in other modules. @public */
export class TranscriptRepairFailed extends matterFailure<TranscriptRepairFailed>()(
  "TRANSCRIPT_REPAIR_FAILED",
  {
    fields: { report: Schema.String },
    message: "The conversation couldn't be repaired after Matter last stopped",
    guidance: "Choose Start again.",
  },
) {}
/** Named by the journal's inferred failure types in other modules. @public */
export class TranscriptRecordInvalid extends matterFailure<TranscriptRecordInvalid>()(
  "TRANSCRIPT_RECORD_INVALID",
  {
    fields: { report: Schema.String },
    message: "Part of the conversation wasn't saved, as Matter couldn't read it back.",
    guidance: "Choose Try again to go on without it.",
  },
) {}
/** Named by the journal's inferred failure types in other modules. @public */
export class TranscriptWriteFailed extends matterFailure<TranscriptWriteFailed>()(
  "TRANSCRIPT_WRITE_FAILED",
  {
    fields: { report: Schema.String },
    message: "The conversation couldn't be saved",
    guidance: "Choose Try again.",
  },
) {}
/** Named by the journal's inferred failure types in other modules. @public */
export class TranscriptTruncateFailed extends matterFailure<TranscriptTruncateFailed>()(
  "TRANSCRIPT_TRUNCATE_FAILED",
  {
    fields: { report: Schema.String },
    message: "The conversation couldn't be saved",
    guidance: "Choose Try again.",
  },
) {}

export interface Transcript {
  list(): Entry[];
  get(id: string): Entry | undefined;
  /** Hears each record once it is written, whichever session wrote it. */
  subscribe(listener: (entry: Entry) => void): () => void;
  /** The messages waiting to start a turn, in the order they go. */
  queued(): QueuedEntry[];
  /** Writes the entry after every write asked before it, then keeps it.
   * File failures are retryable; an invalid record is refused before writing. */
  put(
    entry: Entry,
  ): Effect.Effect<
    void,
    TranscriptRecordInvalid | TranscriptWriteFailed | TranscriptTruncateFailed
  >;
}

export const Transcript = {
  /** Reads the file and repairs what a crash left: a line a write cut short
   * is dropped, a message still sending becomes unknown, a turn that never
   * ended is closed as interrupted, and so is every tool call still open. The
   * file is written again with each entry once, as it last was, since
   * streaming writes an entry many times; when the disk refuses that, only
   * the repairs are written, and when it refuses those, opening fails. A
   * damaged line, or a record this Matter can't read, is left out of what's
   * read, with a note saying so, and stays in the file: one bad line never
   * locks the person out of the rest, and nothing is lost, to a later Matter
   * that reads it or to someone mending it. Such a file isn't written again. */
  open: Effect.fn("Transcript.open")(function* (file: TranscriptFile) {
    const state = yield* Ref.make({
      entries: new Map<string, Entry>(),
      // The last confirmed file boundary. A refused append is cut back to
      // these bytes before any other write, without making a second copy.
      bytes: 0,
      needsCut: false,
    });
    const listeners = new Set<(entry: Entry) => void>();
    const writes = yield* Semaphore.make(1);
    const cut = Effect.gen(function* () {
      const now = yield* Ref.get(state);
      if (!now.needsCut) return;
      yield* file.truncate(now.bytes).pipe(
        Effect.mapError(
          ({ cause }) =>
            new TranscriptTruncateFailed({
              report: `It couldn't be cut back to its last saved record: ${problemText(cause)}`,
            }),
        ),
      );
      yield* Ref.update(state, (now) => ({ ...now, needsCut: false }));
    });
    const append = Effect.fn(function* (text: string, options?: { readonly sync?: true }) {
      yield* cut;
      yield* file.append(text, options).pipe(
        Effect.catch(({ cause }) =>
          Effect.gen(function* () {
            yield* Ref.update(state, (now) => ({ ...now, needsCut: true }));
            yield* cut;
            return yield* new TranscriptWriteFailed({ report: problemText(cause) });
          }),
        ),
      );
      yield* Ref.update(state, (now) => ({ ...now, bytes: now.bytes + Buffer.byteLength(text) }));
    });
    const transcript: Transcript = {
      list: () => [...Ref.getUnsafe(state).entries.values()],
      get: (id) => Ref.getUnsafe(state).entries.get(id),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      queued: () =>
        transcript
          .list()
          .filter(isQueued)
          .sort((a, b) => comparePlaces(a.delivery.position, b.delivery.position)),
      put: Effect.fn("Transcript.put")(function* (entry: Entry) {
        const written = lineOf(entry);
        if ("problem" in written)
          return yield* new TranscriptRecordInvalid({ report: written.problem });
        yield* writes
          .withPermits(1)(
            Effect.gen(function* () {
              yield* append(
                `${written.line}\n`,
                entry.kind === "turn" ? { sync: true } : undefined,
              );
              yield* Ref.update(state, (now) => {
                keepEntry(now.entries, entry);
                return now;
              });
              for (const listener of listeners) listener(entry);
            }),
          )
          .pipe(Effect.uninterruptible);
      }),
    };
    let records = 0;
    let damaged = false;
    let bytes = 0;
    const whole = (line: Buffer) => {
      bytes += line.length + 1;
      const entry = readEntry(line.toString());
      if (!entry) {
        damaged = true;
        return;
      }
      keepEntry(Ref.getUnsafe(state).entries, entry);
      records += 1;
    };
    // By bytes, so a damaged line's count is the file's and a cut lands where it should.
    let tail = Buffer.alloc(0);
    yield* file.read.pipe(
      Stream.runForEach((piece) =>
        Effect.sync(() => {
          let rest = Buffer.concat([tail, Buffer.from(piece as Uint8Array)]);
          for (let end = rest.indexOf(10); end !== -1; end = rest.indexOf(10)) {
            whole(rest.subarray(0, end));
            rest = rest.subarray(end + 1);
          }
          tail = rest;
        }),
      ),
    );
    // A last line with no end is one a crash cut short, unless it reads whole.
    const needsDelimiter = tail.length > 0 && isJson(tail.toString());
    if (needsDelimiter) {
      whole(tail);
      bytes -= 1;
    }
    yield* Ref.update(state, (now) => ({ ...now, bytes }));
    if (tail.length > 0 && !needsDelimiter) {
      yield* Ref.update(state, (now) => ({ ...now, needsCut: true }));
      yield* cut;
    }
    const entries = Ref.getUnsafe(state).entries;
    const ended = new Set<string>();
    const started = new Map<string, Extract<Entry, { kind: "start" }>["engine"]>();
    for (const entry of entries.values()) {
      if (entry.kind === "turn") ended.add(entry.id);
      if (entry.kind === "start") started.set(entry.turn, entry.engine);
    }
    const open = [...started.entries()].filter(([turn]) => !ended.has(turn));
    const repairs: Entry[] = [];
    const repair = (entry: Entry) => {
      keepEntry(entries, entry);
      repairs.push(entry);
    };
    for (const entry of [...entries.values()]) {
      if ((entry.kind === "user" || entry.kind === "matter") && entry.delivery.state === "sending")
        repair({ ...entry, delivery: { ...entry.delivery, state: "unknown" } });
      // No call runs on after a restart, a turn's or one the engine ran on its own,
      // and no subagent of its engine's: a background one ended with the session
      // that ran it. A helper's row is its own conversation's to say, which its
      // one writer reads again as this one opens (`Helpers.resume`).
      if (entry.kind === "tool") {
        const open = entry.status === "pending" || entry.status === "in_progress";
        const running = entry.subagent?.state === "running" && !entry.subagent.helper;
        // A card drawn while its call ran, a task's too, gets no answer now: it goes.
        const { card, ...call } = entry;
        const ended = card?.phase === "running";
        if (open || running || ended)
          repair({
            ...(ended ? call : entry),
            ...(open ? { status: "interrupted" as const } : {}),
            ...(running && entry.subagent
              ? { subagent: { ...entry.subagent, state: "stopped" as const } }
              : {}),
          });
      }
      // So does one drawn as a row of its own.
      if (entry.kind === "card" && entry.card?.phase === "running") {
        const { card: _, ...row } = entry;
        repair(row);
      }
      if (entry.kind === "compaction" && entry.state === "running")
        repair({ ...entry, state: "failed" });
    }
    for (const [turn, engine] of open)
      repair({
        kind: "turn",
        id: turn,
        at: Date.now(),
        engine,
        outcome: "interrupted",
        cutOff: true,
        cutOffKind: "crash",
      });
    // Once: the line it's about stays, and is read past at every open.
    if (damaged && !entries.has(DAMAGED_NOTE))
      repair({
        kind: "note",
        id: DAMAGED_NOTE,
        at: Date.now(),
        text: "Part of this conversation couldn't be read, so it's missing here.",
        tone: "problem",
      });
    if (repairs.length === 0 && records === entries.size && !needsDelimiter) return transcript;
    // A rewrite needs room for a second copy. One the disk refuses leaves the
    // file whole as it was (`replace` is all or none), to compact at a later open.
    let written = 0;
    const pieces = function* () {
      for (const entry of entries.values()) {
        const line = `${JSON.stringify(entry)}\n`;
        written += Buffer.byteLength(line);
        yield line;
      }
    };
    const rewritten =
      !damaged &&
      (yield* file.replace(pieces()).pipe(
        Effect.as(true),
        Effect.catch(() => Effect.succeed(false)),
      ));
    if (rewritten) {
      yield* Ref.update(state, (now) => ({ ...now, bytes: written }));
      return transcript;
    }
    // What a crash left is written still, a record more each, or nothing starts.
    yield* Effect.gen(function* () {
      if (needsDelimiter) yield* append("\n");
      for (const entry of repairs) yield* transcript.put(entry);
    }).pipe(
      Effect.mapError(
        (error) =>
          new TranscriptRepairFailed({
            // The write's own report says what the disk said.
            report: problemOf(error).report ?? problemText(error),
          }),
      ),
    );
    return transcript;
  }),
};

/** A journal's records as they last were, for a reader beside its one
 * writer (another helper's rows, read to name it): nothing is repaired or
 * written, a line it can't read is passed over, and none there reads as none.
 * With `key`, one no record of which has that key reads as none, undecoded. */
export const readEntries = Effect.fn("Transcript.readEntries")(function* (
  path: string,
  key?: string,
) {
  const text = yield* Effect.tryPromise({
    try: () => readFile(path, "utf8"),
    catch: (cause) => new TranscriptFileFailure({ cause }),
  }).pipe(
    Effect.catchIf(
      ({ cause }) => missingFile(cause),
      () => Effect.succeed(""),
    ),
  );
  // As `JSON.stringify` writes a key: a quote within a text is escaped.
  if (key !== undefined && !text.includes(`"${key}":`)) return [];
  const entries = new Map<string, Entry>();
  for (const line of text.split("\n")) {
    const entry = readEntry(line);
    if (entry) keepEntry(entries, entry);
  }
  return [...entries.values()];
});

/** The on-disk adapter; the transcript owns every write to this path. */
export function transcriptFile(path: string): TranscriptFile {
  return {
    read: Stream.unwrap(
      // Read as it opens: what a rewrite left is another whole conversation.
      removeLeftCopies(path).pipe(
        Effect.map(() =>
          Stream.fromAsyncIterable(createReadStream(path), (error) => fileFailure(path, error)),
        ),
      ),
    ).pipe(
      Stream.catchIf(
        (failure) => missingFile(failure.cause),
        () => Stream.empty,
      ),
    ),
    append: (text, options) =>
      Effect.tryPromise({
        try: async () => {
          if (!options?.sync) {
            await appendFile(path, text, { mode: 0o600 });
            return;
          }
          const handle = await open(path, "a", 0o600);
          try {
            await handle.writeFile(text);
            await handle.sync();
          } finally {
            await handle.close();
          }
        },
        catch: (cause) => new TranscriptFileFailure({ cause }),
      }).pipe(
        Effect.andThen(
          options?.sync
            ? syncFolder(dirname(resolve(path))).pipe(
                Effect.mapError(
                  (failure) => new TranscriptFileFailure({ cause: fileCause(failure) }),
                ),
              )
            : Effect.void,
        ),
      ),
    truncate: (bytes) =>
      Effect.tryPromise({
        try: () => truncate(path, bytes),
        catch: (cause) => new TranscriptFileFailure({ cause }),
      }).pipe(
        Effect.catchIf(
          // A first append can fail before creating the file: nothing to cut at zero.
          ({ cause }) => bytes === 0 && missingFile(cause),
          () => Effect.void,
        ),
      ),
    replace: (pieces) =>
      writeWhole(path, pieces, { sync: true }).pipe(
        Effect.andThen(syncFolder(dirname(resolve(path)))),
        Effect.mapError((failure) => new TranscriptFileFailure({ cause: fileCause(failure) })),
      ),
  };
}
