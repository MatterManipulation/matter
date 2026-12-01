import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { sessionHarness, textOf } from "./session-harness.ts";

it.effect("a message is queued until the engine is ready, then streams into the conversation", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.send({ text: "hello" });
    const connection = yield* h.opened;
    const prompt = yield* Queue.take(connection.prompts);
    expect(textOf(prompt)).toBe("hello");
    yield* connection.emit({ kind: "text", turn: prompt.turn, message: "m", delta: "echo: hello" });
    yield* h.finish(connection, prompt.turn);
    expect(h.of("agent").map((entry) => entry.text)).toEqual(["echo: hello"]);
    expect(h.of("user")).toMatchObject([{ text: "hello", delivery: { state: "accepted" } }]);
    expect((yield* h.session.view).queued).toEqual([]);
    expect(h.transcript.list().map((entry) => entry.kind)).toEqual([
      "user",
      "start",
      "agent",
      "turn",
    ]);
  }),
);

it.effect(
  "the person's message is kept once it is written, waiting or on its way, and Stop leaves what waits undelivered",
  () =>
    Effect.gen(function* () {
      let installed = false;
      const h = yield* sessionHarness({}, { deps: { installed: () => installed } });
      yield* h.session.send({ id: "u-1", text: "hello" });
      expect((yield* h.session.view).queued).toMatchObject([{ id: "u-1" }]);
      expect(h.kept).toEqual([{ id: "u-1" }]);
      installed = true;
      yield* h.session.open();
      const connection = yield* h.opened;
      expect(textOf(yield* Queue.take(connection.prompts))).toBe("hello");
      const stopped = yield* sessionHarness({}, { deps: { installed: () => false } });
      yield* stopped.session.send({ id: "u-2", text: "later" });
      yield* stopped.session.stop();
      expect((yield* stopped.session.view).queued).toEqual([]);
      expect(stopped.transcript.list()).toMatchObject([
        { id: "u-2", delivery: { state: "returning" } },
      ]);
    }),
);

it.effect(
  "the person's message while a turn runs is kept at once, and waits in the queue where the engine doesn't take it into the turn",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ id: "u-1", text: "build it" });
      const connection = yield* h.opened;
      const first = yield* Queue.take(connection.prompts);
      yield* h.session.send({ id: "u-2", text: "then this" });
      expect((yield* h.whenView((view) => view.queued.length === 1)).queued).toMatchObject([
        { id: "u-2" },
      ]);
      expect(h.of("user").map((entry) => entry.id)).toEqual(["u-1", "u-2"]);
      expect(h.kept.slice(0, 2)).toEqual([{ id: "u-1" }, { id: "u-2" }]);
      yield* h.finish(connection, first.turn);
      const second = yield* Queue.take(connection.prompts);
      expect(textOf(second)).toBe("then this");
      yield* h.finish(connection, second.turn);
      expect(h.of("turn")).toHaveLength(2);
    }),
);

it.effect(
  "a report of Matter's is written once, however often main sends it, and said to be written",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      const report = {
        kind: "matter" as const,
        id: "matter:t-9",
        text: "Matter: task t-9 finished.",
      };
      yield* h.session.fromMatter(report);
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* h.finish(connection, prompt.turn);
      expect(h.reported).toContain(report.id);
      yield* h.session.fromMatter(report);
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      expect(h.of("matter")).toHaveLength(1);
    }),
);

it.effect(
  "a report sent again while the engine can't run waits once, and runs once when it can",
  () =>
    Effect.gen(function* () {
      let installed = false;
      const h = yield* sessionHarness({}, { deps: { installed: () => installed } });
      const report = {
        kind: "matter" as const,
        id: "matter:t-1",
        text: "Matter: task t-1 finished.",
      };
      yield* h.session.fromMatter(report);
      yield* h.session.fromMatter(report);
      expect((yield* h.session.view).queued.map((message) => message.id)).toEqual([report.id]);
      installed = true;
      yield* h.session.open();
      const connection = yield* h.opened;
      expect(textOf(yield* Queue.take(connection.prompts))).toBe(report.text);
      expect(yield* Queue.size(connection.prompts)).toBe(0);
    }),
);

it.effect("Stop with nothing running drops what the person queued, never Matter's reports", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { deps: { installed: () => false } });
    yield* h.session.fromMatter({
      kind: "matter",
      id: "matter:t-1",
      text: "Matter: task t-1 (Board: x) finished.",
    });
    yield* h.session.send({ text: "later" });
    yield* h.session.stop();
    expect((yield* h.session.view).queued.map((message) => message.kind)).toEqual(["matter"]);
  }),
);

