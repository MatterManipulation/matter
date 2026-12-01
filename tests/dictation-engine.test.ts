import { resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { ProcessLedger } from "../src/owned-process.ts";
import { type Coded, matterFailureOf } from "../src/sdk/coded-error.ts";
import { DictationEngine, IDLE_MS, NATIVE_MS } from "../src/server/dictation-engine.ts";

/** The engine on `fixture`, with a ledger that says which processes it
 * records now, and tells each record dropped. */
const engineOn = (
  fixture: string,
  recording: Effect.Effect<void, Coded<"HOME_FILE_WRITE_FAILED">> = Effect.void,
) =>
  Effect.gen(function* () {
    const recorded = new Set<number>();
    let started = 0;
    const dropped = yield* Queue.unbounded<number>();
    const ledger = Layer.succeed(ProcessLedger, {
      track: (pid) =>
        Effect.andThen(
          recording,
          Effect.sync(() => {
            started += 1;
            recorded.add(pid);
            return Effect.andThen(
              Effect.sync(() => recorded.delete(pid)),
              Queue.offer(dropped, pid),
            );
          }),
        ),
    });
    const context = yield* Layer.build(
      DictationEngine.layer({
        node: process.execPath,
        entry: resolve(`tests/fixtures/${fixture}`),
      }).pipe(Layer.provide(ledger)),
    );
    return {
      engine: Context.get(context, DictationEngine),
      recorded,
      started: () => started,
      /** Once a record was dropped: none of that process can still write. */
      dropped: Queue.take(dropped),
    };
  });

it.effect("stopping waits for an engine that is already ending, until its record has gone", () =>
  Effect.gen(function* () {
    const { engine, recorded } = yield* engineOn("fake-dictation-engine.mjs");
    // It can't run here, so the engine ends it without being asked to stop.
    expect(yield* Effect.flip(engine.ready)).toMatchObject({ code: "DICTATION_UNAVAILABLE" });
    yield* engine.stop;
    // Read at once: what stop answered for is already true.
    expect([...recorded]).toEqual([]);
  }),
);

it.effect(
  "a take given up while its engine starts leaves that engine warm and watched, for the next",
  () =>
    Effect.gen(function* () {
      const writing = yield* Deferred.make<void>();
      const written = yield* Deferred.make<void>();
      const test = yield* engineOn(
        "fake-dictation-engine-ready.mjs",
        Effect.andThen(Deferred.succeed(writing, undefined), Deferred.await(written)),
      );
      const first = yield* Effect.forkScoped(test.engine.ready, { startImmediately: true });
      // Given up while its process is being recorded: the start finishes whole.
      yield* Deferred.await(writing);
      const givingUp = yield* Effect.forkScoped(Fiber.interrupt(first), {
        startImmediately: true,
      });
      yield* Deferred.succeed(written, undefined);
      yield* Fiber.join(givingUp);
      expect(yield* test.engine.transcribe("model.gguf", new Float32Array(16))).toBe("hello");
      expect(test.started()).toBe(1);
      yield* test.engine.stop;
      expect([...test.recorded]).toEqual([]);
    }),
);

it.effect("ten idle minutes end the engine's process, and its record with it", () =>
  Effect.gen(function* () {
    const test = yield* engineOn("fake-dictation-engine-ready.mjs");
    expect(yield* test.engine.transcribe("model.gguf", new Float32Array(16))).toBe("hello");
    yield* TestClock.adjust(IDLE_MS - 1);
    expect(test.recorded.size).toBe(1);
    yield* TestClock.adjust(1);
    yield* test.dropped;
    expect([...test.recorded]).toEqual([]);
  }),
);

it.effect("an engine that doesn't answer in 30 s is ended, and the next ready starts another", () =>
  Effect.gen(function* () {
    const test = yield* engineOn("fake-dictation-engine-silent.mjs");
    const first = yield* Effect.forkScoped(Effect.flip(test.engine.ready), {
      startImmediately: true,
    });
    yield* TestClock.adjust(NATIVE_MS);
    expect(yield* Fiber.join(first)).toMatchObject({ code: "DICTATION_ENGINE_FAILED" });
    yield* test.dropped;
    expect([...test.recorded]).toEqual([]);
    yield* Effect.forkScoped(test.engine.ready, { startImmediately: true });
    expect(test.started()).toBe(2);
    expect(test.recorded.size).toBe(1);
  }),
);

it.effect(
  "a dictation process that cannot be recorded keeps the diagnosis in its failure report",
  () =>
    Effect.gen(function* () {
      const failure = matterFailureOf({
        code: "HOME_FILE_WRITE_FAILED",
        message: "The process record couldn't be saved.",
        agentGuidance: "Check /matter/processes.json: EACCES.",
      });
      const { engine } = yield* engineOn("fake-dictation-engine.mjs", Effect.fail(failure));
      expect(yield* Effect.flip(engine.ready)).toMatchObject({
        code: "DICTATION_ENGINE_FAILED",
        detail: { report: expect.stringContaining("/matter/processes.json: EACCES.") },
      });
    }),
);
