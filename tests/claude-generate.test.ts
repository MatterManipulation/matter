import { it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { expect } from "vitest";
import { claudeDriver } from "../src/agent/drivers/claude.ts";
import { EngineLauncher } from "../src/agent/drivers/engine.ts";
import { driverWith, fakeEngine, limit } from "./claude-harness.ts";
import { sdkSource } from "./fake-engine.ts";

const input = {
  folder: "/empty",
  prompt: "Choose",
  model: "catalogue-model",
  schema: { type: "object" },
};
for (const mode of ["answer", "limit", "interrupt"] as const)
  it.effect(`Claude generation: ${mode}`, () =>
    Effect.gen(function* () {
      const fake = fakeEngine();
      const launched = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();
      const driver = yield* claudeDriver({
        executable: "/claude",
        version: "2.1.319",
        env: {},
        identifying: yield* Semaphore.make(1),
        sdk: sdkSource(fake.sdk),
      }).pipe(
        Effect.provideService(EngineLauncher, {
          launch: () =>
            Effect.gen(function* () {
              yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
              yield* Deferred.succeed(launched, undefined);
              return {
                output: Stream.never,
                write: () => Effect.void,
                exited: Effect.never,
                track: Effect.void,
              };
            }),
        }),
      );
      expect(driver.generate).toBeTypeOf("function");
      const fiber = yield* Effect.forkScoped(driver.generate(input));
      yield* Deferred.await(launched);
      const prompt = yield* fake.writtenAt(1);
      expect(prompt.message.content).toBe(input.prompt);
      expect(fake.options).toMatchObject({
        model: input.model,
        outputFormat: { type: "json_schema", schema: input.schema },
        effort: "low",
        tools: [],
        allowedTools: [],
        extraArgs: { "disable-slash-commands": null },
        mcpServers: {},
        strictMcpConfig: true,
        plugins: [],
        settingSources: [],
        permissionMode: "dontAsk",
        persistSession: false,
      });
      if (mode === "interrupt") yield* Fiber.interrupt(fiber);
      else {
        yield* Effect.sync(() => {
          void fake.say(
            ...(mode === "limit" ? [limit({ status: "rejected", resetsAt: 12345 })] : []),
            {
              type: "result",
              subtype: mode === "limit" ? "error_during_execution" : "success",
              is_error: mode === "limit",
              structured_output: { ok: true },
            },
          );
        });
        expect(yield* Fiber.join(fiber)).toEqual(
          mode === "limit"
            ? { kind: "limit", resetsAt: 12345 }
            : { kind: "json", value: { ok: true } },
        );
      }
      yield* Deferred.await(released);
      expect(fake.state.closed).toBe(true);
    }),
  );

import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

for (const mode of ["iterator", "pull", "frame"] as const)
  it.effect(`Claude generation reports an unreadable ${mode}`, () =>
    Effect.gen(function* () {
      const fake = fakeEngine();
      if (mode !== "frame") {
        const query = fake.sdk.query;
        fake.sdk.query = (input) => {
          const engine = query(input);
          const iterate = engine[Symbol.asyncIterator].bind(engine);
          engine[Symbol.asyncIterator] = () => {
            if (mode === "iterator") throw new Error("unreadable iterator");
            const iterator = iterate();
            iterator.next = () => {
              throw new Error("unreadable pull");
            };
            return iterator;
          };
          return engine;
        };
      }
      const { engineDriver } = driverWith(fake);
      const fiber = yield* engineDriver.generate(input).pipe(Effect.exit, Effect.forkScoped);
      if (mode === "frame") {
        yield* fake.writtenAt(1);
        yield* Effect.sync(() => {
          // The SDK's object has no rate_limit_info, so interpreting it fails.
          void fake.say({ type: "rate_limit_event" });
        });
      }
      const exit = yield* Fiber.join(fiber);
      if (Exit.isSuccess(exit)) throw new Error("The SDK input must fail");
      expect(Cause.hasFails(exit.cause)).toBe(true);
      expect(Cause.hasDies(exit.cause)).toBe(false);
      expect(Cause.squash(exit.cause)).toMatchObject({
        _tag: "ENGINE_UNREADABLE",
        message: "Claude Code couldn't generate an answer",
      });
      expect(fake.state.closed).toBe(true);
    }),
  );
