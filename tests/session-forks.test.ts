import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { deliver } from "../src/agent/conversation-delivery.ts";
import { EngineSessionGone } from "../src/agent/drivers/engine.ts";
import { STOP_SETTLE_MS } from "../src/agent/turns.ts";
import { CONTINUE_QUEUED_NOTE, CONTINUE_TEXT, continueId } from "../src/sdk/cut-off.ts";
import type { ResumeMode } from "../src/sdk/preferences.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const fork = { kind: "fork", session: "parent-1", at: "m-9" } as const;
const compacting = {
  session: (c: import("./fake-engine.ts").FakeConnection) =>
    Effect.succeed({
      compact: Effect.gen(function* () {
        yield* c.emit({ kind: "compaction", turn: null, state: "running", trigger: "manual" });
        yield* c.emit({ kind: "compaction", turn: null, state: "done" });
      }),
    }),
};
it.effect(
  "a fork's session forks its parent's engine session as it first opens, and is the engine's to take up from its first prompt",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { saved: { seen: "t-9", origin: fork } });
      yield* h.session.open();
      const c = yield* h.opened;
      expect("from" in c.start && c.start.from).toEqual({
        session: fork.session,
        at: fork.at,
        folder: "/tmp",
      });
      yield* h.session.send({ text: "go on from here" });
      const p = yield* Queue.take(c.prompts);
      expect(textOf(p)).toBe("go on from here");
      yield* h.finish(c, p.turn);
      expect(h.saved()).toMatchObject({
        origin: { kind: "resume", session: "fake-1" },
        seen: expect.anything(),
      });
    }),
);
it.effect(
  "a side question's fork is kept by its engine's session alone, and one the engine won't make starts anew, reading the conversation, saying so",
  () =>
    Effect.gen(function* () {
      const ephemeral = { ...fork, ephemeral: true } as const;
      const side = yield* sessionHarness({}, { saved: { seen: "t-9", origin: ephemeral } });
      yield* side.session.send({ text: "what does this do?" });
      const c = yield* side.opened;
      const p = yield* Queue.take(c.prompts);
      yield* side.finish(c, p.turn);
      expect(side.saved().origin).toEqual(ephemeral);
      const refused = yield* sessionHarness(
        {
          session: (c) =>
            "from" in c.start
              ? Effect.fail(new EngineSessionGone({ message: "Lost" }))
              : Effect.succeed({}),
        },
        { saved: { seen: "t-9", origin: fork } },
      );
      yield* refused.session.open();
      expect(refused.of("note")[0]?.text).toMatch(/couldn't fork/);
      expect(refused.saved().origin.kind).not.toBe("fork");
    }),
);
it.effect(
  "a fork with a summary compacts before it takes any message, then goes on to what waits",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        { ...compacting },
        { saved: { seen: "t-9", origin: { ...fork, compactFirst: true } } },
      );
      yield* h.session.send({ text: "go on from the summary" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      expect(textOf(p)).toBe("go on from the summary");
      expect(h.of("compaction")).toMatchObject([{ state: "done", trigger: "manual" }]);
      yield* h.finish(c, p.turn);
      const kinds = h.transcript.list().map((e) => e.kind);
      expect(kinds.indexOf("compaction")).toBeLessThan(kinds.indexOf("start"));
      expect(h.saved().origin).toEqual({ kind: "resume", session: "fake-1" });
    }),
);
it.effect(
  "a new chat from a summary whose saved model is gone compacts once the person picks one, before its first message",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        { ...compacting },
        {
          saved: {
            seen: "t-9",
            origin: { ...fork, compactFirst: true },
            choices: { model: "retired" },
          },
        },
      );
      yield* h.session.send({ text: "go on from the summary" });
      const c = yield* h.opened;
      yield* h.whenView((view) => view.connection.state === "needsChoice");
      yield* h.session.setOption("model", "sonnet");
      const p = yield* Queue.take(c.prompts);
      expect(textOf(p)).toBe("go on from the summary");
      yield* h.whenEntry((e) => e.kind === "start");
      const kinds = h.transcript.list().map((e) => e.kind);
      expect(kinds).toContain("compaction");
      expect(kinds.indexOf("compaction")).toBeLessThan(kinds.indexOf("start"));
    }),
);
it.effect(
  "a fork compacted for its summary is its own session from then on: opened again, it takes that one up, compacting nothing more",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        { ...compacting },
        { saved: { seen: "t-9", origin: { ...fork, compactFirst: true } } },
      );
      yield* h.session.open();
      yield* h.whenSaved((s) => s.origin.kind === "resume");
      yield* h.session.close("Matter quit");
      const again = yield* sessionHarness({}, { saved: h.saved() });
      yield* again.session.open();
      const c = yield* again.opened;
      expect("resume" in c.start && c.start.resume).toBe("fake-1");
      expect(again.of("compaction")).toEqual([]);
    }),
);
it.effect("Matter's first words go only to a conversation the person hasn't written to", () =>
  Effect.gen(function* () {
    const report = { kind: "matter" as const, id: "hello", text: "Greet the person." };
    const fresh = yield* sessionHarness();
    yield* fresh.session.open();
    const c = yield* fresh.opened;
    yield* fresh.session.firstWords(report);
    const p = yield* Queue.take(c.prompts);
    expect(textOf(p)).toBe(report.text);
    yield* fresh.finish(c, p.turn);
    yield* fresh.session.firstWords(report);
    expect(fresh.of("matter")).toHaveLength(1);
    expect(yield* Queue.size(c.prompts)).toBe(0);
    const spoken = yield* sessionHarness();
    yield* spoken.session.send({ text: "build me a reading list" });
    const other = yield* spoken.opened;
    const q = yield* Queue.take(other.prompts);
    yield* spoken.finish(other, q.turn);
    yield* spoken.session.firstWords(report);
    expect((yield* spoken.session.view).queued).toEqual([]);
    expect(spoken.of("matter")).toEqual([]);
    expect(yield* Queue.size(other.prompts)).toBe(0);
  }),
);
for (const engine of ["claude", "codex"] as const)
  it.effect(
    `a Stop ${engine} doesn't answer starts the engine again after five seconds, by itself, and keeps the conversation`,
    () =>
      Effect.gen(function* () {
        const h = yield* sessionHarness({ holdsStop: true }, { deps: { engine } });
        yield* h.session.send({ id: "hung-message", text: "This job hangs" });
        const c = yield* h.opened;
        const p = yield* Queue.take(c.prompts);
        yield* h.session.stop();
        expect((yield* h.session.view).stopping).toBe(true);
        // Nothing to press meanwhile: a second Stop changes nothing, and it still waits.
        yield* h.session.stop();
        yield* TestClock.adjust(STOP_SETTLE_MS - 1);
        expect((yield* h.session.view).stopping).toBe(true);
        expect(yield* Deferred.isDone(c.released)).toBe(false);
        yield* TestClock.adjust(1);
        yield* Deferred.await(c.released);
        yield* h.whenEntry((entry) => entry.kind === "turn");
        expect((yield* h.session.view).stopping).toBeUndefined();
        expect(h.of("user")).toMatchObject([{ id: "hung-message", text: "This job hangs" }]);
        expect(h.of("turn")).toMatchObject([{ id: p.turn, outcome: "cancelled" }]);
        yield* h.session.send({ id: "after-stop", text: "Continue" });
        const next = yield* h.opened;
        const q = yield* Queue.take(next.prompts);
        expect(textOf(q)).toBe("Continue");
        yield* h.finish(next, q.turn);
      }),
  );
