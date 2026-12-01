import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { type ServerState, untilStarted } from "../src/agent/drivers/mcp-apps.ts";

const QUICK = { limitMs: 400, firstMs: 5, longestMs: 20 };
it.effect("an app waits while its server starts, and goes once it has", () =>
  Effect.gen(function* () {
    const reads = yield* Queue.unbounded<void>();
    let state: ServerState = "starting";
    const waiting = yield* untilStarted(
      "weather",
      () => Queue.offer(reads, undefined).pipe(Effect.as(state)),
      undefined,
      QUICK,
    ).pipe(Effect.forkScoped);
    yield* Queue.take(reads);
    state = "started";
    yield* TestClock.adjust(20);
    yield* Fiber.join(waiting);
  }),
);
it.effect("a server still starting at the limit, or one that stopped, is refused with why", () =>
  Effect.gen(function* () {
    const waiting = yield* untilStarted(
      "weather",
      () => Effect.succeed("starting" as const),
      undefined,
      QUICK,
    ).pipe(Effect.flip, Effect.forkScoped);
    yield* TestClock.adjust(400);
    expect(yield* Fiber.join(waiting)).toMatchObject({ _tag: "APP_SERVER_STARTING" });
    expect(
      yield* untilStarted(
        "weather",
        () => Effect.succeed({ stopped: "failed" }),
        undefined,
        QUICK,
      ).pipe(Effect.flip),
    ).toMatchObject({ _tag: "APP_SERVER_STOPPED", detail: { report: "failed" } });
  }),
);
it.effect("where the engine says when a server starts, the app waits for that word", () =>
  Effect.gen(function* () {
    const reads = yield* Queue.unbounded<void>();
    let changed = () => {};
    let state: ServerState = "starting";
    const waiting = yield* untilStarted(
      "weather",
      () => Queue.offer(reads, undefined).pipe(Effect.as(state)),
      (notify) => {
        changed = notify;
        return () => {};
      },
      QUICK,
    ).pipe(Effect.forkScoped);
    yield* Queue.take(reads);
    yield* TestClock.adjust(100);
    expect(yield* Queue.size(reads)).toBe(0);
    state = "started";
    changed();
    yield* Fiber.join(waiting);
  }),
);
it.effect("the word that a server started, heard during its state reading, isn't missed", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    let changed = () => {};
    let first = true;
    yield* untilStarted(
      "weather",
      () =>
        Effect.sync(() => {
          if (!first) return "started" as const;
          first = false;
          changed();
          return "starting" as const;
        }),
      (notify) => {
        changed = notify;
        return () => {
          Deferred.doneUnsafe(released, Effect.void);
        };
      },
      QUICK,
    );
    expect(yield* Deferred.isDone(released)).toBe(true);
  }),
);
