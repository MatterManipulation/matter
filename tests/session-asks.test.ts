import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { expect } from "vitest";
import { makeSessionAsks } from "../src/agent/engine-session/asks.ts";
import type { SessionView } from "../src/agent/view.ts";

for (const kind of ["approval", "question"] as const) {
  it.effect(`interrupting a host ${kind} removes its card before interruption completes`, () =>
    Effect.gen(function* () {
      const shown = yield* Deferred.make<void>();
      let cards: Partial<SessionView> = {};
      const asks = yield* makeSessionAsks({
        spawn: () => Effect.void,
        live: Effect.succeed({ link: {}, session: { id: "session" } }),
        turns: {
          turn: Effect.succeed(undefined),
          underRunningSubagent: () => Effect.succeed(false),
          requestWithdrawn: () => Effect.void,
        },
        deps: { engine: "claude", driver: { declineNotes: true, questionNotes: true } },
        policy: () => Effect.succeed(undefined),
        chooseMode: () => Effect.void,
        openSteps: () => Effect.succeed(new Set()),
        latest: () => Effect.succeed(undefined),
        goneAhead: () => Effect.void,
        record: () => Effect.succeed(true),
        hold: () => Effect.void,
        tell: () => Effect.void,
        drain: () => Effect.void,
        set: (patch) =>
          Effect.sync(() => {
            cards = patch;
            if (patch.approvals?.length || patch.questions?.length)
              Deferred.doneUnsafe(shown, Exit.void);
          }),
      });
      const waiting =
        kind === "approval"
          ? asks.permission({
              id: "request",
              title: "Run?",
              options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
            })
          : asks.question({ kind: "agent", id: "question", message: "Which?", fields: [] });
      const fiber = yield* waiting.pipe(Effect.forkScoped);
      yield* Deferred.await(shown);
      expect(kind === "approval" ? cards.approvals : cards.questions).toHaveLength(1);
      yield* Fiber.interrupt(fiber);
      expect(cards.approvals).toEqual([]);
      expect(cards.questions).toEqual([]);
    }),
  );
}

it.effect(
  "a reply to a question from a connection that has ended keeps no record and goes nowhere",
  () =>
    Effect.gen(function* () {
      const shown = yield* Deferred.make<void>();
      let live: { link: object; session: { id: string } } | undefined = {
        link: {},
        session: { id: "session" },
      };
      let cards: Partial<SessionView> = {};
      const recorded: string[] = [];
      const asks = yield* makeSessionAsks({
        spawn: () => Effect.void,
        live: Effect.sync(() => live),
        turns: {
          turn: Effect.succeed(undefined),
          underRunningSubagent: () => Effect.succeed(false),
          requestWithdrawn: () => Effect.void,
        },
        deps: { engine: "claude", driver: { declineNotes: true, questionNotes: true } },
        policy: () => Effect.succeed(undefined),
        chooseMode: () => Effect.void,
        openSteps: () => Effect.succeed(new Set()),
        latest: () => Effect.succeed(undefined),
        goneAhead: () => Effect.void,
        record: (entry) => Effect.sync(() => recorded.push(entry.kind) > 0),
        hold: () => Effect.void,
        tell: () => Effect.void,
        drain: () => Effect.void,
        set: (patch) =>
          Effect.sync(() => {
            cards = patch;
            if (patch.questions?.length) Deferred.doneUnsafe(shown, Exit.void);
          }),
      });
      const asking = yield* asks
        .question({ kind: "agent", id: "question", message: "Which?", fields: [] })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(shown);
      const id = cards.questions?.[0]?.id ?? "";
      // The connection ended; its cards are cancelled just after.
      live = undefined;
      yield* asks.reply(id, { action: "accept", content: {} });
      expect(recorded).toEqual([]);
      expect(cards.questions).toEqual([]);
      expect(asking.pollUnsafe()).toBeUndefined();
    }),
);
