import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import type { Steer } from "../src/agent/drivers/engine.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

it.effect(
  "Stop gives back what the engine hadn't read: the person's message to their box, Matter's report to the next turn",
  () =>
    Effect.gen(function* () {
      const steered = yield* Queue.unbounded<Steer>();
      const returned = yield* Deferred.make<{ kind: "not-taken" }>();
      const { session, opened, of, whenEntry } = yield* sessionHarness({
        interrupted: Deferred.succeed(returned, { kind: "not-taken" as const }),
        session: () =>
          Effect.succeed({
            steer: (input) =>
              Effect.gen(function* () {
                if (input.held) yield* input.held;
                yield* Queue.offer(steered, input);
                return yield* Deferred.await(returned);
              }),
          }),
      });
      yield* session.send({ text: "build it" });
      const connection = yield* opened;
      expect(textOf(yield* Queue.take(connection.prompts))).toBe("build it");
      yield* session.send({ id: "u-2", text: "use pnpm" });
      yield* session.fromMatter({ kind: "matter", id: "matter:t-1", text: "Task t-1 finished." });
      expect(textOf(yield* Queue.take(steered))).toBe("use pnpm");
      expect(textOf(yield* Queue.take(steered))).toBe("Task t-1 finished.");
      yield* session.stop();
      expect(textOf(yield* Queue.take(connection.prompts))).toBe("Task t-1 finished.");
      yield* whenEntry(
        (entry) =>
          entry.id === "u-2" && entry.kind === "user" && entry.delivery?.state === "returning",
      );
      expect(of("user").find((entry) => entry.id === "u-2")?.delivery).toEqual({
        state: "returning",
      });
    }),
);

it.effect(
  "a message the engine didn't take waits for the steer still settling before it, and goes once that one does, after the turn has ended",
  () =>
    Effect.gen(function* () {
      const joinFirst = yield* Deferred.make<{ kind: "joined" }>();
      const steered = yield* Queue.unbounded<Steer>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            steer: (input) =>
              Effect.gen(function* () {
                yield* Queue.offer(steered, input);
                return textOf(input) === "first"
                  ? yield* Deferred.await(joinFirst)
                  : { kind: "not-taken" as const };
              }),
          }),
      });
      yield* h.session.send({ text: "build it" });
      const connection = yield* h.opened;
      const first = yield* Queue.take(connection.prompts);
      yield* h.session.send({ text: "first" });
      yield* h.session.send({ text: "second" });
      expect(textOf(yield* Queue.take(steered))).toBe("first");
      expect(textOf(yield* Queue.take(steered))).toBe("second");
      yield* h.finish(connection, first.turn);
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      yield* Deferred.succeed(joinFirst, { kind: "joined" as const });
      expect(textOf(yield* Queue.take(connection.prompts))).toBe("second");
    }),
);

it.effect("Matter's message during a turn is steered into it, as the person's would be", () =>
  Effect.gen(function* () {
    const steered = yield* Queue.unbounded<Steer>();
    const h = yield* sessionHarness({
      session: () =>
        Effect.succeed({
          steer: (input) =>
            Queue.offer(steered, input).pipe(Effect.as({ kind: "joined" as const })),
        }),
    });
    yield* h.session.send({ text: "build it" });
    const connection = yield* h.opened;
    const prompt = yield* Queue.take(connection.prompts);
    yield* h.session.fromMatter({
      kind: "matter",
      id: "m-1",
      text: "Field Notes v2 has 3 new comments",
      quark: { id: "pdf", title: "PDF" },
    });
    const input = yield* Queue.take(steered);
    expect(textOf(input)).toContain("PDF");
    expect(textOf(input)).toContain("Field Notes v2 has 3 new comments");
    expect(input.speaker).toBe("other");
    yield* h.whenEntry((entry) => entry.kind === "matter" && entry.delivery.state === "accepted");
    yield* h.finish(connection, prompt.turn);
    expect(h.of("matter")).toMatchObject([
      {
        id: "m-1",
        quark: { id: "pdf", title: "PDF" },
        delivery: { state: "accepted", steered: true },
      },
    ]);
  }),
);

it.effect(
  "Matter's message to its agent is a turn of its own: at once when idle, after the running one when the engine doesn't take it into the turn",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.fromMatter({ kind: "matter", id: "m-1", text: "First report" });
      const connection = yield* h.opened;
      const first = yield* Queue.take(connection.prompts);
      expect(textOf(first)).toBe("First report");
      expect(first.speaker).toBe("other");
      yield* h.session.fromMatter({ kind: "matter", id: "m-2", text: "Second report" });
      expect((yield* h.whenView((view) => view.queued.length === 1)).queued).toMatchObject([
        { id: "m-2" },
      ]);
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      yield* h.finish(connection, first.turn);
      const second = yield* Queue.take(connection.prompts);
      expect(textOf(second)).toBe("Second report");
      expect(second.speaker).toBe("other");
      yield* h.finish(connection, second.turn);
    }),
);

