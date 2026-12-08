import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { ModeRefused } from "../src/agent/drivers/engine.ts";
import { SETUP_MS } from "../src/agent/engine-session.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

it.effect("an engine that isn't installed downloads, then connects with full access", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { installed: false });
    expect(h.setup.view.install).toEqual({ state: "absent" });
    yield* h.session.open();
    expect((yield* h.session.view).connection).toEqual({ state: "needsSetup" });
    yield* h.setup.installEngine();
    expect(h.setup.view.install).toEqual({ state: "installed", version: "1.0.0" });
    yield* h.session.open();
    expect((yield* h.session.view).connection).toEqual({ state: "ready" });
    const connection = yield* h.opened;
    expect(connection.start.mode).toBe("bypassPermissions");
    expect((yield* h.session.view).options.map((option) => option.id)).toEqual(["model"]);
    expect((yield* h.session.view).options[0]).toMatchObject({
      current: "opus",
      values: [{ value: "opus" }, { value: "sonnet" }],
    });
  }),
);

for (const [engine, access, mode] of [
  ["claude", "own", "bypassPermissions"],
  ["claude", "decides", "auto"],
  ["claude", "asks", "default"],
  ["codex", "own", "agent-full-access"],
  ["codex", "decides", "agent"],
  ["codex", "asks", "read-only"],
] as const) {
  it.effect(`${engine} with no saved mode starts on the mode for ${access}: ${mode}`, () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { access, deps: { engine } });
      yield* h.session.open();
      expect((yield* h.session.view).connection).toEqual({ state: "ready" });
      expect((yield* h.session.view).mode?.current).toBe(mode);
      expect(h.saved().mode).toBeUndefined();
    }),
  );
}

it.effect(
  "before the person chooses how agents work, its session isn't taken up, and the choice starts it",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        { access: null, saved: { origin: { kind: "resume", session: "old" }, seen: null } },
      );
      yield* h.session.open();
      expect((yield* h.session.view).connection).toEqual({ state: "needsAccess" });
      expect((yield* h.session.view).auth).toMatchObject({ state: "signedIn" });
      expect(yield* Queue.size(h.engine.opened)).toBe(0);
      h.choose("asks");
      yield* h.session.open();
      expect((yield* h.session.view).mode?.current).toBe("default");
      yield* h.session.send({ text: "go" });
      const connection = yield* h.opened;
      expect(textOf(yield* Queue.take(connection.prompts))).toBe("go");
    }),
);

it.effect("a session with a mode of its own doesn't wait for how agents work", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { access: null, saved: { mode: "default" } });
    yield* h.session.open();
    expect((yield* h.session.view).connection).toEqual({ state: "ready" });
    expect((yield* h.session.view).mode?.current).toBe("default");
  }),
);

it.effect(
  "a live agent with no mode of its own goes to a stricter way of working at once, and one with its own keeps it",
  () =>
    Effect.gen(function* () {
      const following = yield* sessionHarness();
      const kept = yield* sessionHarness();
      yield* following.session.open();
      expect((yield* following.session.view).mode?.current).toBe("bypassPermissions");
      following.choose("asks");
      yield* following.session.followAccess();
      expect((yield* following.session.view).mode?.current).toBe("default");
      expect(following.saved().mode).toBeUndefined();
      following.choose("own");
      yield* following.session.followAccess();
      expect((yield* following.session.view).mode?.current).toBe("bypassPermissions");
      yield* kept.session.open();
      yield* kept.session.setMode("plan");
      kept.choose("asks");
      yield* kept.session.followAccess();
      expect((yield* kept.session.view).mode?.current).toBe("plan");
    }),
);

it.effect(
  "an agent that refused to start in the way agents work starts in the next way chosen, with no Try again",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {
          // As an engine refuses to open in a mode it doesn't take.
          session: (connection) =>
            connection.start.mode === "bypassPermissions"
              ? Effect.succeed({})
              : Effect.fail(new ModeRefused({ message: "It can't work in that mode in Matter" })),
        },
        { access: "asks" },
      );
      yield* h.session.open().pipe(Effect.ignore);
      expect((yield* h.session.view).connection).toMatchObject({
        state: "failed",
        problem: { code: "MODE_REFUSED" },
      });
      h.choose("own");
      yield* h.session.followAccess();
      expect((yield* h.session.view).connection).toEqual({ state: "ready" });
      expect((yield* h.session.view).mode?.current).toBe("bypassPermissions");
    }),
);

it.effect(
  "a live Codex agent mid-turn takes the stricter way of working before its next prompt, and allows nothing itself meanwhile",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { deps: { engine: "codex" } });
      yield* h.session.send({ text: "first" });
      const connection = yield* h.opened;
      const first = yield* Queue.take(connection.prompts);
      h.choose("asks");
      yield* h.session.followAccess();
      expect((yield* h.session.view).mode?.choice).toEqual({
        state: "pending",
        when: "turn",
        value: "read-only",
      });
      expect((yield* h.session.view).mode?.current).toBe("agent-full-access");
      yield* h.finish(connection, first.turn);
      yield* h.session.send({ text: "second" });
      yield* Queue.take(connection.prompts);
      expect((yield* h.session.view).mode?.current).toBe("read-only");
      expect(h.saved().mode).toBeUndefined();
    }),
);

