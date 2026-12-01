import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { EngineSessionGone } from "../src/agent/drivers/engine.ts";
import { deliver } from "../src/agent/quark-sessions.ts";
import { STOP_SETTLE_MS } from "../src/agent/turns.ts";
import { CONTINUE_TEXT, continueId } from "../src/sdk/cut-off.ts";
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
    yield* quit.session.close("Matter quit", true);
    const h = yield* sessionHarness(
      {},
      {
        saved: quit.saved(),
        written: quit.disk.text,
        deps: { continues: () => Effect.succeed(false) },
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
