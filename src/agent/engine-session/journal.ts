import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import type { Entry } from "../../home/transcript.ts";
import { isCodedFailure } from "../../sdk/coded-error.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { withoutKey } from "../../without-key.ts";
import { isQueued, isSending } from "../view.ts";
import type { SessionError } from "./failures.ts";

interface JournalDeps {
  readonly put: (entry: Entry) => Effect.Effect<void, SessionError>;
  readonly written: (entry: Entry) => Effect.Effect<void>;
  readonly problem: (problem: Problem | undefined) => Effect.Effect<void>;
  readonly queued: Effect.Effect<void>;
}

interface JournalState {
  /** The latest of each record not in the file yet, by its ID, in the order
   * they are due: streaming text until the next checkpoint, and, once a write
   * failed (`stalled`), everything recorded since, which Try again writes in
   * that order, so the file never skips one. */
  readonly pending: ReadonlyMap<string, Entry>;
  /** A write failed: nothing reaches the file until Try again writes what waits. */
  readonly stalled: boolean;
}

/** Serializes the journal's writes and keeps the last version of each unwritten
 * entry. Callbacks run in that order too: a durable entry is shown only once
 * it has reached the file. Checkpoint scheduling belongs to the session. */
export const makeSessionJournal = Effect.fn("SessionJournal.make")(function* (deps: JournalDeps) {
  const state = yield* Ref.make<JournalState>({ pending: new Map(), stalled: false });
  const lane = yield* Semaphore.make(1);
  const pending = Effect.map(Ref.get(state), (current) => current.pending);
  const drop = Effect.fn("SessionJournal.forget")(function* (id: string) {
    yield* Ref.update(state, (current) => ({
      ...current,
      pending: withoutKey(current.pending, id),
    }));
  });
  const keep = Effect.fn("SessionJournal.stage")(function* (entry: Entry) {
    yield* Ref.update(state, (current) => ({
      ...current,
      pending: new Map(current.pending).set(entry.id, entry),
    }));
  });

  /** Writes an entry after any that failed before it; false when it isn't
   * written now. A file failure waits for Try again; an invalid record would
   * be refused again, so it isn't kept. */
  const write = Effect.fn("SessionJournal.write")(function* (entry: Entry) {
    if (!(yield* Ref.get(state)).stalled) {
      const result = yield* Effect.result(deps.put(entry));
      if (result._tag === "Success") {
        yield* drop(entry.id);
        return true;
      }
      yield* deps.problem(problemOf(result.failure));
      if (invalid(result.failure)) {
        yield* drop(entry.id);
        return false;
      }
      yield* Ref.update(state, (current) => ({ ...current, stalled: true }));
    }
    // A message whose start couldn't be written isn't kept: it waits in the
    // queue still. Anything else waits in its place for Try again.
    if (isSending(entry)) yield* drop(entry.id);
    else yield* keep(entry);
    if (isQueued(entry)) yield* deps.queued;
    return false;
  });

  const record = Effect.fn("SessionJournal.record")((entry: Entry) =>
    lane.withPermit(
      Effect.gen(function* () {
        const written = yield* write(entry);
        if (written) yield* deps.written(entry);
        return written;
      }),
    ),
  );

  /** Writes what waits, one entry at a time, so one written whole meanwhile
   * is never followed by its earlier text; nothing while a write failed. */
  const flush = lane.withPermit(
    Effect.gen(function* () {
      for (const entry of (yield* pending).values()) {
        if ((yield* Ref.get(state)).stalled) break;
        yield* write(entry);
      }
    }),
  );

  /** Writes what waits, in order; true once all of it is written. */
  const rewrite = lane.withPermit(
    Effect.gen(function* () {
      for (const [id, entry] of yield* pending) {
        const result = yield* Effect.result(deps.put(entry));
        if (result._tag === "Failure") {
          yield* deps.problem(problemOf(result.failure));
          // Refused by Matter, it would be again: the next Try again goes on without it.
          if (invalid(result.failure)) yield* drop(id);
          return false;
        }
        yield* drop(id);
        yield* deps.written(entry);
      }
      yield* Ref.update(state, (current) => ({ ...current, stalled: false }));
      yield* deps.problem(undefined);
      return true;
    }),
  );

  return {
    pending,
    stage: (entry: Entry) => lane.withPermit(keep(entry)),
    forget: (id: string) => lane.withPermit(drop(id)),
    record,
    flush,
    rewrite,
  };
});

export type SessionJournal = Effect.Success<ReturnType<typeof makeSessionJournal>>;

/** A record the conversation couldn't read back: it is dropped, never retried. */
const invalid = (error: SessionError) =>
  isCodedFailure(error) && error.code === "TRANSCRIPT_RECORD_INVALID";
