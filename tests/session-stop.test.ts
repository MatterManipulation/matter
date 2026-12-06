import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { EngineRefused, type Prompt } from "../src/agent/drivers/engine.ts";
import { STOP_SETTLE_MS } from "../src/agent/turns.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const gate = Effect.gen(function* () {
  const entered = yield* Queue.unbounded<void>();
  const done = Promise.withResolvers<void>();
  const release = Effect.sync(() => done.resolve());
  yield* Effect.addFinalizer(() => release);
  return {
    entered: Queue.take(entered),
    release,
    hold: async () => {
      Queue.offerUnsafe(entered, undefined);
      await done.promise;
    },
  };
});

it.effect(
  "Stop while a turn's start is still being written gives its message back once that start is written, and no turn ends",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      yield* h.session.send({ id: "u-1", text: "hello" });
      yield* h.setup.installEngine();
      const writing = yield* gate;
      h.disk.beforeAppend = (text) =>
        text.includes('"state":"sending"') ? writing.hold() : Promise.resolve();
      const opening = yield* Effect.forkScoped(h.session.open());
      yield* writing.entered;
      const stopped = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
      yield* writing.release;
      yield* Fiber.join(opening);
      yield* Fiber.join(stopped);
      yield* h.whenEntry(
        (entry) =>
          entry.id === "u-1" && entry.kind === "user" && entry.delivery.state === "returning",
      );
      expect(h.of("turn")).toEqual([]);
      const states = h.disk.text
        .split("\n")
        .filter((line) => line.includes('"id":"u-1"'))
        .map((line) => JSON.parse(line).delivery.state);
      expect(states).toEqual(["queued", "sending", "returning"]);
    }),
);

it.effect(
  "Stops and a message between them run in the order they came: each Stop takes back what waits then, and nothing starts as the engine comes up",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      yield* h.session.send({ id: "u-1", text: "first waiting" });
      yield* h.session.send({ id: "u-2", text: "second waiting" });
      const first = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
      const incoming = yield* Effect.forkScoped(
        h.session.send({ id: "u-3", text: "arrived between Stops" }),
        { startImmediately: true },
      );
      const last = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
      yield* h.setup.installEngine();
      yield* Effect.all(
        [Fiber.join(first), Fiber.join(incoming), Fiber.join(last), h.session.open()],
        { concurrency: 4 },
      );
      const deliveries = h.disk.text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .flatMap((entry) =>
          entry.kind === "user" && entry.id === "u-3" ? [entry.delivery.state] : [],
        );
      expect(deliveries).toEqual(["queued", "returning"]);
      const connection = yield* h.opened;
      expect(yield* Queue.size(connection.prompts)).toBe(0);
    }),
);

it.effect(
  "Stop while a message is being taken for a turn keeps it from going, as it would one still waiting",
  () =>
    Effect.gen(function* () {
      const written = `${[
        {
          kind: "user",
          id: "u0",
          at: 1,
          text: "Plan a trip",
          delivery: { state: "accepted", turn: "t0" },
        },
        { kind: "agent", id: "a0", at: 2, text: "Lisbon.", engine: "codex", turn: "t0" },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`;
      const h = yield* sessionHarness({}, { access: null, written });
      yield* h.session.send({ id: "u1", text: "go" });
      yield* h.whenView((view) => view.connection.state === "needsAccess");
      const writing = yield* gate;
      h.disk.beforeAppend = writing.hold;
      h.choose("own");
      const opening = yield* Effect.forkScoped(h.session.open());
      yield* writing.entered;
      const stopping = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
      yield* writing.release;
      yield* Fiber.join(opening);
      yield* Fiber.join(stopping);
      const connection = yield* h.opened;
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      expect(h.transcript.get("u1")).toMatchObject({ delivery: { state: "returning" } });
    }),
);

