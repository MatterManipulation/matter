// A helper runs on any engine, its starter's own included: a conversation
// of its own with a session of its own, as one on another engine is.
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import type { EngineId } from "../src/agent/engines.ts";
import { AGENT_ENGINES } from "../src/sdk/agents.ts";
import { call, helperHarness } from "./helper-harness.ts";

const task = (engine: EngineId, access?: string) => ({
  engine,
  description: "Notes",
  prompt: "Write the notes.",
  ...(access ? { access } : {}),
});

it.effect.each(["pi", "claude"] as const)(
  "a %s agent starts a helper on its own engine, whose end wakes it",
  (engine) =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ parent: engine });
      const started = yield* call(h, "sa1", task(engine));
      expect(started.failed, started.text).toBe(false);
      if (engine === "pi")
        expect(started.text).toContain("If it asks something, it asks in its reply:");
      const id = started.id;
      expect(h.made.get(id)?.engine).toBe(engine);
      const child = h.child(id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "Written." });
      yield* child.finish(c, work.turn);
      const told = yield* h.parent.whenEntry(
        (entry) => entry.kind === "matter" && entry.id.startsWith(`helper:${id}:`),
      );
      expect(told.kind === "matter" && told.data).toContain("Written.");
      if (engine === "pi")
        expect(told.kind === "matter" && told.data).toContain(
          "If it asks something, it asks in its reply:",
        );
    }),
);

it.effect.each(["claude", "codex"] as const)(
  "a %s agent starts a helper on each of the four engines",
  (parent) =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ parent });
      for (const [index, engine] of AGENT_ENGINES.entries()) {
        const started = yield* call(h, `sa${index}`, task(engine));
        expect(started.failed, `${engine}: ${started.text}`).toBe(false);
        expect(h.made.get(started.id)?.engine).toBe(engine);
      }
    }),
);

it.effect.each(["claude", "codex"] as const)(
  "a broader access than the starter's is refused on its own engine as on another (%s)",
  (engine) =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ access: "asks" });
      const refused = yield* call(h, "sa1", task(engine, "own"));
      expect(refused).toMatchObject({
        failed: true,
        text: expect.stringContaining("SUBAGENT_ACCESS_REFUSED"),
      });
      expect(h.made.size).toBe(0);
    }),
);

it.effect(
  "a helper on its starter's engine and one on another run side by side, each its own session",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const same = (yield* call(h, "sa1", task("claude"))).id;
      const other = (yield* call(h, "sa2", task("codex"))).id;
      const a = h.child(same);
      const b = h.child(other);
      expect(a).not.toBe(b);
      expect(a.session).not.toBe(h.parent.session);
      const ca = yield* a.opened;
      const cb = yield* b.opened;
      const [wa, wb] = [yield* Queue.take(ca.prompts), yield* Queue.take(cb.prompts)];
      expect((yield* a.session.view).running).toBe(true);
      expect((yield* b.session.view).running).toBe(true);
      expect((yield* a.session.view).engine).toBe("claude");
      yield* a.finish(ca, wa.turn);
      yield* b.finish(cb, wb.turn);
    }),
);
