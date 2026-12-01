import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import { CHECKPOINT_MS } from "../src/agent/engine-session.ts";
import { Transcript } from "../src/home/transcript.ts";
import { sessionHarness, textOf } from "./session-harness.ts";
import { gate } from "./session-port-helpers.ts";

const reopen = (text: string) =>
  Transcript.open({
    read: Stream.suspend(() => Stream.fromIterable([text])),
    append: () => Effect.sync(() => {}),
    truncate: () => Effect.sync(() => {}),
    replace: () => Effect.sync(() => {}),
  });

it.effect(
  "a message that can't be written waits in the queue and goes, in order, once Try again writes",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();
      const c = yield* h.opened;
      h.disk.refusing = true;
      yield* h.session.send({ text: "hello" });
      yield* h.session.send({ text: "again" });
      expect((yield* h.session.view).transcriptProblem).toMatchObject({
        code: "TRANSCRIPT_WRITE_FAILED",
      });
      expect((yield* h.session.view).queued.map((m) => m.text)).toEqual(["hello", "again"]);
      expect(yield* Queue.size(c.prompts)).toBe(0);
      yield* h.session.retryWrites();
      expect((yield* h.session.view).transcriptProblem).toBeDefined();
      h.disk.refusing = false;
      yield* h.session.retryWrites();
      const first = yield* Queue.take(c.prompts);
      expect(textOf(first)).toBe("hello");
      yield* h.finish(c, first.turn);
      expect(textOf(yield* Queue.take(c.prompts))).toBe("again");
    }),
);

it.effect(
  "a reply written whole while a checkpoint writes is never followed by its earlier text",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "first" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "t1",
        report: { title: "Build", status: "in_progress" },
      });
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "t1",
        report: { title: "Build (2 of 3)", status: "in_progress" },
      });
      yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta: "partial" });
      yield* h.whenEntry((e) => e.kind === "agent" && e.text === "partial");
      const writing = yield* gate;
      h.disk.beforeAppend = writing.hold;
      const checkpoint = yield* Effect.forkScoped(TestClock.adjust(CHECKPOINT_MS));
      yield* writing.entered;
      yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta: " done" });
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "t2",
        report: { title: "Test", status: "completed" },
      });
      h.disk.beforeAppend = undefined;
      yield* writing.release;
      yield* Fiber.join(checkpoint);
      yield* h.finish(c, p.turn);
      const reopened = yield* reopen(h.disk.text);
      expect(reopened.list().filter((e) => e.kind === "agent")).toMatchObject([
        { text: "partial done" },
      ]);
    }),
);

it.effect(
  "records a full disk refused are written in order once it takes them, so reopening loses nothing",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "first" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta: "partial" });
      yield* h.whenEntry((e) => e.kind === "agent");
      h.disk.refusing = true;
      yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta: " done" });
      yield* c.emit({ kind: "turn-ended", turn: p.turn, end: { outcome: "completed" } });
      yield* h.whenView((v) => !v.running);
      expect((yield* h.session.view).transcriptProblem).toBeDefined();
      h.disk.refusing = false;
      yield* h.session.retryWrites();
      expect((yield* reopen(h.disk.text)).list()).toMatchObject([
        { kind: "user", text: "first", delivery: { state: "accepted" } },
        { kind: "start" },
        { kind: "agent", text: "partial done" },
        { kind: "turn", outcome: "completed" },
      ]);
    }),
);

it.effect(
  "a failed cut stays visible and keeps every refused record through repeated Try again",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "first" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta: "keep this answer" });
      yield* h.whenEntry((e) => e.kind === "agent");
      h.disk.cutShort = true;
      h.disk.refusingCut = true;
      yield* c.emit({ kind: "turn-ended", turn: p.turn, end: { outcome: "completed" } });
      yield* h.whenView((v) => !v.running);
      expect((yield* h.session.view).transcriptProblem).toMatchObject({
        code: "TRANSCRIPT_TRUNCATE_FAILED",
        report: expect.stringContaining("EACCES"),
      });
      expect((yield* h.session.view).transcriptProblem?.message).not.toContain("EACCES");
      const torn = h.disk.text;
      yield* h.session.retryWrites();
      yield* h.session.retryWrites();
      expect(h.disk.text).toBe(torn);
      h.disk.cutShort = false;
      h.disk.refusingCut = false;
      yield* h.session.retryWrites();
      expect((yield* h.session.view).transcriptProblem).toBeUndefined();
      expect(
        (yield* reopen(h.disk.text)).list().filter((e) => e.kind === "agent" || e.kind === "turn"),
      ).toMatchObject([
        { kind: "agent", text: "keep this answer" },
        { kind: "turn", outcome: "completed" },
      ]);
    }),
);

it.effect(
  "a usage limit whose end could not be written never starts fallback, even after Try again",
  () =>
    Effect.gen(function* () {
      const limits = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness(
        {},
        {
          deps: { limited: ({ turn }) => Queue.offer(limits, turn).pipe(Effect.asVoid) },
        },
      );
      yield* h.session.send({ text: "first" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      h.disk.refusing = true;
      yield* c.emit({
        kind: "turn-ended",
        turn: p.turn,
        end: { outcome: "failed", cause: "usageLimit" },
      });
      yield* h.whenView((view) => !view.running);
      // A lane round trip lets the end handler and its scoped notification finish.
      yield* h.session.retryWrites();
      expect((yield* h.session.view).transcriptProblem).toBeDefined();
      expect((yield* reopen(h.disk.text)).list().some((entry) => entry.kind === "turn")).toBe(
        false,
      );
      expect(yield* Queue.size(limits)).toBe(0);
      h.disk.refusing = false;
      yield* h.session.retryWrites();
      expect((yield* reopen(h.disk.text)).list()).toContainEqual(
        expect.objectContaining({
          kind: "turn",
          id: p.turn,
          outcome: "failed",
          cause: { kind: "usageLimit" },
        }),
      );
      expect(yield* Queue.size(limits)).toBe(0);
    }),
);
