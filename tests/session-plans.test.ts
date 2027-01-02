import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { EngineRefused } from "../src/agent/drivers/engine.ts";
import { publicState } from "../src/agent/public-agent.ts";
import { agentStandingOf } from "../src/sdk/agent-state.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

type Harness = Effect.Success<ReturnType<typeof sessionHarness>>;
const propose = (h: Harness, held = false) =>
  Effect.gen(function* () {
    yield* h.session.send({ text: "plan it" });
    const connection = yield* h.opened;
    const prompt = yield* Queue.take(connection.prompts);
    yield* connection.emit({
      kind: "proposal",
      turn: prompt.turn,
      id: "p1",
      text: "1. Bump the version",
    });
    const plan = yield* h.whenEntry((entry) => entry.kind === "proposal");
    if (!held) yield* h.finish(connection, prompt.turn);
    return { connection, prompt, plan };
  });

it.effect("a finished plan stands from its turn's end until the person writes again", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { saved: { mode: "plan" } });
    const { connection } = yield* propose(h);
    const ended = yield* h.whenEntry((entry) => entry.kind === "turn");
    expect((yield* h.whenView((view) => !view.running)).activity).toEqual({
      state: "plan",
      since: ended.at,
    });
    yield* h.session.send({ text: "Leave the version alone" });
    const next = yield* Queue.take(connection.prompts);
    expect((yield* h.session.view).activity?.state).toBe("working");
    yield* h.finish(connection, next.turn);
    expect((yield* h.whenView((view) => !view.running)).activity).toBeUndefined();
  }),
);

it.effect("a plan answered in its own turn, or before one that failed, waits no more", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      {
        session: () => Effect.succeed({ steer: () => Effect.succeed({ kind: "joined" as const }) }),
      },
      { saved: { mode: "plan" } },
    );
    const { connection, prompt } = yield* propose(h, true);
    yield* h.session.send({ text: "Add a changelog line too." });
    yield* h.whenView((view) => view.queued.length === 0);
    yield* h.finish(connection, prompt.turn);
    expect((yield* h.whenView((view) => !view.running)).activity).toBeUndefined();
    yield* h.session.send({ text: "And the docs?" });
    const next = yield* Queue.take(connection.prompts);
    yield* connection.emit({
      kind: "turn-ended",
      turn: next.turn,
      end: { outcome: "failed", report: "Lost the engine" },
    });
    expect((yield* h.whenView((view) => !view.running)).activity?.state).toBe("failed");
  }),
);

it.effect(
  "Implement leaves plan mode for how the person chose agents work and sends the plan; a plan carried out can't be again",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { saved: { mode: "plan" } });
      const { connection, plan } = yield* propose(h);
      yield* h.session.implement(plan.id);
      expect((yield* h.session.view).mode?.current).toBe("bypassPermissions");
      const next = textOf(yield* Queue.take(connection.prompts));
      expect(next).toContain("Implement this plan.");
      expect(next).toContain("1. Bump the version");
      expect(h.transcript.get(plan.id)).toMatchObject({ state: "implemented" });
      expect(yield* Effect.flip(h.session.implement(plan.id))).toMatchObject({
        code: "PLAN_NOT_OPEN",
      });
    }),
);

it.effect(
  "Implement returns to the mode the conversation had before plan, never the access chosen for agents",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();
      yield* h.session.setMode("default");
      yield* h.session.setMode("plan");
      const { plan } = yield* propose(h);
      yield* h.session.implement(plan.id);
      expect((yield* h.session.view).mode?.current).toBe("default");
      expect(h.saved()).toMatchObject({ mode: "default" });
      expect(h.saved()).not.toHaveProperty("beforePlan");
    }),
);

it.effect(
  "a read-only agent's Implement leaves read-only for how agents work as the person confirmed, and is refused once that changed",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { saved: { mode: "plan" }, deps: { readOnly: true } });
      const { plan } = yield* propose(h);
      expect(yield* Effect.flip(h.session.implement(plan.id, "asks"))).toMatchObject({
        code: "IMPLEMENT_ACCESS_CHANGED",
      });
      expect((yield* h.session.view).mode?.current).toBe("plan");
      expect(h.transcript.get(plan.id)).toMatchObject({ state: "open" });
      yield* h.session.implement(plan.id, "own");
      expect((yield* h.session.view).mode?.current).toBe("bypassPermissions");
      expect(h.transcript.get(plan.id)).toMatchObject({ state: "implemented" });
    }),
);

it.effect("Implement on a plan whose turn still runs carries that turn on, sending nothing", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      { session: () => Effect.succeed({ implement: () => Effect.succeed({ carriesOn: true }) }) },
      { saved: { mode: "plan" } },
    );
    const { connection, prompt, plan } = yield* propose(h, true);
    yield* h.session.implement(plan.id);
    expect((yield* h.session.view).mode?.current).toBe("bypassPermissions");
    yield* h.finish(connection, prompt.turn);
    expect(yield* Queue.size(connection.prompts)).toBe(0);
  }),
);

it.effect(
  "a reply while a plan waits for Implement answers that plan at once, never waiting in the queue",
  () =>
    Effect.gen(function* () {
      const steered = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness(
        {
          session: () =>
            Effect.succeed({
              steer: (input) =>
                Queue.offer(steered, textOf(input)).pipe(Effect.as({ kind: "joined" as const })),
            }),
        },
        { saved: { mode: "plan" } },
      );
      const { connection, prompt } = yield* propose(h, true);
      yield* h.session.send({ text: "Add a changelog line too." });
      expect(yield* Queue.take(steered)).toBe("Add a changelog line too.");
      yield* h.whenView((view) => view.queued.length === 0);
      yield* h.finish(connection, prompt.turn);
    }),
);

it.effect("Implement while another turn runs asks for the plan after it, never into it", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { saved: { mode: "plan" } });
    const { connection, plan } = yield* propose(h);
    yield* h.session.send({ text: "and the docs?" });
    const second = yield* Queue.take(connection.prompts);
    yield* h.session.implement(plan.id);
    expect(yield* Queue.size(connection.prompts)).toBe(0);
    yield* h.finish(connection, second.turn);
    expect(textOf(yield* Queue.take(connection.prompts))).toContain("1. Bump the version");
  }),
);

it.effect("an Implement whose mode the engine refuses leaves the plan open", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      {
        session: () =>
          Effect.succeed({
            setMode: () =>
              Effect.fail(new EngineRefused({ message: "It went to default instead" })),
          }),
      },
      { saved: { mode: "plan" } },
    );
    const { plan } = yield* propose(h);
    const refused = yield* Effect.flip(h.session.implement(plan.id));
    expect(refused).toMatchObject({
      code: "IMPLEMENT_REFUSED",
      detail: { report: expect.stringContaining("instead") },
    });
    expect((refused as Error).message).not.toContain("instead");
    expect(h.transcript.get(plan.id)).toMatchObject({ state: "open" });
  }),
);

it.effect("a plan stands ready once its turn ends, and no longer once implemented", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { saved: { mode: "plan" } });
    const standing = Effect.map(h.session.view, (view) =>
      agentStandingOf(publicState(view, false)),
    );
    const { connection, prompt, plan } = yield* propose(h, true);
    expect(yield* standing).toBe("working");
    yield* h.finish(connection, prompt.turn);
    expect(yield* standing).toBe("plan");
    yield* h.session.implement(plan.id);
    expect(yield* standing).toBe("working");
  }),
);
