import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import { EngineLauncher, type Launch } from "../src/agent/drivers/engine.ts";
import { piDriver } from "../src/agent/drivers/pi.ts";
import { PI_GATE_COMMAND } from "../src/agent/drivers/pi-gate.ts";

const input = {
  folder: "/empty",
  prompt: "Choose",
  model: "provider/catalogue-model",
  schema: { type: "object" },
};
for (const mode of ["answer", "failed", "interrupt"] as const)
  it.effect(`Pi generation: ${mode}`, () =>
    Effect.gen(function* () {
      const output = yield* Queue.unbounded<Uint8Array>();
      const writes = yield* Queue.unbounded<Record<string, unknown>>();
      const released = yield* Deferred.make<void>();
      let launch: Launch | undefined;
      const driver = yield* piDriver({
        binary: "/pi",
        version: "1.5.0",
        env: {},
        sessions: "/sessions",
      }).pipe(
        Effect.provideService(EngineLauncher, {
          launch: (spec) =>
            Effect.gen(function* () {
              launch = spec;
              yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
              return {
                output: Stream.fromQueue(output),
                exited: Effect.never,
                track: Effect.void,
                write: (bytes) =>
                  Effect.gen(function* () {
                    const record = JSON.parse(String(bytes));
                    // Pi lists Matter's gate from the file its launch named.
                    const gate = spec.args[spec.args.indexOf("--extension") + 1];
                    const data =
                      record.type === "get_commands"
                        ? { commands: [{ name: PI_GATE_COMMAND, sourceInfo: { path: gate } }] }
                        : undefined;
                    if (!data) yield* Queue.offer(writes, record);
                    yield* Queue.offer(
                      output,
                      Buffer.from(
                        `${JSON.stringify({ type: "response", id: record.id, success: true, ...(data ? { data } : {}) })}\n`,
                      ),
                    );
                  }),
              };
            }),
        }),
      );
      expect(driver.generate).toBeTypeOf("function");
      const fiber = yield* Effect.forkScoped(driver.generate(input));
      const prompt = yield* Queue.take(writes);
      expect(prompt.type).toBe("prompt");
      expect(prompt.message).toContain(JSON.stringify(input.schema));
      expect(launch?.args).toEqual(
        expect.arrayContaining([
          "--no-tools",
          "--no-extensions",
          "--no-skills",
          "--no-mcp",
          "--no-session",
          "--no-approve",
          "--model",
          input.model,
        ]),
      );
      expect(JSON.stringify(launch)).not.toContain("Bearer");
      if (mode === "interrupt") yield* Fiber.interrupt(fiber);
      else {
        const message = {
          role: "assistant",
          content: [{ type: "text", text: "raw JSON" }],
          stopReason: mode === "failed" ? "error" : "stop",
          ...(mode === "failed" ? { errorMessage: "429 rate limit exceeded" } : {}),
        };
        yield* Queue.offer(
          output,
          Buffer.from(
            `${JSON.stringify({ type: "message_end", message })}\n${JSON.stringify({ type: "agent_end", messages: [message] })}\n`,
          ),
        );
        // A failure in Pi's words stays a failure, even one that reads like a limit.
        const exit = yield* Fiber.await(fiber);
        if (mode === "failed")
          expect(exit).toMatchObject({
            _tag: "Failure",
            cause: {
              reasons: [
                {
                  error: { _tag: "ENGINE_REFUSED", detail: { report: "429 rate limit exceeded" } },
                },
              ],
            },
          });
        else
          expect(exit).toMatchObject({
            _tag: "Success",
            value: { kind: "text", text: "raw JSON" },
          });
      }
      yield* Deferred.await(released);
    }),
  );