it.effect("Continue carries on the reviewed cut-off turn with Matter's once-only message", () =>
  Effect.gen(function* () {
    const quit = yield* sessionHarness();
    yield* quit.session.send({ text: "long job" });
    const c = yield* quit.opened;
    const p = yield* Queue.take(c.prompts);
    yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta: "Working on it" });
    yield* quit.whenEntry((e) => e.kind === "agent");
    yield* quit.session.close("Matter quit", "clean");
    const h = yield* sessionHarness(
      {},
      {
        saved: quit.saved(),
        written: quit.disk.text,
        deps: { continues: () => Effect.succeed("ask" as const) },
      },
    );
    const ended = h.transcript.list().findLast((e) => e.kind === "turn");
    if (!ended) throw new Error("No cut-off turn");
    const item = { kind: "act", act: { op: "continue-cut-off", turn: ended.id } } as const;
    yield* deliver(h.session, item);
    const next = yield* h.opened;
    const q = yield* Queue.take(next.prompts);
    expect(textOf(q)).toContain(CONTINUE_TEXT);
    yield* h.finish(next, q.turn);
    yield* deliver(h.session, item);
    expect(yield* Queue.size(next.prompts)).toBe(0);
    expect(h.transcript.get(continueId(ended.id))).toMatchObject({
      kind: "matter",
      text: CONTINUE_TEXT,
    });
  }),
);

