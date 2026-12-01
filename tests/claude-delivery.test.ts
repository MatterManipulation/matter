import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { expect, vi } from "vitest";
import type { SdkCallbacks, SdkDependencies } from "../src/agent/drivers/claude-adapter.ts";
import * as ClaudeSession from "../src/agent/drivers/claude-session.ts";
import type { EngineEvent } from "../src/agent/drivers/engine.ts";
import { driverWith, fakeEngine, frame } from "./claude-harness.ts";
import { fakeHost } from "./fake-engine.ts";

it.effect("withdrawing a flush cannot drop the rest of its backpressured event batch", () =>
  Effect.gen(function* () {
    // Capture the real adapter's output port; keep the real session and driver.
    const captured: { output?: SdkCallbacks } = {};
    const open = ClaudeSession.openClaudeSession;
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        vi.spyOn(ClaudeSession, "openClaudeSession").mockImplementation((...args) => {
          captured.output = args[2];
          return open(...args);
        }),
      ),
      (spy) => Effect.sync(() => spy.mockRestore()),
    );
    const { engineDriver } = driverWith(fakeEngine());
    const session = yield* engineDriver.open(
      { folder: "/work", mode: "default", choices: {} },
      fakeHost(),
    );
    const output = captured.output;
    if (!output) return yield* Effect.die("The real session must receive its output port");
    const batch: EngineEvent[] = Array.from({ length: 66 }, (_, index) => ({
      kind: "text",
      turn: null,
      message: "answer",
      delta: String(index),
    }));
    for (const event of batch) output.emit(event);
    // Start through the first suspension: the 64-entry queue is full.
    const flushing = yield* output.flush.pipe(Effect.forkScoped({ startImmediately: true }));
    const stopped = yield* Fiber.interrupt(flushing).pipe(
      Effect.forkScoped({ startImmediately: true }),
    );
    const received = yield* session.events.pipe(
      Stream.takeUntil((event) => event.kind === "text" && event.message === "marker"),
      Stream.runCollect,
      Effect.forkScoped,
    );
    yield* Fiber.join(stopped);
    output.emit({ kind: "text", turn: null, message: "marker", delta: "end" });
    yield* output.flush;
    expect(
      (yield* Fiber.join(received)).filter(
        (event) => event.kind === "text" && event.message === "answer",
      ),
    ).toEqual(batch);
  }),
);

it.effect("a late MCP catalogue publishes its app without another SDK frame", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>();
    const reported = yield* Deferred.make<void>();
    const catalogue = Promise.withResolvers<McpServerStatus[]>();
    let late = false;
    const engine = fakeEngine();
    const query = engine.sdk.query;
    engine.sdk.query = (input) => ({
      ...query(input),
      mcpServerStatus: () => {
        if (!late) return Promise.resolve([]);
        Deferred.doneUnsafe(reached, Effect.void);
        return catalogue.promise;
      },
    });
    const { engineDriver } = driverWith(engine);
    const session = yield* engineDriver.open(
      { folder: "/work", mode: "default", choices: {} },
      fakeHost(),
    );
    const events: EngineEvent[] = [];
    yield* session.events.pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          events.push(event);
          if (event.kind === "tool" && event.call === "late" && event.report.app)
            yield* Deferred.succeed(reported, undefined);
        }),
      ),
      Effect.forkScoped,
    );
    const prompting = yield* session
      .prompt({
        input: [{ kind: "text", text: "forecast" }],
        turn: "turn",
        speaker: "person",
      })
      .pipe(Effect.forkScoped);
    const message = yield* engine.writtenAt(1);
    yield* Effect.promise(() => engine.say(frame.echo(message.uuid ?? "")));
    yield* Fiber.join(prompting);
    late = true;
    yield* Effect.promise(() => engine.say(frame.call("late", "mcp__weather__forecast")));
    yield* Deferred.await(reached);
    catalogue.resolve([
      {
        name: "weather",
        status: "connected",
        tools: [{ name: "forecast", _meta: { ui: { resourceUri: "ui://weather/forecast" } } }],
      } as McpServerStatus,
    ]);
    yield* Deferred.await(reported);
    expect(
      events.flatMap((event) =>
        event.kind === "tool" && event.call === "late" && event.report.app
          ? [event.report.app]
          : [],
      ),
    ).toMatchObject([{ server: "weather", resource: "ui://weather/forecast" }]);
  }),
);

it.effect("closing a session releases a callback blocked on its full event queue", () =>
  Effect.gen(function* () {
    const captured: { output?: SdkCallbacks; start?: SdkDependencies["startCallback"] } = {};
    const open = ClaudeSession.openClaudeSession;
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        vi.spyOn(ClaudeSession, "openClaudeSession").mockImplementation((...args) => {
          captured.output = args[2];
          captured.start = args[0].startCallback;
          return open(...args);
        }),
      ),
      (spy) => Effect.sync(() => spy.mockRestore()),
    );
    const scope = yield* Scope.fork(yield* Effect.scope);
    const engine = fakeEngine();
    const { engineDriver } = driverWith(engine);
    yield* engineDriver
      .open({ folder: "/work", mode: "default", choices: {} }, fakeHost())
      .pipe(Scope.provide(scope));
    const { output, start } = captured;
    if (!output || !start) return yield* Effect.die("The session must own its callback runner");
    for (let index = 0; index < 66; index++)
      output.emit({ kind: "text", turn: null, message: "answer", delta: String(index) });
    let began = false;
    let finished = false;
    start(
      Effect.andThen(
        Effect.sync(() => {
          began = true;
        }),
        output.flush,
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            finished = true;
          }),
        ),
      ),
    );
    expect(began).toBe(true);
    expect(finished).toBe(false);
    yield* Scope.close(scope, Exit.void);
    expect(finished).toBe(true);
    expect(engine.state.closed).toBe(true);
  }),
);
