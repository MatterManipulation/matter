import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import { makeConversation } from "../src/agent/conversation.ts";
import type { EngineId } from "../src/agent/engines.ts";
import type { SessionView } from "../src/agent/view.ts";
import { conversationFiles } from "../src/home/conversation-files.ts";
import { wholeFiles } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const session = (engine: EngineId) => ({
  view: Effect.succeed({
    engine,
    auth: { state: "unknown" },
    options: [],
    running: false,
    queued: [],
    approvals: [],
    questions: [],
    commands: [],
    connection: { state: "stopped" },
  } satisfies SessionView),
  load: () => Effect.void,
  leave: () => Effect.void,
  close: () => Effect.void,
  release: () => Effect.void,
  continueCutOff: () => Effect.void,
});

it.live("live waits for a later move requested while the first move is still opening", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const files = conversationFiles(
        yield* Effect.promise(() => tempFolder("conversation-moves")),
      );
      const firstEntered = yield* Deferred.make<void>();
      const firstReleased = yield* Deferred.make<void>();
      const secondEntered = yield* Deferred.make<void>();
      const secondReleased = yield* Deferred.make<void>();
      const conversation = yield* makeConversation({
        files,
        changed: () => {},
        apply: () => Effect.void,
        make: (engine) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(engine === "claude" ? firstEntered : secondEntered, undefined);
            yield* Deferred.await(engine === "claude" ? firstReleased : secondReleased);
            return session(engine);
          }),
      });
      const first = yield* conversation
        .move("claude")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.await(firstEntered);
      const live = yield* conversation.live().pipe(Effect.forkScoped({ startImmediately: true }));
      const second = yield* conversation
        .move("codex")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.succeed(firstReleased, undefined);
      yield* Deferred.await(secondEntered);
      yield* Deferred.succeed(secondReleased, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      const current = yield* Fiber.join(live);
      expect(current && (yield* current.view).engine).toBe("codex");
    }),
  ).pipe(Effect.provide(wholeFiles)),
);

it.effect("closing a conversation releases a pick waiting for the installation lane", () =>
  Effect.gen(function* () {
    const files = conversationFiles(yield* Effect.promise(() => tempFolder("conversation-close")));
    const scope = yield* Scope.fork(yield* Effect.scope);
    const lane = yield* Semaphore.make(1);
    yield* lane.take(1);
    const applying = yield* Deferred.make<void>();
    const applied: EngineId[] = [];
    const conversation = yield* makeConversation({
      files,
      changed: () => {},
      make: (engine) => Effect.succeed(session(engine)),
      apply: (engine) =>
        Deferred.succeed(applying, undefined).pipe(
          Effect.andThen(
            lane.withPermit(
              Effect.sync(() => {
                applied.push(engine);
              }),
            ),
          ),
        ),
    }).pipe(Scope.provide(scope));
    const choosing = yield* conversation.selection.choose("codex").pipe(Effect.forkIn(scope));
    yield* Deferred.await(applying);
    const closing = yield* Effect.gen(function* () {
      yield* conversation.close("The quark stopped");
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.forkScoped);
    yield* TestClock.adjust(1);
    const closed = closing.pollUnsafe();
    // Release even on the broken implementation, so the failure cannot strand a fiber.
    yield* lane.release(1);
    yield* Fiber.join(closing);
    const picked = yield* Fiber.await(choosing);
    expect(closed).toBeDefined();
    expect(Exit.hasInterrupts(picked)).toBe(true);
    expect(applied).toEqual([]);
    expect(yield* conversation.selection.beforeTurn("claude")).toBe(false);
    expect(yield* conversation.selection.choose("claude").pipe(Effect.flip)).toMatchObject({
      code: "AGENT_ENDED",
    });
  }).pipe(Effect.provide(wholeFiles)),
);
