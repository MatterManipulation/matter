import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { codexDriver } from "../src/agent/drivers/codex.ts";
import { EngineLauncher } from "../src/agent/drivers/engine.ts";
import { MODELS, PROBE_SKILL } from "./codex-fixtures.ts";
export interface Line {
  id: number;
  method: string;
  params: Record<string, unknown>;
}
export type Answers = Record<string, ((params: Record<string, unknown>) => unknown) | null>;
export const server = Effect.fn(function* (answers: Answers = {}) {
  const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const requests = yield* Queue.unbounded<Line>();
  const replies = yield* Queue.unbounded<{ id: number; result?: unknown }>();
  const launches = yield* Queue.unbounded<{
    command: string;
    args: readonly string[];
    cwd: string;
    env: Readonly<Record<string, string | undefined>>;
  }>();
  const released = yield* Deferred.make<void>();
  const exited = yield* Deferred.make<{ code: number | null; signal: string | null }>();
  const looked = yield* Queue.unbounded<void>();
  const written: Line[] = [];
  let stalled = false;
  const say = (line: unknown) =>
    Queue.offer(output, new TextEncoder().encode(`${JSON.stringify(line)}\n`)).pipe(Effect.asVoid);
  const script: Answers = {
    initialize: () => ({}),
    "thread/start": () => ({
      thread: { id: "thread" },
      model: "gpt-6-luna",
      reasoningEffort: "low",
      serviceTier: null,
    }),
    "model/list": () => ({ data: MODELS, nextCursor: null }),
    "account/read": () => ({
      account: { type: "chatgpt", email: "person@example.com" },
      requiresOpenaiAuth: true,
    }),
    "config/read": () => ({
      config: { model: "gpt-6-luna", model_reasoning_effort: "xhigh", service_tier: "fast" },
      origins: {},
    }),
    "skills/list": () => ({ data: [{ skills: [PROBE_SKILL] }] }),
    "mcpServerStatus/list": () => ({ data: [], nextCursor: null }),
    "account/rateLimits/read": () => ({
      rateLimits: { limitId: "codex" },
      rateLimitsByLimitId: null,
    }),
    "turn/interrupt": () => ({}),
    "thread/compact/start": () => ({}),
    ...answers,
  };
  const launcher: EngineLauncher["Service"] = {
    launch: (launch) =>
      Effect.gen(function* () {
        yield* Queue.offer(launches, launch);
        yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
        return {
          output: Stream.fromQueue(output),
          exited: Deferred.await(exited),
          track: Queue.offer(looked, undefined).pipe(Effect.asVoid),
          write: (bytes) =>
            Effect.gen(function* () {
              if (stalled) return yield* Effect.never;
              const line = JSON.parse(String(bytes));
              if (!line.method) {
                yield* Queue.offer(replies, line);
                return;
              }
              written.push(line);
              if (line.id === undefined) return;
              yield* Queue.offer(requests, line);
              const answer = script[line.method];
              if (answer) {
                const result = yield* Effect.try({
                  try: () => answer(line.params),
                  catch: (cause) => cause,
                }).pipe(Effect.result);
                if (result._tag === "Success") yield* say({ id: line.id, result: result.success });
                else
                  yield* say({
                    id: line.id,
                    error: {
                      code: -32600,
                      message: result.failure instanceof Error ? result.failure.message : "Refused",
                    },
                  });
              }
            }),
        };
      }),
  };
  const request = (method: string) =>
    Effect.gen(function* () {
      for (;;) {
        const line = yield* Queue.take(requests);
        if (line.method === method) return line;
      }
    });
  return {
    driver: yield* codexDriver({
      binary: "/codex",
      version: "0.167.0",
      env: { PATH: "/bin" },
    }).pipe(Effect.provideService(EngineLauncher, launcher)),
    written,
    request,
    replies,
    launches,
    released,
    looked,
    say,
    answer: (id: number, result: unknown) => say({ id, result }),
    refuse: (id: number, message: string) => say({ id, error: { code: -32600, message } }),
    exit: (report: string) =>
      Deferred.succeed(exited, {
        code: Number(/code (\d+)/.exec(report)?.[1] ?? 0),
        signal: /ended by (\w+)/.exec(report)?.[1] ?? null,
      }),
    close: Queue.end(output),
    stall: Effect.sync(() => {
      stalled = true;
    }),
  };
});
