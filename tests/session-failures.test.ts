import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { EngineUnreadable, type Prompt, RequestFailed } from "../src/agent/drivers/engine.ts";
import { turnFailure } from "../src/agent/engine-failures.ts";
import { sessionHarness } from "./session-harness.ts";

it.effect(
  "an engine that dies before Matter heard its turn start leaves its message unknown, ends no turn, and says why",
  () =>
    Effect.gen(function* () {
      const prompting = yield* Queue.unbounded<Prompt>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            prompt: (prompt) => Queue.offer(prompting, prompt).pipe(Effect.andThen(Effect.never)),
          }),
      });
      yield* h.session.send({ text: "long job" });
      const connection = yield* h.opened;
      yield* Queue.take(prompting);
      yield* connection.end("it exited with code 1");
      yield* h.whenEntry((entry) => entry.kind === "user" && entry.delivery.state === "unknown");
      yield* h.whenEntry((entry) => entry.kind === "note" && entry.tone === "problem");
      expect(h.of("turn")).toEqual([]);
      expect((yield* h.session.view).connection).toEqual({ state: "stopped" });
      expect(h.of("note")[0]?.text).not.toContain("exited");
      expect(h.logs.some((line) => line.includes("it exited with code 1"))).toBe(true);
    }),
);

it.effect(
  "an engine that dies under a running turn fails it in the person's words, and how it ended is logged once",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "long job" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({
        kind: "text",
        turn: prompt.turn,
        message: "m",
        delta: "Working on it",
      });
      yield* h.whenEntry((entry) => entry.kind === "agent");
      yield* connection.end("it exited with code 1");
      yield* h.whenEntry((entry) => entry.kind === "turn");
      // Its end settles behind the turn's end it emitted.
      yield* h.whenView((view) => view.connection.state === "stopped");
      expect(h.of("turn")).toMatchObject([
        { outcome: "failed", reason: turnFailure("claude", { ended: true }) },
      ]);
      expect(h.logs.filter((line) => line.includes("it exited with code 1"))).toHaveLength(1);
      // Mid-answer, as UI test 4 found it: said once, by the turn, with no note after it.
      yield* Effect.repeat(Effect.yieldNow, { times: 50 });
      yield* h.session.send({ text: "again" });
      yield* h.whenEntry((entry) => entry.kind === "user" && entry.text === "again");
      expect(h.of("note")).toEqual([]);
    }),
);

it.effect(
  "a model the engine couldn't reach fails the turn as the model's, in the engine's words, and the engine stays ready",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "hello" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({
        kind: "turn-ended",
        turn: prompt.turn,
        end: {
          outcome: "failed",
          model: true,
          said: "Connection error.",
          report: "Connection error.",
        },
      });
      yield* h.whenEntry((entry) => entry.kind === "turn");
      const [turn] = h.of("turn");
      expect(turn).toMatchObject({ outcome: "failed" });
      const reason = (turn as { reason: string }).reason;
      expect(reason).toBe("The model didn't answer. Choose another model, or send again");
      expect(h.logs.some((line) => line.includes("Connection error."))).toBe(true);
      expect(reason).toContain("Choose another model");
      expect(reason).not.toContain("stopped unexpectedly");
      expect((yield* h.session.view).connection).toMatchObject({ state: "ready" });
      expect(h.of("note")).toEqual([]);
    }),
);

it.effect(
  "a sign-in the engine reports failed makes it signed out, and the turn says what the engine said and the ways on",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "hello" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({ kind: "identity", signedIn: false });
      yield* connection.emit({
        kind: "turn-ended",
        turn: prompt.turn,
        end: { outcome: "failed", cause: "signedOut", said: "OAuth refresh failed for anthropic" },
      });
      yield* h.whenEntry((entry) => entry.kind === "turn");
      const reason = (h.of("turn")[0] as { reason: string }).reason;
      expect(reason).toBe(
        "Claude needs you to sign in again. Sign in to Claude, or pick another agent",
      );
      expect(h.logs.some((line) => line.includes("OAuth refresh failed for anthropic"))).toBe(true);
      expect(reason).toContain("sign in");
      expect(reason).toContain("another agent");
      expect((yield* h.session.view).auth).toEqual({ state: "signedOut" });
    }),
);

