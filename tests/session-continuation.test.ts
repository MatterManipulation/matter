import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { CONTINUE_TEXT } from "../src/sdk/cut-off.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const cutOffConversation = Effect.gen(function* () {
  const h = yield* sessionHarness();
  yield* h.session.send({ text: "long job" });
  const connection = yield* h.opened;
  const prompt = yield* Queue.take(connection.prompts);
  yield* connection.emit({ kind: "text", turn: prompt.turn, message: "m", delta: "Working on it" });
  yield* h.whenEntry((entry) => entry.kind === "agent");
  yield* h.session.close("Matter quit", true);
  expect(h.of("turn")).toMatchObject([
    { outcome: "interrupted", reason: "Matter quit", cutOff: true },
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
        { ...before, deps: { continues: () => Effect.succeed(true) } },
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
      const read = yield* Deferred.make<boolean>();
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
      yield* Deferred.succeed(read, true);
      yield* Fiber.join(continuing);
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      expect((yield* h.session.view).queued).toEqual([]);
    }),
);

it.effect(
  "a cut-off turn doesn't carry on once its conversation closed while the choice was read",
  () =>
    Effect.gen(function* () {
      const read = yield* Deferred.make<boolean>();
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
      yield* h.session.close("Matter quit", true);
      yield* Deferred.succeed(read, true);
      yield* Fiber.join(continuing);
      expect((yield* h.session.view).queued).toEqual([]);
      expect(h.disk.text).not.toContain(CONTINUE_TEXT);
    }),
);

it.effect(
  "a cut-off turn waits for the person when they chose so, and a stop of its quark or engine cuts nothing off",
  () =>
    Effect.gen(function* () {
      const off = yield* sessionHarness(
        {},
        { ...(yield* cutOffConversation), deps: { continues: () => Effect.succeed(false) } },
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
          deps: { continues: () => Effect.succeed(true) },
        },
      );
      yield* reopened.session.continueCutOff();
      expect((yield* reopened.session.view).queued).toEqual([]);
      expect(yield* Queue.size(reopened.engine.opened)).toBe(0);
    }),
);

it.effect(
  "what waits in the conversation's queue, the person's and Matter's, outlives a restart and goes in order",
  () =>
    Effect.gen(function* () {
      const before = yield* sessionHarness({}, { installed: false });
      yield* before.session.send({ text: "hello" });
      yield* before.session.fromMatter({
        kind: "matter",
        id: "matter:t-1",
        text: "Task t-1 finished.",
      });
      expect((yield* before.session.view).queued).toMatchObject([
        { text: "hello" },
        { id: "matter:t-1" },
      ]);
      yield* before.session.close("Matter is quitting");
      const after = yield* sessionHarness({}, { saved: before.saved(), written: before.disk.text });
      expect((yield* after.session.view).queued).toMatchObject([
        { text: "hello" },
        { id: "matter:t-1" },
      ]);
      yield* after.session.open();
      const connection = yield* after.opened;
      const first = yield* Queue.take(connection.prompts);
      expect(textOf(first)).toBe("hello");
      yield* after.finish(connection, first.turn);
      const second = yield* Queue.take(connection.prompts);
      expect(textOf(second)).toBe("Task t-1 finished.");
      yield* after.finish(connection, second.turn);
      expect((yield* after.session.view).queued).toEqual([]);
    }),
);

it.effect(
  "quitting mid-turn writes the turn as interrupted, and what waits stays queued for the next start",
  () =>
    Effect.gen(function* () {
      const before = yield* sessionHarness();
      yield* before.session.send({ text: "first" });
      const connection = yield* before.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({
        kind: "text",
        turn: prompt.turn,
        message: "m",
        delta: "Working on it",
      });
      yield* connection.emit({
        kind: "tool",
        turn: prompt.turn,
        call: "t1",
        report: { title: "Build", status: "in_progress" },
      });
      yield* before.whenEntry((entry) => entry.kind === "tool" && entry.status === "in_progress");
      yield* before.session.send({ text: "second" });
      // Its engine doesn't take it into the running turn: it waits in the queue.
      yield* before.whenView((view) => view.queued.length === 1);
      yield* before.session.close("Matter quit");
      expect(before.of("turn")).toMatchObject([{ outcome: "interrupted", reason: "Matter quit" }]);
      expect(before.transcript.list()).toMatchObject([
        { kind: "user", text: "first", delivery: { state: "accepted" } },
        { kind: "start" },
        { kind: "agent", text: "Working on it" },
        { kind: "tool", title: "Build", status: "interrupted" },
        { kind: "user", text: "second", delivery: { state: "queued" } },
        { kind: "turn", outcome: "interrupted" },
      ]);
      const after = yield* sessionHarness({}, { saved: before.saved(), written: before.disk.text });
      expect((yield* after.session.view).queued).toMatchObject([{ text: "second" }]);
      yield* after.session.open();
      const resumed = yield* after.opened;
      expect(textOf(yield* Queue.take(resumed.prompts))).toBe("second");
    }),
);
