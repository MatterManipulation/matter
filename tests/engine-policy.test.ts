import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import { sessionHarness } from "./session-harness.ts";
import { approval, catalogue } from "./session-scenarios.ts";

/** A session on Pi, whose read-only mode Matter itself holds, at work on a message. */
const readOnlyPi = Effect.gen(function* () {
  const h = yield* sessionHarness(
    { catalogue: { ...catalogue, modes: [{ id: "read-only", name: "Read only" }] } },
    { deps: { engine: "pi" }, saved: { mode: "read-only" } },
  );
  yield* h.session.send({ text: "look" });
  const connection = yield* h.opened;
  yield* Queue.take(connection.prompts);
  return { h, connection };
});

it.effect(
  "a mode enforced by Matter allows its endpoint and refuses other and unknown servers",
  () =>
    Effect.gen(function* () {
      const { h, connection } = yield* readOnlyPi;
      const answers = [];
      for (const server of ["matter", "other", undefined])
        answers.push(
          yield* connection.host.approve({ ...approval(), ...(server ? { server } : {}) }),
        );
      expect(answers).toEqual([
        { option: "yes", unasked: true },
        { option: "no", unasked: true },
        { option: "no", unasked: true },
      ]);
      expect((yield* h.session.view).approvals).toEqual([]);
    }),
);

it.effect("a step a mode enforced by Matter declined reads as declined under it", () =>
  Effect.gen(function* () {
    const { h, connection } = yield* readOnlyPi;
    yield* connection.host.approve({ ...approval("a", "c1"), server: "other" });
    const answer = yield* h.whenEntry((entry) => entry.kind === "answer");
    expect(answer).toMatchObject({ call: toolEntryId("fake-1", "c1"), decision: "reject_once" });
  }),
);
