import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { sessionHarness } from "./session-harness.ts";

it.effect(
  "a session that runs nothing its folder brings reaches its engine's start saying so, and one that doesn't never does",
  () =>
    Effect.gen(function* () {
      const untrusted = yield* sessionHarness({}, { deps: { untrustedFolder: true } });
      yield* untrusted.session.open();
      expect((yield* untrusted.opened).start).toMatchObject({ untrustedFolder: true });
      const ordinary = yield* sessionHarness();
      yield* ordinary.session.open();
      expect((yield* ordinary.opened).start).not.toHaveProperty("untrustedFolder");
    }).pipe(Effect.scoped),
);

it.effect(
  "on an engine that can't start without the folder's own programs, it doesn't start at all, and says why with a code",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        { engine: "antigravity", untrustedFolders: false },
        { deps: { engine: "antigravity", untrustedFolder: true } },
      );
      yield* h.session.open();
      const view = yield* h.whenView((now) => now.connection.state === "failed");
      expect(view.connection).toMatchObject({
        state: "failed",
        problem: {
          code: "READ_ONLY_FOLDER_UNSUPPORTED",
          message:
            "Antigravity can't start in this folder without loading the folder's own setup, which this agent never does.",
          guidance: "Choose another engine.",
        },
      });
      expect(yield* Queue.size(h.engine.opened)).toBe(0);
      // The same engine opens any other session as before.
      const other = yield* sessionHarness(
        { engine: "antigravity", untrustedFolders: false },
        { deps: { engine: "antigravity" } },
      );
      yield* other.session.open();
      expect((yield* other.opened).start).not.toHaveProperty("untrustedFolder");
    }).pipe(Effect.scoped),
);

it.effect(
  "a helper and a quark's read-only agent do their task read-only; a person's conversation, a side question and a Plan the person went back to don't",
  () =>
    Effect.gen(function* () {
      type Given = NonNullable<Parameters<typeof sessionHarness>[1]>;
      const startOf = (deps: Given["deps"], saved: Given["saved"] = { mode: "plan" }) =>
        Effect.gen(function* () {
          const h = yield* sessionHarness({}, { deps, saved });
          yield* h.session.open();
          return (yield* h.opened).start;
        });
      const does = { doesTask: true };
      expect(yield* startOf({ bound: () => Effect.succeed("plan") })).toMatchObject(does);
      expect(yield* startOf({ readOnly: true })).toMatchObject(does);
      expect(yield* startOf({})).not.toHaveProperty("doesTask");
      for (const saved of [{ mode: "ask" }, { mode: "plan", beforePlan: "ask" }])
        expect(yield* startOf({ readOnly: true }, saved)).not.toHaveProperty("doesTask");
      expect(yield* startOf({ readOnly: true, endpoint: undefined })).not.toHaveProperty(
        "doesTask",
      );
    }).pipe(Effect.scoped),
);
