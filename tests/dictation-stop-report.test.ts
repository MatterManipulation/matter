import { resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { vi } from "vitest";
import { ProcessLedger } from "../src/owned-process.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { DictationEngine } from "../src/server/dictation-engine.ts";

vi.mock("../src/owned-process.ts", async (original) => {
  const owned = await original<typeof import("../src/owned-process.ts")>();
  return {
    ...owned,
    ownProcess: (...args: Parameters<typeof owned.ownProcess>) =>
      owned.ownProcess(...args).pipe(
        Effect.map((process) => ({
          ...process,
          // End the test's real child first; the injected failure exercises only reporting.
          kill: Effect.andThen(
            process.kill,
            Effect.fail(
              matterFailureOf({
                code: "PROCESS_STOP_FAILED",
                message: "Matter couldn't confirm the program ended.",
                agentGuidance: "Restart Matter. Engine 421 may hold /data/speech.bin.",
              }),
            ),
          ),
        })),
      ),
  };
});

it.effect("a dictation stop's log keeps the unverified process diagnosis", () => {
  const logged: string[] = [];
  return Effect.gen(function* () {
    const engine = yield* DictationEngine;
    yield* engine.ready;
    expect(yield* Effect.flip(engine.stop)).toMatchObject({ code: "PROCESS_STOP_FAILED" });
    expect(logged.join("\n")).toContain("Engine 421 may hold /data/speech.bin.");
  }).pipe(
    Effect.provide([
      DictationEngine.layer({
        node: process.execPath,
        entry: resolve("tests/fixtures/fake-dictation-engine-ready.mjs"),
      }).pipe(
        Layer.provide(Layer.succeed(ProcessLedger, { track: () => Effect.succeed(Effect.void) })),
      ),
      Logger.layer([Logger.make(({ message }) => void logged.push(String(message)))]),
    ]),
  );
});
