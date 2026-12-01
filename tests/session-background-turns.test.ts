import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect } from "vitest";
import { publicState, settledOf } from "../src/agent/public-agent.ts";
import { agentStandingOf } from "../src/sdk/agent-state.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const catalogue = {
  mode: "bypassPermissions",
  modes: [{ id: "bypassPermissions", name: "Full access" }],
  options: [],
  commands: [],
  images: true,
};

it.effect(
  "the engine's commands are offered, and one typed mid-turn runs as a turn of its own after it",
  () =>
    Effect.gen(function* () {
      const steered = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness({
        catalogue: {
          ...catalogue,
          commands: [{ name: "compact", description: "Compact the conversation" }],
        },
        session: () =>
          Effect.succeed({
            steer: (input) =>
              Queue.offer(steered, textOf(input)).pipe(
                Effect.as({
                  kind:
                    textOf(input) === "after that" ? ("not-taken" as const) : ("joined" as const),
                }),
              ),
          }),
      });
      yield* h.session.send({ text: "build it" });
      const c = yield* h.opened;
      let p = yield* Queue.take(c.prompts);
      expect(textOf(p)).toBe("build it");
      expect((yield* h.session.view).commands).toEqual([
        { name: "compact", description: "Compact the conversation" },
      ]);
      for (const text of ["/compact", " /Compact", "please /compact too", "after that"])
        yield* h.session.send({ text });
      expect(yield* Queue.take(steered)).toBe("please /compact too");
      expect(yield* Queue.take(steered)).toBe("after that");
      for (const text of ["/compact", " /Compact", "after that"]) {
        yield* h.finish(c, p.turn);
        p = yield* Queue.take(c.prompts);
        expect(textOf(p)).toBe(text);
      }
      yield* h.finish(c, p.turn);
      expect(h.of("turn").map((t) => t.outcome)).toEqual([
        "completed",
        "completed",
        "completed",
        "completed",
      ]);
    }),
);

it.effect(
  "a turn the engine begins itself runs as any: shown running, recorded as it ends, and what is sent meanwhile goes into it",
  () =>
    Effect.gen(function* () {
      const steered = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            steer: (input) =>
              Queue.offer(steered, textOf(input)).pipe(Effect.as({ kind: "joined" as const })),
          }),
      });
      yield* h.session.open();
      const c = yield* h.opened;
      yield* c.emit({ kind: "turn-started", turn: "engine-turn" });
      yield* c.emit({ kind: "text", turn: "engine-turn", message: "m", delta: "Done." });
      yield* h.whenEntry((e) => e.kind === "agent" && e.text === "Done.");
      expect((yield* h.session.view).running).toBe(true);
      expect(h.of("agent")).toMatchObject([{ turn: "engine-turn" }]);
      yield* h.session.send({ text: "next" });
      expect(yield* Queue.take(steered)).toBe("next");
      yield* h.finish(c, "engine-turn");
      expect(h.of("turn")).toMatchObject([{ id: "engine-turn", outcome: "completed" }]);
      expect(yield* Queue.size(c.prompts)).toBe(0);
    }),
);

it.effect("a turn the engine begins as it opens runs once it has, with what it did meanwhile", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({
      session: (c) =>
        Effect.gen(function* () {
          yield* c.emit({ kind: "turn-started", turn: "engine-turn" });
          yield* c.emit({ kind: "text", turn: "engine-turn", message: "m", delta: "Early" });
          return {};
        }),
    });
    yield* h.session.open();
    const c = yield* h.opened;
    yield* h.whenEntry((e) => e.kind === "agent" && e.text === "Early");
    expect((yield* h.session.view).running).toBe(true);
    yield* h.finish(c, "engine-turn");
    expect(h.of("turn")).toMatchObject([{ id: "engine-turn", outcome: "completed" }]);
  }),
);

it.effect("an agent at rest keeps its engine while it works in the background", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.open();
    const c = yield* h.opened;
    yield* c.emit({ kind: "background", running: true });
    // The following notice acknowledges the preceding background event in the stream.
    yield* c.emit({ kind: "notice", text: "Background started", severity: "info" });
    yield* h.whenEntry((e) => e.kind === "note" && e.text === "Background started");
    yield* h.session.rest();
    expect(yield* Deferred.isDone(c.released)).toBe(false);
    yield* c.emit({ kind: "background", running: false });
    yield* c.emit({ kind: "notice", text: "Background ended", severity: "info" });
    yield* h.whenEntry((e) => e.kind === "note" && e.text === "Background ended");
    yield* h.session.rest();
    expect(yield* Deferred.isDone(c.released)).toBe(true);
  }),
);

