import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect, test } from "vitest";
import { greetingState } from "../src/agent/first-greeting.ts";
import type { Entry } from "../src/home/transcript.ts";
import { FIRST_OPEN_GREETING_ID } from "../src/sdk/first-open-greeting.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const greeting = {
  kind: "matter" as const,
  id: FIRST_OPEN_GREETING_ID,
  text: "Only greet on this turn.",
};
const accepted: Entry = {
  ...greeting,
  at: 1,
  delivery: { state: "accepted", turn: "greeting-turn" },
};
const person: Entry = {
  kind: "user",
  id: "mine",
  at: 3,
  text: "Read my file",
  delivery: { state: "accepted", turn: "my-turn" },
};
test.each([
  [[], "not-greeted"],
  [[accepted], "running"],
  [
    [
      accepted,
      { kind: "turn", id: "greeting-turn", at: 2, engine: "claude", outcome: "completed" },
    ],
    "greeted",
  ],
  [
    [accepted, { kind: "turn", id: "greeting-turn", at: 2, engine: "claude", outcome: "failed" }],
    "failed",
  ],
  [[person], "person-first"],
] satisfies [Entry[], string][])("greeting state %#", (entries, expected) => {
  expect(greetingState(entries).kind).toBe(expected);
});

it.effect(
  "a failed greeting never accompanies the person's message, on the same engine or after restart",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();

      const first = yield* h.opened;

      yield* h.session.firstWords(greeting);

      const hello = yield* Queue.take(first.prompts);
      expect(textOf(hello)).toBe(greeting.text);
      yield* first.emit({
        kind: "turn-ended",
        turn: hello.turn,
        end: { outcome: "failed", model: true },
      });
      yield* h.whenEntry((entry) => entry.kind === "turn" && entry.id === hello.turn);
      yield* h.session.firstWords(greeting);
      expect(yield* Queue.size(first.prompts)).toBe(0);

      yield* h.session.send({ text: "Read my file" });

      const next = yield* h.opened;

      expect("resume" in next.start).toBe(false);
      expect(textOf(yield* Queue.take(next.prompts))).toBe("Read my file");

      expect(h.of("matter")).toHaveLength(1);
    }),
);

it.effect(
  "a message while the greeting runs waits for its own turn and stays alone after a failed greeting",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: () => Effect.succeed({ steer: () => Effect.succeed({ kind: "joined" as const }) }),
      });
      yield* h.session.open();
      const first = yield* h.opened;
      yield* h.session.firstWords(greeting);
      const hello = yield* Queue.take(first.prompts);
      expect(greetingState(h.transcript.list()).kind).toBe("running");
      yield* h.session.send({ text: "Read my file" });
      expect(h.of("user")[0]?.delivery.state).toBe("queued");
      expect(yield* Queue.size(first.prompts)).toBe(0);
      yield* first.emit({ kind: "turn-ended", turn: hello.turn, end: { outcome: "failed" } });
      yield* h.whenEntry((entry) => entry.kind === "turn" && entry.id === hello.turn);

      const next = yield* h.opened;

      expect("resume" in next.start).toBe(false);
      expect(textOf(yield* Queue.take(next.prompts))).toBe("Read my file");
    }),
);
