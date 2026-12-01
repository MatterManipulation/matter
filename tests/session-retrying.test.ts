import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { publicState } from "../src/agent/public-agent.ts";
import { sessionHarness } from "./session-harness.ts";

it.effect(
  "an engine trying again is the turn's state until its next step or the turn's end, and what every drawer of the conversation reads",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "build it" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "retrying", unreachable: true });
      yield* h.whenView((view) => view.retrying === "unreachable");
      expect(publicState(yield* h.session.view, false).retrying).toBe("unreachable");
      // Its next step says it got through.
      yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta: "Building" });
      yield* h.whenView((view) => view.retrying === undefined);
      expect(publicState(yield* h.session.view, false)).not.toHaveProperty("retrying");
      // So does the turn's end, however it ended.
      yield* c.emit({ kind: "retrying", unreachable: false });
      yield* h.whenView((view) => view.retrying === "problem");
      yield* c.emit({ kind: "turn-ended", turn: p.turn, end: { outcome: "failed" } });
      yield* h.whenView((view) => !view.running && view.retrying === undefined);
    }),
);
