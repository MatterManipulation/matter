import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { ENGINES } from "../src/agent/engines.ts";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import { sessionHarness } from "./session-harness.ts";
import { approval } from "./session-scenarios.ts";

it.effect(
  "a mode enforced by Matter allows its endpoint and refuses other and unknown servers",
  () =>
    Effect.gen(function* () {
      const before = ENGINES.claude.readOnlyBy;
      Object.assign(ENGINES.claude, { readOnlyBy: "matter" });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          Object.assign(ENGINES.claude, { readOnlyBy: before });
        }),
      );
      const h = yield* sessionHarness({}, { saved: { mode: "plan" } });
      yield* h.session.send({ text: "look" });
      const connection = yield* h.opened;
      yield* Queue.take(connection.prompts);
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
    const before = ENGINES.claude.readOnlyBy;
    Object.assign(ENGINES.claude, { readOnlyBy: "matter" });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        Object.assign(ENGINES.claude, { readOnlyBy: before });
      }),
    );
    const h = yield* sessionHarness({}, { saved: { mode: "plan" } });
    yield* h.session.send({ text: "look" });
    const connection = yield* h.opened;
    yield* Queue.take(connection.prompts);
    yield* connection.host.approve({ ...approval("a", "c1"), server: "other" });
    const answer = yield* h.whenEntry((entry) => entry.kind === "answer");
    expect(answer).toMatchObject({ call: toolEntryId("fake-1", "c1"), decision: "reject_once" });
  }),
);
