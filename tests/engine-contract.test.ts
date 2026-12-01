import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { expect, test } from "vitest";
import {
  AppServerChanged,
  EngineEnded,
  EngineFailure,
  EngineSessionGone,
  type ForkStart,
  type SessionStart,
} from "../src/agent/drivers/engine.ts";
import { fakeEngine, fakeHost } from "./fake-engine.ts";

const start: SessionStart = { folder: "/work", mode: "default", choices: {} };

test("a failure crosses a boundary as its code and words, and only a declared one decodes", () => {
  const failure = new AppServerChanged({
    message: "The server changed",
    guidance: "Open its app again",
    agentGuidance: "Read the server identity again",
    detail: { server: "files", report: "different declaration" },
  });
  const encoded = Schema.encodeSync(EngineFailure)(failure);
  expect(encoded).toEqual({
    _tag: "APP_SERVER_CHANGED",
    message: "The server changed",
    guidance: "Open its app again",
    agentGuidance: "Read the server identity again",
    detail: { server: "files", report: "different declaration" },
  });
  expect(Schema.decodeUnknownSync(EngineFailure)(encoded)).toBeInstanceOf(AppServerChanged);
  expect(() =>
    Schema.decodeUnknownSync(EngineFailure)({ _tag: "NATIVE_ERROR", message: "bad" }),
  ).toThrow();
});

it.effect("the fake engine's own end fails its running turn, then its events with the report", () =>
  Effect.gen(function* () {
    const fake = yield* fakeEngine();
    const session = yield* fake.driver.open(start, fakeHost());
    const connection = yield* Queue.take(fake.opened);
    yield* session.prompt({ input: [], turn: "t1", speaker: "person" });
    yield* connection.end("exit 17");
    const seen: unknown[] = [];
    const failure = yield* Effect.flip(
      Stream.runForEach(session.events, (event) => Effect.sync(() => seen.push(event))),
    );
    expect(seen).toEqual([
      { kind: "turn-started", turn: "t1" },
      { kind: "turn-ended", turn: "t1", end: { outcome: "failed", ended: true } },
    ]);
    expect(failure).toBeInstanceOf(EngineEnded);
    expect(failure.detail).toEqual({ report: "exit 17" });
  }),
);

it.effect(
  "the fake has the operations every engine gives, and only the others its script gives",
  () =>
    Effect.gen(function* () {
      const plain = yield* fakeEngine();
      const bare = yield* plain.driver.open(start, fakeHost());
      expect(bare.underCall).toBeUndefined();
      // With no turn to take it into, a message isn't taken.
      expect(yield* bare.steer({ input: [], message: "m", speaker: "person" })).toEqual({
        kind: "not-taken",
      });

      const fake = yield* fakeEngine({
        session: () => Effect.succeed({ steer: () => Effect.succeed({ kind: "joined" as const }) }),
      });
      const fork: ForkStart = {
        ...start,
        from: { session: "source", at: "turn-3", folder: "/src" },
      };
      const session = yield* fake.driver.fork(fork, fakeHost());
      // It holds its source's turns: nothing of the conversation is replayed into it.
      expect(session.fresh).toBe(false);
      expect((yield* Queue.take(fake.opened)).start).toEqual(fork);
      expect(yield* session.steer({ input: [], message: "m", speaker: "person" })).toEqual({
        kind: "joined",
      });
    }),
);

it.effect("the fake's failed or interrupted open has released everything as it returns", () =>
  Effect.gen(function* () {
    const held = yield* Ref.make(0);
    const hold = Effect.acquireRelease(
      Ref.update(held, (n) => n + 1),
      () => Ref.update(held, (n) => n - 1),
    );
    const gone = yield* fakeEngine({
      session: () =>
        Effect.andThen(
          hold,
          Effect.fail(new EngineSessionGone({ message: "The native session is gone" })),
        ),
    });
    expect(yield* Effect.flip(gone.driver.open(start, fakeHost()))).toBeInstanceOf(
      EngineSessionGone,
    );
    expect(yield* Ref.get(held)).toBe(0);

    const reached = yield* Deferred.make<void>();
    const stuck = yield* fakeEngine({
      session: () =>
        Effect.andThen(hold, Effect.andThen(Deferred.succeed(reached, undefined), Effect.never)),
    });
    const opening = yield* stuck.driver.open(start, fakeHost()).pipe(Effect.forkScoped);
    yield* Deferred.await(reached);
    expect(yield* Ref.get(held)).toBe(1);
    yield* Fiber.interrupt(opening);
    expect(yield* Ref.get(held)).toBe(0);
  }),
);