it.effect(
  "an idle connection rests, its process ended and its session kept, and the next message resumes it",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "first" });
      const first = yield* h.opened;
      const prompt = yield* Queue.take(first.prompts);
      yield* h.finish(first, prompt.turn);
      yield* h.session.rest();
      yield* Deferred.await(first.released);
      expect((yield* h.session.view).connection).toEqual({ state: "stopped" });
      yield* h.session.send({ id: "u-1", text: "hello" });
      const second = yield* h.opened;
      expect(second.start).toMatchObject({ resume: "fake-1" });
      expect(textOf(yield* Queue.take(second.prompts))).toBe("hello");
    }),
);

it.effect("an engine that never sets up its session fails its start where the person sees it", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const h = yield* sessionHarness({
      session: () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    });
    const opening = yield* Effect.forkScoped(h.session.open());
    yield* Deferred.await(started);
    yield* TestClock.adjust(SETUP_MS);
    yield* Fiber.join(opening);
    expect((yield* h.session.view).connection).toMatchObject({ state: "failed" });
    const connection = yield* h.opened;
    yield* Deferred.await(connection.released);
  }),
);

it.effect(
  "how agents work, chosen while a start without it asks who is signed in, is the one it connects on",
  () =>
    Effect.gen(function* () {
      // The engine is slow to say who is signed in, so the choice lands meanwhile.
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<void>();
      const h = yield* sessionHarness(
        {
          identity: Deferred.succeed(asked, undefined).pipe(
            Effect.andThen(Deferred.await(answer)),
            Effect.as({ signedIn: true, label: "Test account" }),
          ),
        },
        { access: null },
      );
      // The engine chosen: its conversation opens, with no way of working yet.
      const opening = yield* Effect.forkScoped(h.session.open());
      yield* Deferred.await(asked);
      // Then the way of working, as Agent.setAccess follows it: saved, and the
      // session, starting and not waiting for it, told to follow it.
      h.choose("decides");
      const view = yield* h.session.view;
      if (view.connection.state === "needsAccess") yield* h.session.open();
      else if (!view.mode) yield* h.session.followAccess();
      yield* Deferred.succeed(answer, undefined);
      yield* Fiber.join(opening);
      yield* h.whenView((now) => now.connection.state !== "connecting");
      expect((yield* h.session.view).connection).toEqual({ state: "ready" });
      expect((yield* h.session.view).mode?.current).toBe("auto");
    }),
);

it.effect("the window hears a start that fails, and one that waits for how agents work", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const h = yield* sessionHarness({
      session: () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    });
    const opening = yield* Effect.forkScoped(h.session.open());
    yield* Deferred.await(started);
    yield* TestClock.adjust(SETUP_MS);
    yield* Fiber.join(opening);
    expect(h.connections.at(-1)).toBe("failed");
    const waiting = yield* sessionHarness({}, { access: null });
    yield* waiting.session.open();
    expect(waiting.connections.at(-1)).toBe("needsAccess");
  }),
);

it.effect(
  "a fresh session that carries instructions natively skips repeating them on turn 1, sends updates or clears, and avoids duplicating on resume",
  () =>
    Effect.gen(function* () {
      let current: string | undefined = "Always be concise.";
      const h = yield* sessionHarness(
        {
          session: (connection) =>
            Effect.succeed({ carriesInstructions: connection.start.instructions }),
        },
        {
          deps: {
            announced: "Matter's current instructions.",
            instructions: () => current,
          },
        },
      );
      yield* h.session.send({ text: "hello" });
      const c = yield* h.opened;
      expect(c.start.instructions).toBe("Always be concise.");
      const p1 = yield* Queue.take(c.prompts);
      expect(textOf(p1)).toBe("hello");
      expect(h.saved().told).toBeTruthy();
      yield* h.finish(c, p1.turn);

      // When instructions change later, the next turn carries the update.
      current = "Be thorough instead.";
      yield* h.session.send({ text: "next" });
      const p2 = yield* Queue.take(c.prompts);
      expect(textOf(p2)).toContain("Be thorough instead.");
      expect(textOf(p2)).toContain("next");
      yield* h.finish(c, p2.turn);

      // Clearing instructions tells the live session so stale system-prompt text no longer applies.
      current = undefined;
      yield* h.session.send({ text: "after-clear" });
      const p3 = yield* Queue.take(c.prompts);
      expect(textOf(p3)).toContain("cleared and no longer apply");
      expect(textOf(p3)).toContain("after-clear");
      yield* h.finish(c, p3.turn);

      // Restoring the original startup instructions on the same live session sends them again.
      current = "Always be concise.";
      yield* h.session.send({ text: "restored" });
      const pRestore = yield* Queue.take(c.prompts);
      expect(textOf(pRestore)).toContain("Always be concise.");
      expect(textOf(pRestore)).toContain("restored");
      yield* h.finish(c, pRestore.turn);

      // Resuming with new instructions carried natively does not duplicate them in the next prompt.
      yield* h.session.rest();
      current = "Resumed rules.";
      yield* h.session.send({ text: "resumed-turn" });
      const resumed = yield* h.opened;
      expect(resumed.start).toMatchObject({ resume: "fake-1", instructions: "Resumed rules." });
      const p4 = yield* Queue.take(resumed.prompts);
      expect(textOf(p4)).toContain("Matter's current instructions.");
      expect(textOf(p4)).not.toContain("Resumed rules.");
      expect(textOf(p4)).toContain("resumed-turn");
      yield* h.finish(resumed, p4.turn);
    }),
);