it.effect(
  "Matter's message goes into the running turn before a command held for after it, its data kept as data",
  () =>
    Effect.gen(function* () {
      const steered = yield* Queue.unbounded<Steer>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            steer: (input) =>
              Queue.offer(steered, input).pipe(Effect.as({ kind: "joined" as const })),
          }),
      });
      yield* h.session.send({ text: "build it" });
      const connection = yield* h.opened;
      const first = yield* Queue.take(connection.prompts);
      yield* h.session.send({ text: "/compact" });
      yield* h.session.fromMatter({ kind: "matter", id: "m-1", text: "Report", data: "Details" });
      const input = yield* Queue.take(steered);
      expect(textOf(input)).toContain("Report");
      expect(textOf(input)).toContain("Details");
      yield* h.whenEntry((entry) => entry.kind === "matter" && entry.delivery.state === "accepted");
      expect(h.of("matter")[0]).toMatchObject({
        text: "Report",
        data: "Details",
        delivery: { state: "accepted", steered: true },
      });
      yield* h.finish(connection, first.turn);
      expect(textOf(yield* Queue.take(connection.prompts))).toBe("/compact");
    }),
);

it.effect(
  "what the engine wouldn't take into its turn waits in the queue again, through a quit, and goes once",
  () =>
    Effect.gen(function* () {
      const refused = yield* Deferred.make<void>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            steer: () =>
              Deferred.succeed(refused, undefined).pipe(Effect.as({ kind: "not-taken" as const })),
          }),
      });
      yield* h.session.send({ text: "first" });
      const connection = yield* h.opened;
      yield* Queue.take(connection.prompts);
      yield* h.session.send({ id: "u2", text: "next" });
      yield* Deferred.await(refused);
      yield* h.whenEntry(
        (entry) => entry.id === "u2" && entry.kind === "user" && entry.delivery.state === "queued",
      );
      yield* h.session.close("Matter quit");
      const after = yield* sessionHarness({}, { saved: h.saved(), written: h.disk.text });
      yield* after.session.open();
      const next = yield* after.opened;
      const prompt = yield* Queue.take(next.prompts);
      expect(textOf(prompt)).toBe("next");
      yield* after.finish(next, prompt.turn);
      expect(yield* Queue.size(next.prompts)).toBe(0);
    }),
);

it.effect("Matter's message while the turn is stopping waits in the queue, outside the turn", () =>
  Effect.gen(function* () {
    const stopped = yield* Deferred.make<void>();
    const h = yield* sessionHarness({
      holdsStop: true,
      interrupted: Deferred.succeed(stopped, undefined),
    });
    yield* h.session.send({ text: "long job" });
    const connection = yield* h.opened;
    const first = yield* Queue.take(connection.prompts);
    yield* h.session.stop();
    yield* Deferred.await(stopped);
    yield* h.session.fromMatter({ kind: "matter", id: "matter:t-2", text: "Task t-2 finished." });
    expect(h.transcript.get("matter:t-2")).toMatchObject({ delivery: { state: "queued" } });
    yield* connection.emit({ kind: "turn-ended", turn: first.turn, end: { outcome: "cancelled" } });
    expect(textOf(yield* Queue.take(connection.prompts))).toBe("Task t-2 finished.");
    expect((yield* h.session.view).queued).toEqual([]);
  }),
);

it.effect(
  "Stop while a follow-up is still being written gives it back to the person's box, never to the next turn",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        holdsStop: true,
        session: () => Effect.succeed({ steer: () => Effect.succeed({ kind: "not-taken" }) }),
      });
      yield* h.session.send({ text: "build it" });
      const connection = yield* h.opened;
      const first = yield* Queue.take(connection.prompts);
      const entered = yield* Queue.unbounded<void>();
      const written = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(() => written.resolve()));
      h.disk.beforeAppend = async (text) => {
        if (!text.includes('"id":"u-2"') || !text.includes('"steered":true')) return;
        Queue.offerUnsafe(entered, undefined);
        await written.promise;
      };
      const sending = yield* Effect.forkScoped(h.session.send({ id: "u-2", text: "use pnpm" }));
      yield* Queue.take(entered);
      const stopping = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
      written.resolve();
      yield* Fiber.join(sending);
      yield* Fiber.join(stopping);
      yield* connection.emit({
        kind: "turn-ended",
        turn: first.turn,
        end: { outcome: "cancelled" },
      });
      yield* h.whenEntry((entry) => entry.kind === "turn");
      expect(h.transcript.get("u-2")).toMatchObject({ delivery: { state: "returning" } });
      expect(yield* Queue.size(connection.prompts)).toBe(0);
    }),
);
