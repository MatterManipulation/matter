import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import {
  CHECKPOINT_MS,
  makeEngineSession,
  type SessionDeps,
  type SessionFile,
} from "../src/agent/engine-session.ts";
import { checked } from "../src/home/file.ts";
import { type Entry, Transcript } from "../src/home/transcript.ts";
import { fakeEngine } from "./fake-engine.ts";

const fixture = Effect.fn("SessionLifecycleTest.fixture")(function* (
  driver: SessionDeps["driver"],
  installed = true,
) {
  const changes = yield* Queue.bounded<void>(64);
  const shown = yield* Queue.bounded<Extract<Entry, { kind: "agent" }>>(16);
  const written = yield* Queue.bounded<string>(16);
  const bytes: string[] = [];
  const kept: string[] = [];
  const transcript = yield* Transcript.open({
    read: Stream.empty,
    append: (text) =>
      Effect.sync(() => {
        bytes.push(text);
        Queue.offerUnsafe(written, text);
      }),
    replace: () => Effect.sync(() => {}),
    truncate: () => Effect.sync(() => {}),
  });
  let saved: SessionFile = { origin: { kind: "fresh" }, choices: {}, mode: "default" };
  const session = yield* makeEngineSession({
    engine: "claude",
    driver,
    transcript,
    changeSession: (change) =>
      checked(() => {
        saved = change(saved);
        return saved;
      }),
    installed: () => installed,
    startMode: () => "default",
    cwd: "/tmp",
    attach: () => Effect.succeed([]),
    keepImages: () => Effect.succeed([]),
    skills: () => Effect.succeed([]),
    changed: () => {
      Queue.offerUnsafe(changes, undefined);
    },
    entries: (entries) => {
      for (const entry of entries) if (entry.kind === "agent") Queue.offerUnsafe(shown, entry);
    },
    kept: (id) => {
      kept.push(id);
    },
    reported() {},
    identified: () => Effect.void,
    log() {},
  });
  return { session, transcript, changes, shown, written, bytes, kept };
});

it.effect("a completed send shows its durable queue before acknowledging the person's words", () =>
  Effect.gen(function* () {
    const engine = yield* fakeEngine();
    const { session, transcript, kept } = yield* fixture(engine.driver, false);
    yield* session.send({ id: "message", text: "Keep this until the engine is installed" });
    expect(transcript.get("message")).toMatchObject({ delivery: { state: "queued" } });
    expect((yield* session.view).queued.map((entry) => entry.id)).toEqual(["message"]);
    expect(kept).toEqual(["message"]);
    yield* session.stop();
    expect((yield* session.view).queued).toEqual([]);
    expect(transcript.get("message")).toMatchObject({ delivery: { state: "returning" } });
  }),
);

it.effect("the conversation's scope closes its engine and removes its waiting approval", () =>
  Effect.gen(function* () {
    const engine = yield* fakeEngine();
    const conversation = yield* Scope.fork(yield* Effect.scope);
    const { session, changes } = yield* fixture(engine.driver).pipe(Scope.provide(conversation));
    yield* session.open();
    const connection = yield* Queue.take(engine.opened);
    yield* Queue.clear(changes);
    const answer = yield* connection.host
      .approve({
        id: "approval",
        title: "Run this command?",
        options: [{ id: "allow", name: "Allow once", kind: "allow_once" }],
      })
      .pipe(Effect.forkScoped);
    yield* Queue.take(changes);
    expect((yield* session.view).approvals).toHaveLength(1);
    yield* Scope.close(conversation, Exit.void);
    expect((yield* session.view).approvals).toEqual([]);
    expect(yield* Fiber.join(answer)).toEqual({ cancelled: true });
    expect((yield* session.view).connection.state).toBe("stopped");
    expect(yield* Deferred.isDone(connection.released)).toBe(true);
  }),
);

it.effect("streaming text reaches the journal at the session's checkpoint on TestClock", () =>
  Effect.gen(function* () {
    const engine = yield* fakeEngine();
    const { session, shown, written, bytes } = yield* fixture(engine.driver);
    yield* session.open();
    const connection = yield* Queue.take(engine.opened);
    yield* session.send({ id: "message", text: "Think about this" });
    const prompt = yield* Queue.take(connection.prompts);
    yield* connection.emit({
      kind: "text",
      message: "reply",
      turn: prompt.turn,
      delta: "Still thinking",
    });
    expect((yield* Queue.take(shown)).text).toBe("Still thinking");
    yield* Queue.clear(written);
    const count = bytes.length;
    yield* TestClock.adjust(CHECKPOINT_MS - 1);
    expect(bytes).toHaveLength(count);
    yield* TestClock.adjust(1);
    expect(JSON.parse(yield* Queue.take(written))).toMatchObject({
      kind: "agent",
      text: "Still thinking",
      turn: prompt.turn,
    });
  }),
);