it.effect("Matter's report that can't be written waits, and goes once Try again writes it", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.open();
    const connection = yield* h.opened;
    h.disk.refusing = true;
    yield* h.session.fromMatter({ kind: "matter", id: "matter:t-1", text: "Done" });
    expect((yield* h.session.view).transcriptProblem).toMatchObject({
      code: "TRANSCRIPT_WRITE_FAILED",
    });
    expect(yield* Queue.size(connection.prompts)).toBe(0);
    h.disk.refusing = false;
    yield* h.session.retryWrites();
    expect(textOf(yield* Queue.take(connection.prompts))).toBe("Done");
    expect(h.reported).toContain("matter:t-1");
  }),
);

it.effect(
  "Matter's message the conversation couldn't keep says so once, and the conversation goes on",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();
      const connection = yield* h.opened;
      const report = {
        kind: "matter" as const,
        id: "matter:q-1",
        text: "Done",
        quark: { id: "notes", title: "N".repeat(300) },
      };
      yield* h.session.fromMatter(report);
      expect((yield* h.session.view).queued).toEqual([]);
      expect((yield* h.session.view).transcriptProblem).toBeUndefined();
      expect(h.transcript.list()).toMatchObject([{ kind: "note", tone: "problem" }]);
      expect(h.transcript.list()[0]).not.toMatchObject({
        text: expect.stringContaining("quark.title"),
      });
      expect(h.logs.some((line) => line.includes("quark") && line.includes("title"))).toBe(true);
      expect(h.reported).toContain(report.id);
      yield* h.session.fromMatter(report);
      expect(h.transcript.list()).toHaveLength(1);
      yield* h.session.send({ text: "hello" });
      expect(textOf(yield* Queue.take(connection.prompts))).toBe("hello");
    }),
);

it.effect(
  "Matter's message refused while the disk is full is let go once Try again writes why",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();
      h.disk.refusing = true;
      yield* h.session.fromMatter({
        kind: "matter",
        id: "matter:q-2",
        text: "Done",
        quark: { id: "notes", title: "N".repeat(300) },
      });
      expect((yield* h.session.view).transcriptProblem).toMatchObject({
        code: "TRANSCRIPT_WRITE_FAILED",
      });
      expect(h.reported).toEqual([]);
      h.disk.refusing = false;
      yield* h.session.retryWrites();
      expect(h.transcript.list()).toMatchObject([
        { kind: "note", id: "matter:q-2", tone: "problem" },
      ]);
      expect(h.reported).toEqual(["matter:q-2"]);
    }),
);

it.effect("what the engine did, and Matter's messages to it, are written under the engine", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.fromMatter({
      kind: "matter",
      id: "matter:q-1",
      text: "Field Notes was handed to you",
      quark: { id: "pdf", title: "PDF" },
    });
    const connection = yield* h.opened;
    const prompt = yield* Queue.take(connection.prompts);
    yield* connection.emit({
      kind: "plan",
      turn: prompt.turn,
      steps: [{ content: "Read it", status: "pending" }],
    });
    yield* connection.emit({
      kind: "tool",
      turn: prompt.turn,
      call: "t1",
      report: { title: "Read a.ts", status: "completed" },
    });
    yield* h.finish(connection, prompt.turn);
    expect(
      h.transcript
        .list()
        .filter((entry) => entry.kind !== "turn" && entry.kind !== "start")
        .map((entry) => [entry.kind, "engine" in entry ? entry.engine : undefined]),
    ).toEqual([
      ["matter", "claude"],
      ["plan", "claude"],
      ["tool", "claude"],
    ]);
  }),
);

it.effect("an engine's notice is a line of its own, not words in the agent's reply", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.send({ text: "hi" });
    const connection = yield* h.opened;
    const prompt = yield* Queue.take(connection.prompts);
    yield* connection.emit({
      kind: "notice",
      severity: "warning",
      text: "Fast mode turned off: Disabled by your organization.",
    });
    yield* connection.emit({ kind: "text", turn: prompt.turn, message: "m", delta: "ok" });
    yield* h.finish(connection, prompt.turn);
    expect(h.of("note")).toMatchObject([{ tone: "problem" }]);
    expect(h.of("note")[0]?.text).toContain("Fast mode turned off");
    expect(h.of("note")[0]?.text).toContain("Disabled by your organization.");
    expect(h.of("agent").map((entry) => entry.text)).toEqual(["ok"]);
  }),
);
