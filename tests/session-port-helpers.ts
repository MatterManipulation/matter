import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type { Entry } from "../src/home/transcript.ts";
import { type sessionHarness, textOf } from "./session-harness.ts";

/** A held IO boundary, acknowledged before its caller can release it. */
export const gate = Effect.gen(function* () {
  const entered = yield* Queue.unbounded<void>();
  const done = Promise.withResolvers<void>();
  const release = Effect.sync(() => done.resolve());
  yield* Effect.addFinalizer(() => release);
  return {
    entered: Queue.take(entered),
    release,
    hold: async () => {
      Queue.offerUnsafe(entered, undefined);
      await done.promise;
    },
  };
});
export const writtenOf = (...entries: Entry[]) =>
  entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
export const userEntry = (id: string, text: string): Entry => ({
  kind: "user",
  id,
  at: 1,
  text,
  delivery: { state: "accepted", turn: `turn-${id}` },
});
export const agentEntry = (id: string, text: string, engine: "claude" | "codex"): Entry => ({
  kind: "agent",
  id,
  at: 1,
  turn: null,
  text,
  engine,
});
export const history = writtenOf(
  userEntry("u1", "Plan a trip"),
  agentEntry("a1", "Lisbon it is.", "codex"),
);
export const resume = { kind: "resume" as const, session: "s-old" };
export const reply = (h: Effect.Success<ReturnType<typeof sessionHarness>>, text: string) =>
  Effect.gen(function* () {
    yield* h.session.send({ text });
    const connection = yield* h.opened;
    const prompt = yield* Queue.take(connection.prompts);
    yield* h.finish(connection, prompt.turn);
    return textOf(prompt);
  });