const cutOffConversation = Effect.gen(function* () {
  const h = yield* sessionHarness();
  yield* h.session.send({ text: "long job" });
  const connection = yield* h.opened;
  const prompt = yield* Queue.take(connection.prompts);
  yield* connection.emit({ kind: "text", turn: prompt.turn, message: "m", delta: "Working on it" });
  yield* h.whenEntry((entry) => entry.kind === "agent");
  yield* h.session.close("Matter quit", "clean");
  expect(h.of("turn")).toMatchObject([
    { outcome: "interrupted", reason: "Matter quit", cutOff: true, cutOffKind: "clean" },
  ]);
  return { saved: h.saved(), written: h.disk.text };
});

it.effect(
  "a turn Matter's quit cut off carries on once its conversation opens again, once, as Matter's message to the agent",
  () =>
    Effect.gen(function* () {
      const before = yield* cutOffConversation;
      const h = yield* sessionHarness(
        {},
        { ...before, deps: { continues: () => Effect.succeed("always" as const) } },
      );
      yield* h.session.continueCutOff();
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      expect(textOf(prompt).endsWith(CONTINUE_TEXT)).toBe(true);
      yield* h.finish(connection, prompt.turn);
      yield* h.session.continueCutOff();
      expect(yield* Queue.size(connection.prompts)).toBe(0);
    }),
);

it.effect(
  "a cut-off turn doesn't carry on once the person's newer turn ran while the choice was read",
  () =>
    Effect.gen(function* () {
      const read = yield* Deferred.make<ResumeMode>();
      const entered = yield* Deferred.make<void>();
      const h = yield* sessionHarness(
        {},
        {
          ...(yield* cutOffConversation),
          deps: {
            continues: () =>
              Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(read))),
          },
        },
      );
      const continuing = yield* Effect.forkScoped(h.session.continueCutOff());
      yield* Deferred.await(entered);
      yield* h.session.send({ text: "something else" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* h.finish(connection, prompt.turn);
      yield* Deferred.succeed(read, "always");
      yield* Fiber.join(continuing);
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      expect((yield* h.session.view).queued).toEqual([]);
    }),
);

it.effect(
  "a cut-off turn doesn't carry on once its conversation closed while the choice was read",
  () =>
    Effect.gen(function* () {
      const read = yield* Deferred.make<ResumeMode>();
      const entered = yield* Deferred.make<void>();
      const h = yield* sessionHarness(
        {},
        {
          ...(yield* cutOffConversation),
          deps: {
            continues: () =>
              Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(read))),
          },
        },
      );
      const continuing = yield* Effect.forkScoped(h.session.continueCutOff());
      yield* Deferred.await(entered);
      yield* h.session.close("Matter quit", "clean");
      yield* Deferred.succeed(read, "always");
      yield* Fiber.join(continuing);
      expect((yield* h.session.view).queued).toEqual([]);
      expect(h.disk.text).not.toContain(CONTINUE_TEXT);
    }),
);

it.effect(
  "a cut-off turn waits for the person under ask, and a disabled quark cuts nothing off",
  () =>
    Effect.gen(function* () {
      const off = yield* sessionHarness(
        {},
        {
          ...(yield* cutOffConversation),
          deps: { continues: () => Effect.succeed("ask" as const) },
        },
      );
      yield* off.session.continueCutOff();
      expect((yield* off.session.view).queued).toEqual([]);
      expect(yield* Queue.size(off.engine.opened)).toBe(0);
      const stopped = yield* sessionHarness();
      yield* stopped.session.send({ text: "long job" });
      const connection = yield* stopped.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({
        kind: "text",
        turn: prompt.turn,
        message: "m",
        delta: "Working on it",
      });
      yield* stopped.whenEntry((entry) => entry.kind === "agent");
      yield* stopped.session.close("Projects stopped");
      expect(stopped.of("turn")[0]).not.toHaveProperty("cutOff");
      const reopened = yield* sessionHarness(
        {},
        {
          saved: stopped.saved(),
          written: stopped.disk.text,
          deps: { continues: () => Effect.succeed("always" as const) },
        },
      );
      yield* reopened.session.continueCutOff();
      expect((yield* reopened.session.view).queued).toEqual([]);
      expect(yield* Queue.size(reopened.engine.opened)).toBe(0);
    }),
);

