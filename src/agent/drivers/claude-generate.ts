import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { atHand, type ClaudeDriverDeps } from "./claude.ts";
import { type RunCallback, sdkProcess } from "./claude-process.ts";
import {
  EngineEnded,
  type EngineLauncher,
  EngineStartFailed,
  EngineUnreadable,
  type GeneratedAnswer,
  type GenerateRun,
  type StartFailure,
} from "./engine.ts";

export const claudeGenerate = (config: ClaudeDriverDeps, launcher: EngineLauncher["Service"]) =>
  Effect.fn("Claude.generate")((input: GenerateRun) =>
    Effect.scoped(
      Effect.gen(function* () {
        const tasks = yield* FiberMap.make<number>();
        const invoke = yield* FiberMap.runtimePromise(tasks)();
        let next = 0;
        const run: RunCallback = (effect, signal) => {
          const promise = invoke(++next, effect, { signal });
          promise.catch(() => {});
          return promise;
        };
        const scope = yield* Scope.fork(yield* Effect.scope);
        const failed = yield* Deferred.make<never, StartFailure>();
        const sdk = yield* atHand(config.sdk);
        const engine = sdk.query({
          prompt: (async function* () {
            yield {
              type: "user" as const,
              session_id: "",
              parent_tool_use_id: null,
              message: { role: "user" as const, content: input.prompt },
            };
          })(),
          options: {
            cwd: input.folder,
            env: { ...config.env },
            pathToClaudeCodeExecutable: config.executable,
            model: input.model,
            effort: "low",
            tools: [],
            allowedTools: [],
            mcpServers: {},
            strictMcpConfig: true,
            plugins: [],
            settingSources: [],
            extraArgs: { "disable-slash-commands": null },
            permissionMode: "dontAsk",
            persistSession: false,
            outputFormat: { type: "json_schema", schema: { ...input.schema } },
            canUseTool: async () => ({ behavior: "deny", message: "This run has no tools" }),
            spawnClaudeCodeProcess: (options) =>
              sdkProcess(
                launcher,
                scope,
                run,
                { ...options, cwd: input.folder, env: { ...config.env, ...options.env } },
                (cause) =>
                  Deferred.fail(
                    failed,
                    Schema.is(EngineStartFailed)(cause)
                      ? cause
                      : new EngineEnded({
                          message: "Claude Code stopped",
                          cause,
                          // How it exited, in Matter's own words (`endedReport`).
                          ...(typeof cause === "string" ? { detail: { report: cause } } : {}),
                        }),
                  ).pipe(Effect.asVoid),
                Effect.void,
              ),
          },
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => engine.close()));
        const failedAnswer = (cause: unknown) =>
          cause instanceof EngineEnded || cause instanceof EngineUnreadable
            ? cause
            : new EngineUnreadable({ message: "Claude Code couldn't generate an answer", cause });
        const nextFrame = <A>(step: () => Promise<A>) =>
          Effect.tryPromise({ try: step, catch: failedAnswer });
        return yield* Effect.acquireUseRelease(
          Effect.try({
            try: () => ({ iterator: engine[Symbol.asyncIterator](), done: false, pulling: false }),
            catch: failedAnswer,
          }),
          (reading) =>
            Effect.gen(function* (): Effect.fn.Return<
              GeneratedAnswer,
              EngineEnded | EngineUnreadable
            > {
              let limit: Extract<GeneratedAnswer, { kind: "limit" }> | undefined;
              for (;;) {
                const frame = yield* Effect.callback<
                  Awaited<ReturnType<typeof reading.iterator.next>>,
                  EngineEnded | EngineUnreadable
                >((resume) => {
                  let promise: ReturnType<typeof reading.iterator.next>;
                  try {
                    promise = reading.iterator.next();
                  } catch (cause) {
                    resume(Effect.fail(failedAnswer(cause)));
                    return;
                  }
                  reading.pulling = true;
                  // The native next may outlive interruption. Only its actual
                  // completion permits awaiting return before engine.close.
                  promise.then(
                    (frame) => {
                      reading.pulling = false;
                      resume(Effect.succeed(frame));
                    },
                    (cause) => {
                      reading.pulling = false;
                      resume(Effect.fail(failedAnswer(cause)));
                    },
                  );
                });
                const answer = yield* Effect.try({
                  try: (): GeneratedAnswer | undefined => {
                    if (frame.done) {
                      reading.done = true;
                      return;
                    }
                    const message = frame.value;
                    if (
                      message.type === "rate_limit_event" &&
                      message.rate_limit_info.status === "rejected"
                    )
                      limit = {
                        kind: "limit",
                        ...(message.rate_limit_info.resetsAt === undefined
                          ? {}
                          : { resetsAt: message.rate_limit_info.resetsAt }),
                      };
                    if (message.type === "assistant" && message.error === "rate_limit")
                      limit ??= { kind: "limit" };
                    if (message.type === "result") {
                      if (message.subtype === "success" && !message.is_error)
                        return { kind: "json", value: message.structured_output };
                      if (limit) return limit;
                      throw new EngineUnreadable({
                        message: "Claude Code couldn't generate an answer",
                      });
                    }
                  },
                  catch: failedAnswer,
                });
                if (reading.done) break;
                if (answer) return answer;
              }
              if (limit) return limit;
              return yield* new EngineEnded({ message: "Claude Code ended without an answer" });
            }),
          (reading) => {
            const close = reading.iterator.return;
            if (reading.done || !close) return Effect.void;
            // As Stream.fromAsyncIterable does: return may wait for a pending
            // next, so the scope must reach engine.close without awaiting it.
            return reading.pulling
              ? Effect.sync(() => {
                  void close.call(reading.iterator).catch(() => {});
                })
              : nextFrame(() => close.call(reading.iterator));
          },
        ).pipe(Effect.raceFirst(Deferred.await(failed)));
      }),
    ),
  );