it.effect(
  "Compact wakes an engine at rest and records the compaction; it waits for a running turn to end",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: (connection) =>
          Effect.succeed({
            compact: Effect.gen(function* () {
              yield* connection.emit({
                kind: "compaction",
                turn: null,
                state: "running",
                trigger: "manual",
              });
              yield* connection.emit({ kind: "compaction", turn: null, state: "done" });
            }),
          }),
      });
      yield* h.session.send({ text: "go" });
      const first = yield* h.opened;
      const prompt = yield* Queue.take(first.prompts);
      expect(yield* Effect.flip(h.session.compact())).toMatchObject({ code: "AGENT_BUSY" });
      yield* h.finish(first, prompt.turn);
      yield* h.session.rest();
      yield* h.session.compact();
      const next = yield* h.opened;
      expect(next.start).toMatchObject({ resume: "fake-1" });
      yield* h.whenEntry((entry) => entry.kind === "compaction" && entry.state === "done");
      expect(h.of("compaction")).toMatchObject([{ state: "done", trigger: "manual" }]);
    }),
);

/** Text a failure may hold that no log may: what was sent, and a short secret. */
const SENT = "hunter2 in /home/ada/.claude/notes: how do I tell Ada?";

it.effect(
  "an engine that doesn't answer as it starts: the log says which request and what its SDK names the failure by, the person and agents read what they did",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: () =>
          Effect.fail(
            new EngineUnreadable({
              message: "Claude Code didn't answer this request",
              cause: new RequestFailed({
                request: "set_model",
                cause: Object.assign(new Error(SENT), {
                  errorClass: "control_request_failed",
                  errorCode: "hunter2",
                }),
              }),
            }),
          ),
      });
      yield* Effect.ignore(h.session.open());
      const { connection } = yield* h.whenView((view) => view.connection.state === "failed");
      expect(connection).toEqual({
        state: "failed",
        problem: {
          code: "ENGINE_UNREADABLE",
          message: "Claude Code didn't answer this request",
        },
      });
      expect(h.logs.filter((each) => each.startsWith("it didn't connect"))).toEqual([
        "it didn't connect: ENGINE_UNREADABLE: Claude Code didn't answer this request\n" +
          "Because: set_model failed\n" +
          "Because: Error, control_request_failed",
      ]);
    }),
);

it.effect(
  "a turn that ends with sessionBroken resets to a fresh session so the next turn does not resume the broken one",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "first" });
      const first = yield* h.opened;
      const p1 = yield* Queue.take(first.prompts);
      yield* h.finish(first, p1.turn);
      expect(h.saved().origin).toEqual({ kind: "resume", session: "fake-1" });

      yield* h.session.send({ text: "second" });
      const p2 = yield* Queue.take(first.prompts);
      yield* h.session.send({ text: "queued-after-broken" });
      yield* first.emit({
        kind: "turn-ended",
        turn: p2.turn,
        end: {
          outcome: "failed",
          sessionBroken: true,
          said: "Invalid thinking signature.",
        },
      });
      yield* h.whenEntry((entry) => entry.kind === "turn" && entry.outcome === "failed");
      const replacement = yield* h.opened;
      expect("resume" in replacement.start).toBe(false);
      const queuedPrompt = yield* Queue.take(replacement.prompts);
      expect(
        queuedPrompt.input.some(
          (part) => part.kind === "text" && part.text.includes("queued-after-broken"),
        ),
      ).toBe(true);
      yield* h.finish(replacement, queuedPrompt.turn);
      expect(h.saved().origin).toEqual({ kind: "resume", session: "fake-2" });
    }),
);

it.effect(
  "a competing Reconnect during sessionBroken recovery opens fresh and delivers queued work instead of stranding it",
  () =>
    Effect.gen(function* () {
      let opens = 0;
      const secondOpening = yield* Deferred.make<void>();
      const h = yield* sessionHarness({
        session: () => {
          opens += 1;
          if (opens === 2)
            return Deferred.succeed(secondOpening, undefined).pipe(Effect.andThen(Effect.never));
          return Effect.succeed({});
        },
      });
      yield* h.session.send({ text: "first" });
      const first = yield* h.opened;
      const p1 = yield* Queue.take(first.prompts);
      yield* h.finish(first, p1.turn);

      yield* h.session.send({ text: "second" });
      const p2 = yield* Queue.take(first.prompts);
      yield* h.session.send({ text: "queued-during-race" });
      yield* first.emit({
        kind: "turn-ended",
        turn: p2.turn,
        end: { outcome: "failed", sessionBroken: true, said: "Invalid thinking signature." },
      });
      // Competing Reconnect arrives while the recovery replacement is still opening.
      yield* Deferred.await(secondOpening);
      const interrupted = yield* h.opened;
      expect("resume" in interrupted.start).toBe(false);
      yield* h.session.reconnect();

      const live = yield* h.opened;
      expect("resume" in live.start).toBe(false);
      const queuedPrompt = yield* Queue.take(live.prompts);
      expect(
        queuedPrompt.input.some(
          (part) => part.kind === "text" && part.text.includes("queued-during-race"),
        ),
      ).toBe(true);
      yield* h.finish(live, queuedPrompt.turn);
      expect((yield* h.session.view).connection).toEqual({ state: "ready" });
    }),
);