it.effect(
  "Stop while the engine takes its time to start the turn gives the message back once, leaves nothing running, and the next message starts at once",
  () =>
    Effect.gen(function* () {
      // An engine that starts a turn only when the test lets it, and takes back
      // a prompt not yet started when asked to stop (`DriverSession.prompt`).
      const asked = yield* Queue.unbounded<Deferred.Deferred<boolean>>();
      const began = yield* Queue.unbounded<Prompt>();
      const h = yield* sessionHarness({
        session: (connection) =>
          Effect.gen(function* () {
            const waiting = yield* Ref.make<Deferred.Deferred<boolean> | undefined>(undefined);
            return {
              prompt: (input) =>
                Effect.gen(function* () {
                  const go = yield* Deferred.make<boolean>();
                  yield* Ref.set(waiting, go);
                  yield* Queue.offer(asked, go);
                  if (!(yield* Deferred.await(go)))
                    return yield* new EngineRefused({ message: "Stopped before it started" });
                  yield* connection.emit({ kind: "turn-started", turn: input.turn });
                  yield* Queue.offer(began, input);
                }),
              interrupt: Effect.gen(function* () {
                const go = yield* Ref.get(waiting);
                if (go && !(yield* Deferred.isDone(go))) yield* Deferred.succeed(go, false);
              }),
            };
          }),
      });
      yield* h.session.send({ id: "u-1", text: "write an essay" });
      const connection = yield* h.opened;
      yield* Queue.take(asked);
      yield* h.session.stop();
      yield* h.whenEntry(
        (entry) =>
          entry.id === "u-1" && entry.kind === "user" && entry.delivery.state === "returning",
      );
      yield* h.whenView((view) => !view.running);
      expect(h.of("turn")).toEqual([]);
      const states = h.disk.text
        .split("\n")
        .filter((line) => line.includes('"id":"u-1"'))
        .map((line) => JSON.parse(line).delivery.state);
      expect(states.filter((state) => state === "returning")).toHaveLength(1);
      // The next message goes to the engine at once, nothing held before it.
      yield* h.session.send({ id: "u-2", text: "something else" });
      const next = yield* Queue.take(asked);
      yield* Deferred.succeed(next, true);
      const prompt = yield* Queue.take(began);
      expect(textOf(prompt)).toBe("something else");
      yield* h.finish(connection, prompt.turn);
    }),
);

it.effect("a stopped turn reads as stopping until its end is written", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.send({ text: "long job" });
    const connection = yield* h.opened;
    yield* Queue.take(connection.prompts);
    const writing = yield* gate;
    h.disk.beforeAppend = (text) =>
      text.includes('"kind":"turn"') ? writing.hold() : Promise.resolve();
    const stopped = yield* Effect.forkScoped(h.session.stop(), { startImmediately: true });
    yield* writing.entered;
    expect(yield* h.session.view).toMatchObject({ running: true, stopping: true });
    yield* writing.release;
    yield* Fiber.join(stopped);
    yield* h.whenEntry((entry) => entry.kind === "turn");
    expect(yield* h.session.view).toMatchObject({ running: false });
    expect((yield* h.session.view).stopping).toBeUndefined();
  }),
);

it.effect(
  "Stop that outwaits an unstarted subagent notice drops it so the restarted engine begins no new turn",
  () =>
    Effect.gen(function* () {
      const asked = yield* Queue.unbounded<void>();
      let openings = 0;
      const h = yield* sessionHarness({
        session: () =>
          Effect.sync(() => {
            openings += 1;
            if (openings > 1) return {};
            // First connection never acknowledges the prompt and ignores interrupt,
            // so Stop hits STOP_SETTLE_MS, kills it, and opens a replacement.
            return {
              prompt: () => Queue.offer(asked, undefined).pipe(Effect.andThen(Effect.never)),
              interrupt: Effect.void,
            };
          }),
      });
      yield* h.session.fromMatter({
        kind: "matter",
        id: "helper:h1:t1",
        report: "tool:s:sa1",
        text: 'Couldn\'t confirm that the subagent "Review" took the work',
        ended: { state: "failed", line: "Couldn't confirm it took the work" },
      });
      yield* h.opened;
      yield* Queue.take(asked);
      yield* h.session.stop();
      yield* TestClock.adjust(STOP_SETTLE_MS);
      const restarted = yield* h.opened;
      yield* h.whenView((view) => view.connection.state === "ready");
      yield* h.session.rest();
      expect((yield* h.session.view).running).toBe(false);
      expect(h.transcript.get("helper:h1:t1")).toMatchObject({
        kind: "matter",
        delivery: { state: "dropped" },
      });
      expect(yield* Queue.size(restarted.prompts)).toBe(0);
      expect(h.of("start")).toEqual([]);
    }),
);
