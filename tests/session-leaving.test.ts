import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { sessionHarness, textOf } from "./session-harness.ts";
import { agentEntry, gate, userEntry, writtenOf } from "./session-port-helpers.ts";

it.effect(
  "another engine chosen: this one's turn is interrupted, its connection ends, and nothing reconnects",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "long job" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      yield* h.session.leave();
      expect(h.of("turn")).toMatchObject([{ outcome: "interrupted" }]);
      expect(yield* Deferred.isDone(c.released)).toBe(true);
      expect((yield* h.session.view).connection).toEqual({ state: "stopped" });
      yield* h.session.reconnect();
      expect(yield* Queue.size(h.engine.opened)).toBe(0);
    }),
);

it.effect(
  "what waits in the queue goes to the engine chosen, and choosing the first again doesn't send it twice",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness({}, { installed: false });
      yield* first.session.fromMatter({
        kind: "matter",
        id: "matter:t-1",
        text: "Task t-1 finished.",
      });
      yield* first.session.send({ text: "and this" });
      yield* first.session.leave();
      const chosen = yield* sessionHarness({}, { written: first.disk.text });
      expect((yield* chosen.session.view).queued).toMatchObject([
        { id: "matter:t-1" },
        { text: "and this" },
      ]);
      yield* chosen.session.open();
      const c = yield* chosen.opened;
      const p = yield* Queue.take(c.prompts);
      expect(textOf(p)).toBe("Task t-1 finished.");
      yield* chosen.finish(c, p.turn);
      const next = yield* Queue.take(c.prompts);
      expect(textOf(next)).toBe("and this");
      yield* chosen.finish(c, next.turn);
      const again = yield* sessionHarness({}, { saved: first.saved(), written: chosen.disk.text });
      expect((yield* again.session.view).queued).toEqual([]);
    }),
);

it.effect(
  "a message still being written as its engine is left lands before it closes, and goes on the engine chosen",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness({}, { installed: false });
      const writing = yield* gate;
      first.disk.beforeAppend = writing.hold;
      const sending = yield* Effect.forkScoped(first.session.send({ id: "u-1", text: "hello" }));
      yield* writing.entered;
      const leaving = yield* Effect.forkScoped(first.session.leave(), { startImmediately: true });
      first.disk.beforeAppend = undefined;
      yield* writing.release;
      yield* Fiber.join(sending);
      yield* Fiber.join(leaving);
      const chosen = yield* sessionHarness({}, { written: first.disk.text });
      yield* chosen.session.open();
      expect(textOf(yield* Queue.take((yield* chosen.opened).prompts))).toBe("hello");
    }),
);

it.effect(
  "the person's message that couldn't be saved goes back to the window when another engine is chosen",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { installed: false });
      h.disk.refusing = true;
      yield* h.session.send({ id: "u-1", text: "hello" });
      expect(h.kept).toEqual([]);
      yield* h.session.leave();
      expect(h.kept).toEqual([{ id: "u-1", problem: expect.any(String) }]);
    }),
);

it.effect(
  "an engine left marks what it read at what stays in place, never at a message still waiting",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        {
          installed: false,
          written: writtenOf(
            userEntry("u1", "Plan a trip"),
            { kind: "start", id: "start-u1", at: 1, turn: "turn-u1", engine: "claude" },
            agentEntry("a1", "Lisbon.", "claude"),
          ),
        },
      );
      yield* h.session.send({ text: "and back?" });
      yield* h.session.leave();
      expect(h.saved().seen).toBe("turn-u1");
    }),
);

it.effect(
  "a line marks where another engine took the conversation up: at its first work, not as it was chosen",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {
          session: (c) =>
            Effect.succeed({ compact: c.emit({ kind: "compaction", turn: null, state: "done" }) }),
        },
        {
          deps: { engine: "codex" },
          written: writtenOf(userEntry("u1", "Plan a trip"), agentEntry("a1", "Lisbon.", "claude")),
        },
      );
      yield* h.session.open();
      const c = yield* h.opened;
      expect(h.of("switch")).toEqual([]);
      yield* h.session.compact();
      yield* h.whenEntry((e) => e.kind === "compaction");
      yield* h.session.send({ text: "Where to?" });
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta: "Here" });
      yield* h.finish(c, p.turn);
      expect(
        h.transcript
          .list()
          .filter((e) => ["switch", "compaction", "agent", "user"].includes(e.kind))
          .map((e) => e.kind),
      ).toEqual(["user", "agent", "switch", "compaction", "user", "agent"]);
      expect(h.of("switch")).toMatchObject([{ from: "claude", to: "codex" }]);
    }),
);

it.effect("an engine stuck starting ends as soon as another is chosen", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({ session: () => Effect.never });
    const opening = yield* Effect.forkScoped(h.session.open());
    const c = yield* h.opened;
    yield* h.session.leave();
    yield* Fiber.join(opening);
    expect(yield* Deferred.isDone(c.released)).toBe(true);
    expect((yield* h.session.view).connection).toEqual({ state: "stopped" });
  }),
);

it.effect("Reconnect lets go of a connect stuck on its way at once, and starts another", () =>
  Effect.gen(function* () {
    let first = true;
    const h = yield* sessionHarness({
      session: () => {
        if (first) {
          first = false;
          return Effect.never;
        }
        return Effect.succeed({});
      },
    });
    const opening = yield* Effect.forkScoped(h.session.open());
    const c = yield* h.opened;
    yield* h.session.reconnect();
    yield* Fiber.join(opening);
    expect(yield* Deferred.isDone(c.released)).toBe(true);
    const next = yield* h.opened;
    expect((yield* h.session.view).connection).toEqual({ state: "ready" });
    yield* h.session.send({ text: "Use the new connection" });
    expect(textOf(yield* Queue.take(next.prompts))).toBe("Use the new connection");
  }),
);

it.effect("a connect still on its way when the conversation closes ends what it opened", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({ session: () => Effect.never });
    const opening = yield* Effect.forkScoped(h.session.open());
    const c = yield* h.opened;
    yield* h.session.close("Matter is quitting");
    yield* Fiber.join(opening);
    expect(yield* Deferred.isDone(c.released)).toBe(true);
    expect((yield* h.session.view).connection).toEqual({ state: "stopped" });
  }),
);

it.effect("an engine that opened, then failed in its setup, is ended, not left running", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({
      session: () =>
        Effect.sync(() => {
          h.disk.refusingSession = true;
          return {};
        }),
    });
    yield* Effect.ignore(h.session.open());
    const c = yield* h.opened;
    expect((yield* h.session.view).connection).toMatchObject({ state: "failed" });
    expect(yield* Deferred.isDone(c.released)).toBe(true);
  }),
);

it.effect("an engine that runs with nobody signed in names no account, not itself", () =>
  Effect.gen(function* () {
    // OpenCode on its free models: signed in to nothing, and running.
    const h = yield* sessionHarness({ identity: Effect.succeed({ signedIn: true }) });
    yield* h.session.open();
    expect((yield* h.session.view).auth).toEqual({ state: "signedIn" });
  }),
);

it.effect("a sign-in done elsewhere counts at the next connect", () =>
  Effect.gen(function* () {
    let signedIn = false;
    const h = yield* sessionHarness({ identity: Effect.sync(() => ({ signedIn })) });
    yield* h.session.open();
    expect((yield* h.session.view).connection).toEqual({ state: "needsSignIn" });
    signedIn = true;
    yield* h.session.open();
    expect((yield* h.session.view).connection).toEqual({ state: "ready" });
  }),
);
