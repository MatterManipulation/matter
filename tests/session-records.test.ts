import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { EngineRefused, EngineSessionGone } from "../src/agent/drivers/engine.ts";
import { publicState } from "../src/agent/public-agent.ts";
import { Transcript } from "../src/home/transcript.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const written = `${[
  {
    kind: "user",
    id: "u1",
    at: 1,
    text: "Plan a trip",
    delivery: { state: "accepted", turn: "t1" },
  },
  { kind: "agent", id: "a1", at: 1, turn: null, text: "Lisbon.", engine: "claude" },
]
  .map((entry) => JSON.stringify(entry))
  .join("\n")}\n`;

it.effect(
  "reattaching resumes the saved session; one the engine refuses starts fresh and catches up",
  () =>
    Effect.gen(function* () {
      const resumed = yield* sessionHarness(
        {},
        { saved: { origin: { kind: "resume", session: "old" }, seen: null } },
      );
      yield* resumed.session.open();
      expect((yield* resumed.opened).start).toMatchObject({ resume: "old" });
      expect(resumed.of("note")).toEqual([]);
      const fresh = yield* sessionHarness(
        {
          session: (connection) =>
            "resume" in connection.start
              ? Effect.fail(new EngineSessionGone({ message: "It no longer has that session" }))
              : Effect.succeed({}),
        },
        { saved: { origin: { kind: "resume", session: "old" }, seen: "a1" }, written },
      );
      yield* fresh.session.open();
      yield* fresh.opened;
      const connection = yield* fresh.opened;
      expect(connection.start).not.toHaveProperty("resume");
      expect(fresh.of("note")).toMatchObject([{ tone: "info" }]);
      yield* fresh.session.send({ text: "Book it" });
      const prompt = yield* Queue.take(connection.prompts);
      expect(textOf(prompt)).toContain("[Claude]: Lisbon.");
      yield* fresh.finish(connection, prompt.turn);
      expect(fresh.saved().origin).toEqual({ kind: "resume", session: "fake-1" });
    }),
);

it.effect(
  "a session never sent a prompt isn't taken up again, and one that had read none of the conversation starts anew without a word",
  () =>
    Effect.gen(function* () {
      const idle = yield* sessionHarness({}, { written });
      yield* idle.session.open();
      yield* idle.session.close("Matter quit");
      const again = yield* sessionHarness({}, { saved: idle.saved(), written });
      yield* again.session.open();
      expect((yield* again.opened).start).not.toHaveProperty("resume");
      const unread = yield* sessionHarness(
        {
          session: (connection) =>
            "resume" in connection.start
              ? Effect.fail(new EngineSessionGone({ message: "It no longer has that session" }))
              : Effect.succeed({}),
        },
        { saved: { origin: { kind: "resume", session: "old" }, seen: null }, written },
      );
      yield* unread.session.open();
      yield* unread.opened;
      const connection = yield* unread.opened;
      expect(unread.of("note")).toEqual([]);
      yield* unread.session.send({ text: "Book it" });
      const prompt = yield* Queue.take(connection.prompts);
      expect(textOf(prompt)).toContain("Lisbon.");
      expect(textOf(prompt).endsWith("Book it")).toBe(true);
    }),
);

it.effect(
  "a record Matter couldn't read back isn't written, says so apart from a full disk, and Try again goes on without it",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "look" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({
        kind: "tool",
        turn: prompt.turn,
        call: "c".repeat(300),
        report: { title: "Read", status: "completed" },
      });
      yield* connection.emit({ kind: "text", turn: prompt.turn, message: "m", delta: "Read it." });
      yield* h.finish(connection, prompt.turn);
      expect((yield* h.session.view).transcriptProblem).toMatchObject({
        code: "TRANSCRIPT_RECORD_INVALID",
      });
      expect(h.of("tool")).toEqual([]);
      const reopened = yield* Transcript.open({
        read: Stream.suspend(() => Stream.fromIterable([h.disk.text])),
        append: () => Effect.sync(() => {}),
        truncate: () => Effect.sync(() => {}),
        replace: () => Effect.sync(() => {}),
      });
      expect(reopened.list().map((entry) => entry.kind)).toEqual([
        "user",
        "start",
        "agent",
        "turn",
      ]);
      yield* h.session.retryWrites();
      expect((yield* h.session.view).transcriptProblem).toBeUndefined();
    }),
);

it.effect(
  "a message its engine refuses says why on itself, ends no turn, and the next one goes",
  () =>
    Effect.gen(function* () {
      const refused = yield* Queue.unbounded<import("../src/agent/drivers/engine.ts").Prompt>();
      const h = yield* sessionHarness(
        {
          session: () =>
            Effect.succeed({
              prompt: (prompt) =>
                Effect.gen(function* () {
                  // The test drives both acceptance and refusal through the contract.
                  yield* Queue.offer(refused, prompt);
                  if (textOf(prompt) === "first")
                    return yield* Effect.fail(
                      new EngineRefused({ message: 'It can\'t run "first"' }),
                    );
                }),
            }),
        },
        { installed: false },
      );
      yield* h.session.send({ id: "u-1", text: "first" });
      yield* h.session.send({ id: "u-2", text: "second" });
      yield* h.setup.installEngine();
      yield* h.session.open();
      const connection = yield* h.opened;
      expect(textOf(yield* Queue.take(refused))).toBe("first");
      yield* h.whenEntry(
        (entry) =>
          entry.id === "u-1" && entry.kind === "user" && entry.delivery.state === "rejected",
      );
      // The second prompt is already queued by the runtime after that refusal.
      const second = yield* Queue.take(refused);
      expect(textOf(second)).toBe("second");
      const turn = second.turn;
      yield* connection.emit({ kind: "turn-started", turn });
      yield* h.finish(connection, turn);
      expect(h.of("user")).toMatchObject([
        { id: "u-1", delivery: { state: "rejected", reason: 'It can\'t run "first"' } },
        { id: "u-2", delivery: { state: "accepted" } },
      ]);
      expect(h.of("start").map((entry) => entry.turn)).toEqual(
        h.of("turn").map((entry) => entry.id),
      );
    }),
);

it.effect(
  "a session ID that couldn't be saved as its first prompt went is saved with the next, keeping how far a turn's end said it read",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();
      const connection = yield* h.opened;
      h.disk.refusingSessionId = true;
      yield* h.session.send({ text: "one" });
      const first = yield* Queue.take(connection.prompts);
      yield* h.finish(connection, first.turn);
      // A turn's end saves its read mark asynchronously, acknowledged by the journal.
      yield* h.whenSaved((file) => file.seen === first.turn);
      expect(h.saved().origin).toEqual({ kind: "fresh" });
      h.disk.refusingSessionId = false;
      yield* h.session.send({ text: "two" });
      const second = yield* Queue.take(connection.prompts);
      expect(h.saved().origin).toEqual({ kind: "resume", session: "fake-1" });
      expect(h.saved().seen).toBe(first.turn);
      yield* h.finish(connection, second.turn);
    }),
);

it.effect("a session carries the time work began through streaming, waits, and the next turn", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { access: "asks" });
    expect(publicState(yield* h.session.view, false).folder).toBe("/tmp");
    yield* h.session.send({ text: "Plan the garden" });
    const c = yield* h.opened;
    const prompt = yield* Queue.take(c.prompts);
    const since = yield* Clock.currentTimeMillis;
    expect((yield* h.session.view).activity).toEqual({ state: "working", since });
    yield* TestClock.adjust(180_000);
    yield* c.emit({ kind: "text", turn: prompt.turn, message: "reply", delta: "Reading" });
    yield* h.whenEntry((entry) => entry.kind === "agent");
    expect((yield* h.session.view).activity).toEqual({ state: "working", since });
    const ask = yield* c.host
      .approve({
        id: "approval",
        title: "Write the plan",
        options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
      })
      .pipe(Effect.forkScoped);
    const waiting = yield* h.whenView((view) => view.approvals.length > 0);
    expect(waiting.activity).toEqual({ state: "approval", since: waiting.approvals[0]?.askedAt });
    const approval = waiting.approvals[0];
    if (!approval) throw new Error("Approval missing");
    yield* h.session.answer(approval.id, "allow");
    yield* Fiber.join(ask);
    expect((yield* h.session.view).activity).toEqual({ state: "working", since });
    yield* h.finish(c, prompt.turn);
    expect((yield* h.whenView((view) => !view.running)).activity).toBeUndefined();
    yield* h.session.send({ text: "Next" });
    yield* Queue.take(c.prompts);
    expect((yield* h.session.view).activity).toEqual({ state: "working", since: since + 180_000 });
  }),
);

it.effect("a failed turn needs the person from its recorded end, also after loading it again", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.send({ text: "Go" });
    const c = yield* h.opened;
    const prompt = yield* Queue.take(c.prompts);
    yield* c.emit({
      kind: "turn-ended",
      turn: prompt.turn,
      end: { outcome: "failed", said: "Service unavailable" },
    });
    const ended = yield* h.whenEntry((entry) => entry.kind === "turn");
    const view = yield* h.whenView((view) => !view.running);
    expect(view.activity).toEqual({ state: "failed", since: ended.at });
    const reopened = yield* sessionHarness({}, { written: h.disk.text });
    expect((yield* reopened.session.view).activity).toEqual({ state: "failed", since: ended.at });
    yield* h.session.close("The agent was deleted");
    expect((yield* h.session.view).activity).toBeUndefined();
  }),
);

it.effect(
  "structured background work stands waiting, with an activity time, and leaves when it ends",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();
      const c = yield* h.opened;
      yield* h.whenView((view) => view.connection.state === "ready");
      yield* c.emit({ kind: "background", running: true });
      const view = yield* h.whenView((view) => view.background === true);
      // Its turn does nothing: it waits on the work it sent off.
      expect(view.activity).toEqual({ state: "waiting", since: yield* Clock.currentTimeMillis });
      yield* c.emit({ kind: "background", running: false });
      expect((yield* h.whenView((view) => !view.background)).activity).toBeUndefined();
    }),
);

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
