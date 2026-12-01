import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { answeredOf, settledOf } from "../src/agent/public-agent.ts";
import { sessionHarness } from "./session-harness.ts";

it.effect(
  "a turn the person prompted that ends with no reply is written as any completed turn, and hasn't answered",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "hello" });
      const c = yield* h.opened;
      const prompt = yield* Queue.take(c.prompts);
      yield* h.finish(c, prompt.turn);
      expect(h.of("agent")).toEqual([]);
      // Nothing is stored for it: its records say it, as they would of a journal from before.
      expect(h.of("turn")).toMatchObject([{ outcome: "completed" }]);
      expect(h.of("turn")[0]).not.toHaveProperty("reason");
      const view = yield* h.session.view;
      const entries = yield* h.session.transcript();
      expect(answeredOf(view, entries)).toBe(false);
      // It has ended: nothing waits on it.
      expect(settledOf(view, entries)).toBe(true);
    }),
);

it.effect(
  "a turn that replied, or a command it handled, is written as before and has answered",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "hello" });
      const c = yield* h.opened;
      const first = yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "text", turn: first.turn, message: "m", delta: "Hi." });
      yield* h.finish(c, first.turn);
      yield* h.session.send({ text: "/clear" });
      const command = yield* Queue.take(c.prompts);
      yield* h.finish(c, command.turn);
      expect(h.of("turn").map((turn) => turn.reason)).toEqual([undefined, undefined]);
      expect(answeredOf(yield* h.session.view, yield* h.session.transcript())).toBe(true);
    }),
);
