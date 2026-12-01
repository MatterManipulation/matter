import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import { expect } from "vitest";
import type { SessionError } from "../src/agent/engine-session/failures.ts";
import { makeSessionJournal } from "../src/agent/engine-session/journal.ts";
import type { Entry } from "../src/home/transcript.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { Problem } from "../src/sdk/errors.ts";

const note = (id: string, text = id): Entry => ({ kind: "note", id, at: 1, text, tone: "info" });
const message = (state: "queued" | "sending"): Entry => ({
  kind: "user",
  id: state,
  at: 1,
  text: state,
  delivery: state === "sending" ? { state, turn: "turn" } : { state, position: [1] },
});

/** What the journal's file rejects with when the disk is full (`Transcript.put`). */
const diskFull = matterFailureOf({
  code: "TRANSCRIPT_WRITE_FAILED",
  message: "The conversation couldn't be saved",
  guidance: "Choose Try again.",
  detail: { report: "disk full" },
});

const fixture = Effect.gen(function* () {
  const stored = yield* Ref.make<readonly Entry[]>([]);
  const shown = yield* Ref.make<readonly Entry[]>([]);
  const problem = yield* Ref.make<Problem | undefined>(undefined);
  const failure = yield* Ref.make<SessionError | undefined>(undefined);
  const journal = yield* makeSessionJournal({
    put: (entry) =>
      Effect.gen(function* () {
        const error = yield* Ref.get(failure);
        if (error) return yield* Effect.fail(error);
        yield* Ref.update(stored, (entries) => [...entries, entry]);
      }),
    written: (entry) => Ref.update(shown, (entries) => [...entries, entry]),
    problem: (value) => Ref.set(problem, value),
    queued: Effect.void,
  });
  return { journal, stored, shown, problem, failure };
});

it.effect("shows a durable entry only after the write completes", () =>
  Effect.gen(function* () {
    const writing = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const shown = yield* Ref.make<readonly Entry[]>([]);
    const journal = yield* makeSessionJournal({
      put: () => Effect.andThen(Deferred.succeed(writing, undefined), Deferred.await(release)),
      written: (entry) => Ref.update(shown, (entries) => [...entries, entry]),
      problem: () => Effect.void,
      queued: Effect.void,
    });
    const entry = note("one");
    const write = yield* Effect.forkScoped(journal.record(entry));
    yield* Deferred.await(writing);
    expect(yield* Ref.get(shown)).toEqual([]);
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.join(write)).toBe(true);
    expect(yield* Ref.get(shown)).toEqual([entry]);
  }),
);

it.effect("a whole reply replaces its pending progress before the checkpoint", () =>
  Effect.gen(function* () {
    const { journal, stored, shown } = yield* fixture;
    yield* journal.stage(note("one", "progress"));
    const whole = note("one", "whole reply");
    expect(yield* journal.record(whole)).toBe(true);
    yield* journal.flush;
    expect(yield* Ref.get(stored)).toEqual([whole]);
    expect(yield* Ref.get(shown)).toEqual([whole]);
    expect((yield* journal.pending).size).toBe(0);
  }),
);

it.effect("stops writes after failure and retries the latest entries in their original order", () =>
  Effect.gen(function* () {
    const { journal, stored, shown, failure, problem } = yield* fixture;
    yield* Ref.set(failure, diskFull);
    expect(yield* journal.record(note("first", "old"))).toBe(false);
    expect(yield* journal.record(note("second"))).toBe(false);
    expect(yield* journal.record(note("first", "latest"))).toBe(false);
    expect((yield* Ref.get(problem))?.code).toBe("TRANSCRIPT_WRITE_FAILED");
    expect(yield* Ref.get(shown)).toEqual([]);
    yield* Ref.set(failure, undefined);
    yield* journal.flush;
    expect(yield* Ref.get(stored)).toEqual([]);
    expect(yield* journal.rewrite).toBe(true);
    const expected = [note("first", "latest"), note("second")];
    expect(yield* Ref.get(stored)).toEqual(expected);
    expect(yield* Ref.get(shown)).toEqual(expected);
    expect(yield* Ref.get(problem)).toBeUndefined();
  }),
);

it.effect("a failed sending record leaves the queued message as the only recoverable version", () =>
  Effect.gen(function* () {
    const { journal, failure, stored } = yield* fixture;
    yield* Ref.set(failure, diskFull);
    expect(yield* journal.record(message("queued"))).toBe(false);
    expect(yield* journal.record(message("sending"))).toBe(false);
    expect([...(yield* journal.pending).keys()]).toEqual(["queued"]);
    yield* Ref.set(failure, undefined);
    yield* journal.rewrite;
    expect(yield* Ref.get(stored)).toEqual([message("queued")]);
  }),
);

it.effect("invalid records are refused without blocking later writes", () =>
  Effect.gen(function* () {
    const { journal, failure, stored, problem } = yield* fixture;
    yield* Ref.set(
      failure,
      matterFailureOf({ code: "TRANSCRIPT_RECORD_INVALID", message: "Invalid record" }),
    );
    expect(yield* journal.record(note("invalid"))).toBe(false);
    expect((yield* journal.pending).size).toBe(0);
    expect((yield* Ref.get(problem))?.code).toBe("TRANSCRIPT_RECORD_INVALID");
    yield* Ref.set(failure, undefined);
    expect(yield* journal.record(note("valid"))).toBe(true);
    expect(yield* Ref.get(stored)).toEqual([note("valid")]);
  }),
);

it.effect(
  "retry discards an invalid pending record and leaves later entries for the next retry",
  () =>
    Effect.gen(function* () {
      const { journal, failure, stored } = yield* fixture;
      yield* journal.stage(note("invalid"));
      yield* journal.stage(note("valid"));
      yield* Ref.set(
        failure,
        matterFailureOf({ code: "TRANSCRIPT_RECORD_INVALID", message: "Invalid record" }),
      );
      expect(yield* journal.rewrite).toBe(false);
      expect([...(yield* journal.pending).keys()]).toEqual(["valid"]);
      yield* Ref.set(failure, undefined);
      expect(yield* journal.rewrite).toBe(true);
      expect(yield* Ref.get(stored)).toEqual([note("valid")]);
    }),
);