it.effect("Stop stops a turn the engine began itself", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.open();
    const c = yield* h.opened;
    yield* c.emit({ kind: "turn-started", turn: "engine-turn" });
    yield* c.emit({ kind: "text", turn: "engine-turn", message: "m", delta: "Working" });
    yield* h.whenEntry((e) => e.kind === "agent");
    yield* h.session.stop();
    yield* h.whenEntry((e) => e.kind === "turn");
    expect(h.of("turn")).toMatchObject([{ id: "engine-turn", outcome: "cancelled" }]);
    expect((yield* h.session.view).running).toBe(false);
  }),
);

it.effect("a turn its engine served in Fast mode is recorded so; one it didn't isn't", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.open();
    const c = yield* h.opened;
    for (const fast of [true, false]) {
      yield* h.session.send({ text: "One" });
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "turn-ended",
        turn: p.turn,
        end: { outcome: "completed", ...(fast ? { fast: true } : {}) },
      });
      yield* h.whenEntry((e) => e.kind === "turn" && e.id === p.turn);
    }
    expect(h.of("turn").map((t) => t.fast)).toEqual([true, undefined]);
  }),
);

it.effect("a turn keeps the tokens its engine reported", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.send({ text: "One" });
    const c = yield* h.opened;
    const p = yield* Queue.take(c.prompts);
    yield* c.emit({
      kind: "turn-ended",
      turn: p.turn,
      end: { outcome: "completed", usage: { totalTokens: 9, inputTokens: 4, outputTokens: 5 } },
    });
    yield* h.whenEntry((e) => e.kind === "turn");
    expect(h.of("turn")[0]?.usage).toEqual({ totalTokens: 9, inputTokens: 4, outputTokens: 5 });
  }),
);

it.effect("a message of gluons alone goes, as one with words does", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    const board = {
      quark: { id: "board", installation: "inst-b", title: "Board" },
      kind: "card",
      id: "c-1",
      title: "Launch",
    };
    yield* h.session.send({ text: "", gluons: [board] });
    const c = yield* h.opened;
    const p = yield* Queue.take(c.prompts);
    expect(textOf(p)).toContain("Launch");
    yield* h.finish(c, p.turn);
    expect(h.of("user").at(-1)?.gluons).toEqual([board]);
  }),
);

it.effect(
  "an agent that ends its turn while a task it started runs reads Waiting, survives engine disconnects, and rests once the task ends",
  () =>
    Effect.gen(function* () {
      const taskRunning = yield* SubscriptionRef.make(false);
      const h = yield* sessionHarness(
        {},
        {
          deps: {
            tasksWorking: {
              current: SubscriptionRef.get(taskRunning),
              changes: SubscriptionRef.changes(taskRunning),
            },
          },
        },
      );
      yield* h.session.send({ text: "Deploy" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      // A quark task becomes live during the turn, then the turn ends.
      yield* SubscriptionRef.set(taskRunning, true);
      yield* h.finish(c, p.turn);

      const waiting = yield* h.session.view;
      const entries = yield* h.session.transcript();
      expect(waiting.running).toBe(false);
      expect(waiting.background).toBe(true);
      expect(settledOf(waiting, entries)).toBe(false);
      expect(agentStandingOf(publicState(waiting, false))).toBe("waiting");
      expect(waiting.activity?.state).toBe("waiting");

      // An engine background=false event does not clear a live task.
      yield* c.emit({ kind: "background", running: false });
      yield* c.emit({ kind: "notice", text: "Still going", severity: "info" });
      yield* h.whenEntry((e) => e.kind === "note" && e.text === "Still going");
      expect((yield* h.session.view).background).toBe(true);

      // The idle connection does not rest while the task runs.
      yield* h.session.rest();
      expect(yield* Deferred.isDone(c.released)).toBe(false);

      // Even if the engine connection ends, the live task still reads Waiting.
      yield* c.end("disconnected");
      yield* h.whenView((v) => v.connection.state === "stopped");
      const afterDisconnect = yield* h.session.view;
      expect(afterDisconnect.background).toBe(true);
      expect(agentStandingOf(publicState(afterDisconnect, false))).toBe("waiting");

      // Once the task ends, background clears and the agent rests.
      yield* SubscriptionRef.set(taskRunning, false);
      yield* h.whenView((v) => v.background === undefined);
      const done = yield* h.session.view;
      expect(done.background).toBeUndefined();
      expect(settledOf(done, yield* h.session.transcript())).toBe(true);
      expect(agentStandingOf(publicState(done, true))).toBeUndefined();
    }),
);

it.effect("a session created while a task already runs reads Waiting from the start", () =>
  Effect.gen(function* () {
    const taskRunning = yield* SubscriptionRef.make(true);
    const h = yield* sessionHarness(
      {},
      {
        deps: {
          tasksWorking: {
            current: SubscriptionRef.get(taskRunning),
            changes: SubscriptionRef.changes(taskRunning),
          },
        },
      },
    );
    const view = yield* h.session.view;
    expect(view.background).toBe(true);
    expect(agentStandingOf(publicState(view, false))).toBe("waiting");
    expect(view.activity?.state).toBe("waiting");
  }),
);
