import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { sessionHarness } from "./session-harness.ts";

it.effect(
  "Continue at reset reads when the limit that failed the last turn resets, and its run goes in only while that turn is still the last",
  () =>
    Effect.gen(function* () {
      const resets = 3_600_000;
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "build it" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "turn-ended",
        turn: p.turn,
        end: { outcome: "failed", cause: "usageLimit", resetsAt: resets },
      });
      yield* h.whenEntry((e) => e.kind === "turn");
      expect(h.of("turn")[0]).toMatchObject({
        outcome: "failed",
        cause: { kind: "usageLimit", resetsAt: resets },
      });
      expect(yield* h.session.limitOf(p.turn)).toEqual({
        at: resets,
        turn: p.turn,
        engine: "claude",
      });
      const run = (occurrence: string) => ({
        text: "continue",
        schedule: { id: "s1", occurrence },
        continues: { turn: p.turn, engine: "claude" as const },
      });
      expect(
        yield* h.session
          .scheduled({ ...run("s1@1"), continues: { turn: p.turn, engine: "codex" } })
          .pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure", failure: { code: "CONVERSATION_MOVED_ON" } });
      yield* h.session.scheduled(run("s1@2"));
      const q = yield* Queue.take(c.prompts);
      yield* h.finish(c, q.turn);
      expect(yield* h.session.scheduled(run("s1@3")).pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { code: "CONVERSATION_MOVED_ON" },
      });
      expect(yield* h.session.limitOf(p.turn).pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { code: "CONVERSATION_MOVED_ON" },
      });
    }),
);