it.effect(
  "a queued follow-up behind a cut-off turn is held under ask and sent with a cut-off note on Continue",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness();
      yield* first.session.send({ text: "long job" });
      const c1 = yield* first.opened;
      const p1 = yield* Queue.take(c1.prompts);
      yield* c1.emit({ kind: "text", turn: p1.turn, message: "m", delta: "Working" });
      yield* first.whenEntry((e) => e.kind === "agent");
      // Queue a follow-up (FakeConnection has no steer, so it stays queued).
      yield* first.session.send({ text: "also update changelog" });
      yield* first.whenView((v) => v.queued.length === 1);
      yield* first.session.close("Matter quit", "clean");
      const held = yield* sessionHarness(
        {},
        {
          saved: first.saved(),
          written: first.disk.text,
          deps: { continues: () => Effect.succeed("ask" as const) },
        },
      );
      yield* held.session.continueCutOff();
      const view = yield* held.session.view;
      expect(view.cutOffHeld).toBe(p1.turn);
      expect(view.queued.length).toBe(1);
      // Even if open() is called, the queued message stays held until Continue.
      yield* held.session.open();
      const c2 = yield* held.opened;
      expect(yield* Queue.size(c2.prompts)).toBe(0);
      // Pressing Continue releases the queued message with the cut-off context note.
      yield* deliver(held.session, {
        kind: "act",
        act: { op: "continue-cut-off", turn: p1.turn },
      });
      const p2 = yield* Queue.take(c2.prompts);
      expect(textOf(p2)).toContain(CONTINUE_QUEUED_NOTE);
      expect(textOf(p2)).toContain("also update changelog");
      expect((yield* held.session.view).cutOffHeld).toBeUndefined();
    }),
);

it.effect(
  "a queued follow-up behind a cut-off turn auto-resumes with a cut-off note under always",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness();
      yield* first.session.send({ text: "long job" });
      const c1 = yield* first.opened;
      const p1 = yield* Queue.take(c1.prompts);
      yield* c1.emit({ kind: "text", turn: p1.turn, message: "m", delta: "Working" });
      yield* first.whenEntry((e) => e.kind === "agent");
      yield* first.session.send({ text: "also update changelog" });
      yield* first.whenView((v) => v.queued.length === 1);
      yield* first.session.close("Matter quit", "clean");
      const resumed = yield* sessionHarness(
        {},
        {
          saved: first.saved(),
          written: first.disk.text,
          deps: { continues: () => Effect.succeed("always" as const) },
        },
      );
      yield* resumed.session.continueCutOff();
      const c2 = yield* resumed.opened;
      const p2 = yield* Queue.take(c2.prompts);
      expect(textOf(p2)).toContain(CONTINUE_QUEUED_NOTE);
      expect(textOf(p2)).toContain("also update changelog");
    }),
);

it.effect(
  "under ask with an empty queue, a later Matter report stays held until Continue is pressed",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness();
      yield* first.session.send({ text: "long job" });
      const c1 = yield* first.opened;
      const p1 = yield* Queue.take(c1.prompts);
      yield* c1.emit({ kind: "text", turn: p1.turn, message: "m", delta: "Working" });
      yield* first.whenEntry((e) => e.kind === "agent");
      yield* first.session.close("Matter quit", "clean");
      const held = yield* sessionHarness(
        {},
        {
          saved: first.saved(),
          written: first.disk.text,
          deps: { continues: () => Effect.succeed("ask" as const) },
        },
      );
      yield* held.session.continueCutOff();
      expect((yield* held.session.view).cutOffHeld).toBe(p1.turn);
      // A helper report arriving while held must not wake the parent unasked.
      yield* held.session.open();
      const c2 = yield* held.opened;
      yield* held.session.fromMatter({ kind: "matter", id: "r1", text: "Subagent stopped" });
      expect((yield* held.session.view).queued.length).toBe(1);
      expect(yield* Queue.size(c2.prompts)).toBe(0);
      // Pressing Continue releases the held report with the cut-off context note.
      yield* deliver(held.session, {
        kind: "act",
        act: { op: "continue-cut-off", turn: p1.turn },
      });
      const p2 = yield* Queue.take(c2.prompts);
      expect(textOf(p2)).toContain(CONTINUE_QUEUED_NOTE);
      expect(textOf(p2)).toContain("Subagent stopped");
      expect((yield* held.session.view).cutOffHeld).toBeUndefined();
    }),
);
