import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { comparePlaces } from "../src/sdk/queue-places.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

it.effect(
  "a schedule arriving during a turn waits for an answer of its own; the person's message and Matter's report may steer",
  () =>
    Effect.gen(function* () {
      const steers = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            steer: (p) =>
              Queue.offer(steers, textOf(p)).pipe(Effect.as({ kind: "joined" as const })),
          }),
      });
      yield* h.session.send({ text: "build it" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* h.session.send({ text: "use pnpm" });
      expect(yield* Queue.take(steers)).toBe("use pnpm");
      yield* h.session.fromMatter({ kind: "matter", id: "matter:t-1", text: "Task t-1 finished." });
      expect(yield* Queue.take(steers)).toBe("Task t-1 finished.");
      yield* h.session.scheduled({
        text: "What's on today?",
        schedule: { id: "s-1", occurrence: "s-1@1" },
      });
      expect(yield* Queue.size(steers)).toBe(0);
      expect((yield* h.session.view).queued.map((message) => message.id)).toEqual(["s-1@1"]);
      yield* h.finish(c, p.turn);
      const scheduled = yield* Queue.take(c.prompts);
      expect(textOf(scheduled)).toContain("What's on today?");
      expect(scheduled.turn).not.toBe(p.turn);
      yield* h.finish(c, scheduled.turn);
      expect((yield* h.session.view).queued).toEqual([]);
      expect([...h.of("user"), ...h.of("matter")].map((e) => e.delivery)).toEqual([
        { state: "accepted", turn: p.turn },
        { state: "accepted", turn: p.turn, steered: true },
        { state: "accepted", turn: scheduled.turn },
        { state: "accepted", turn: p.turn, steered: true },
      ]);
    }),
);
it.effect(
  "Stop gives back what of the person's waits, a command too, and what came for them starts the next turn",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "build it" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      yield* h.session.send({ id: "u-2", text: "then this" });
      yield* h.session.send({ id: "u-3", text: "/compact" });
      yield* h.session.fromMatter({ kind: "matter", id: "matter:t-1", text: "Task t-1 finished." });
      yield* h.session.stop();
      expect(textOf(yield* Queue.take(c.prompts))).toBe("Task t-1 finished.");
      expect(
        h
          .of("user")
          .filter((e) => ["u-2", "u-3"].includes(e.id))
          .map((e) => e.delivery),
      ).toEqual([{ state: "returning" }, { state: "returning" }]);
    }),
);
it.effect(
  "the first box to take back what Stop gave back has its words, and only it: another, or one asking again, is refused",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      yield* h.session.send({ id: "u-1", text: "later" });
      yield* h.session.stop();
      const results = yield* Effect.all(
        [
          h.session.takeBack("u-1").pipe(Effect.result),
          h.session.takeBack("u-1").pipe(Effect.result),
        ],
        { concurrency: 2 },
      );
      expect(results).toMatchObject([
        { _tag: "Success" },
        { _tag: "Failure", failure: { code: "MESSAGE_NOT_RETURNING" } },
      ]);
      expect(h.of("user")[0]?.delivery).toEqual({ state: "dropped" });
      expect(yield* h.session.takeBack("u-1").pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { code: "MESSAGE_NOT_RETURNING" },
      });
    }),
);
it.effect(
  "a box copies back one of the person's messages whole, which stays as it was; nothing else is theirs to copy",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      yield* h.session.send({ id: "u-1", text: "later" });
      const before = h.of("user")[0];
      expect(yield* h.session.copyBack("u-1")).toEqual({ text: "later" });
      expect(h.of("user")[0]).toEqual(before);
      yield* h.session.fromMatter({ kind: "matter", id: "matter:t-1", text: "Task t-1 finished." });
      for (const id of ["matter:t-1", "nowhere"])
        expect(yield* h.session.copyBack(id).pipe(Effect.result)).toMatchObject({
          _tag: "Failure",
          failure: { code: "MESSAGE_NOT_FOUND" },
        });
    }),
);
it.effect(
  "a message the engine doesn't take into its turn waits for a turn of its own, which it starts",
  () =>
    Effect.gen(function* () {
      for (const steering of [false, true]) {
        const h = yield* sessionHarness({
          session: () =>
            Effect.succeed(
              steering ? { steer: () => Effect.succeed({ kind: "not-taken" as const }) } : {},
            ),
        });
        yield* h.session.send({ text: "build it" });
        const c = yield* h.opened;
        const p = yield* Queue.take(c.prompts);
        yield* h.session.send({ id: "a", text: "first" });
        yield* h.session.send({ id: "b", text: "second" });
        const v = yield* h.whenView((v) => v.queued.length === 2);
        const [first, second] = v.queued.map((m) => m.delivery.position);
        expect(first && second && comparePlaces(first, second)).toBeLessThan(0);
        yield* h.finish(c, p.turn);
        const a = yield* Queue.take(c.prompts);
        expect(textOf(a)).toBe("first");
        yield* h.finish(c, a.turn);
        const b = yield* Queue.take(c.prompts);
        expect(textOf(b)).toBe("second");
        yield* h.finish(c, b.turn);
        expect(h.of("turn")).toHaveLength(3);
      }
    }),
);
it.effect(
  "a schedule's run the conversation can't write is refused, and the next lands once Try again writes",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      h.disk.refusing = true;
      const run = { text: "Check in", schedule: { id: "s-2", occurrence: "s-2@1" } };
      expect(yield* h.session.scheduled(run).pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { code: "SCHEDULE_RUN_UNWRITTEN" },
      });
      h.disk.refusing = false;
      yield* h.session.retryWrites();
      expect(h.transcript.get("s-2@1")).toBeUndefined();
      yield* h.session.scheduled({ ...run, schedule: { id: "s-2", occurrence: "s-2@2" } });
      expect(h.transcript.get("s-2@2")).toBeDefined();
      expect(h.transcript.get("s-2@1")).toBeUndefined();
    }),
);
it.effect(
  "Send now stops the turn and its tool, and the person's message the engine held starts the next turn as the same record, with nothing of Matter's; one it took at once never waits",
  () =>
    Effect.gen(function* () {
      for (const joined of [false, true]) {
        const stopped = yield* Deferred.make<void>();
        const h = yield* sessionHarness({
          interrupted: Deferred.succeed(stopped, undefined).pipe(Effect.asVoid),
          session: () =>
            Effect.succeed({
              steer: (p) =>
                Effect.gen(function* () {
                  if (!joined && p.held) {
                    yield* p.held;
                    yield* Deferred.await(stopped);
                  }
                  return { kind: "joined" as const };
                }),
            }),
        });
        yield* h.session.send({ text: "run the tests" });
        const c = yield* h.opened;
        const p = yield* Queue.take(c.prompts);
        yield* c.emit({
          kind: "tool",
          turn: p.turn,
          call: "t1",
          report: {
            title: "npm test",
            status: "in_progress",
            toolKind: "execute",
            output: "ok 1 - parses\n",
          },
        });
        yield* h.whenEntry((e) => e.kind === "tool");
        yield* h.session.send({ id: "steered", text: "skip the slow ones" });
        if (joined) {
          yield* h.whenEntry(
            (e) => e.id === "steered" && e.kind === "user" && e.delivery.state === "accepted",
          );
          expect((yield* h.session.view).sendNow ?? []).toEqual([]);
          continue;
        }
        yield* h.whenView((v) => v.sendNow?.includes("steered") === true);
        yield* h.session.sendNow(["steered"]);
        const next = yield* Queue.take(c.prompts);
        expect(textOf(next)).toBe("skip the slow ones");
        yield* h.finish(c, next.turn);
        expect(h.of("turn")[0]?.outcome).toBe("cancelled");
        expect(h.of("tool")[0]?.status).toBe("cancelled");
        expect(h.of("user")[1]).toMatchObject({
          id: "steered",
          delivery: { state: "accepted", turn: next.turn },
        });
        expect(h.of("matter")).toEqual([]);
      }
    }),
);
it.effect(
  "a press after the agent went on from the message still stops the turn, and sends nothing again",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            steer: (p) =>
              p.held
                ? p.held.pipe(Effect.andThen(Effect.never))
                : Effect.succeed({ kind: "joined" as const }),
          }),
      });
      yield* h.session.send({ text: "run the tests" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "t1",
        report: { title: "npm test", status: "in_progress" },
      });
      yield* h.whenEntry((e) => e.kind === "tool");
      yield* h.session.send({ id: "steered", text: "skip the slow ones" });
      yield* h.whenView((v) => v.sendNow?.includes("steered") === true);
      yield* c.emit({ kind: "tool", turn: p.turn, call: "t1", report: { status: "completed" } });
      yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta: "Done" });
      yield* h.whenView((v) => v.sendNow?.length === 0);
      yield* h.session.sendNow(["steered"]);
      yield* h.whenEntry((e) => e.kind === "turn");
      expect(h.of("turn")[0]?.outcome).toBe("cancelled");
      expect(yield* Queue.size(c.prompts)).toBe(0);
    }),
);
it.effect(
  "a steered message waits until a call has ended and the agent goes on: what it writes before then is its answer from before",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            steer: (p) =>
              p.held
                ? p.held.pipe(Effect.andThen(Effect.never))
                : Effect.succeed({ kind: "joined" as const }),
          }),
      });
      yield* h.session.send({ text: "run the tests" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta: "Let me look" });
      yield* h.whenEntry((e) => e.kind === "agent");
      yield* h.session.send({ id: "steered", text: "skip the slow ones" });
      yield* h.whenView((v) => v.sendNow?.includes("steered") === true);
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "t1",
        report: { title: "npm test", status: "in_progress" },
      });
      yield* h.whenEntry((e) => e.kind === "tool");
      expect((yield* h.session.view).sendNow).toEqual(["steered"]);
      yield* c.emit({ kind: "tool", turn: p.turn, call: "t1", report: { status: "completed" } });
      yield* c.emit({ kind: "text", turn: p.turn, message: "m2", delta: "Skipping the slow ones" });
      yield* h.finish(c, p.turn);
      expect((yield* h.session.view).sendNow).toEqual([]);
    }),
);

it.effect(
  "two messages steered into a turn that both come back not taken wait in the order they were sent",
  () =>
    Effect.gen(function* () {
      const firstHeld = yield* Deferred.make<void>();
      const asked = yield* Queue.unbounded<string>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            steer: (p) =>
              Effect.gen(function* () {
                const text = textOf(p);
                yield* Queue.offer(asked, text);
                // The first waits on the engine; the second comes back at once.
                if (text === "first") yield* Deferred.await(firstHeld);
                return { kind: "not-taken" as const };
              }),
          }),
      });
      yield* h.session.send({ text: "go" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* h.session.send({ text: "first" });
      expect(yield* Queue.take(asked)).toBe("first");
      yield* h.session.send({ text: "second" });
      expect(yield* Queue.take(asked)).toBe("second");
      yield* h.whenView((v) => v.queued.length === 1);
      yield* Deferred.succeed(firstHeld, undefined);
      yield* h.whenView((v) => v.queued.length === 2);
      expect((yield* h.session.view).queued.map((m) => m.text)).toEqual(["first", "second"]);
      yield* h.finish(c, p.turn);
      expect(textOf(yield* Queue.take(c.prompts))).toBe("first");
    }),
);
