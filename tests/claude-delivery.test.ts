import type { McpServerStatus, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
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
import { rowOf } from "../src/agent/helper-rows.ts";
import { publicState } from "../src/agent/public-agent.ts";
import { agentStandingOf } from "../src/sdk/agent-state.ts";
import { driverWith, fakeEngine, fixture, frame } from "./claude-harness.ts";
import { fakeHost } from "./fake-engine.ts";
import { sessionHarness } from "./session-harness.ts";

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

it.effect(
  "a Claude prompt whose replay echo is missing ends its turn, marks its row done, and lets a following message start a turn",
  () =>
    Effect.gen(function* () {
      const engine = fakeEngine();
      const { engineDriver } = driverWith(engine);
      const h = yield* sessionHarness({}, { deps: { engine: "claude", driver: engineDriver } });
      // Non-person prompt (as a subagent task or thread message sends).
      const sending = yield* Effect.forkScoped(
        h.session.fromMatter({
          kind: "matter",
          id: "m-1",
          writer: { kind: "matter" },
          text: "What is 17*23?",
        }),
      );
      const first = yield* engine.writtenAt(1);
      const steps = fixture("no-echo");
      const recordedUuid = steps.find((step) => "wrote" in step)?.wrote ?? "";
      const sdkFrames = steps.flatMap((step) =>
        "sdk" in step
          ? [
              JSON.parse(
                JSON.stringify(step.sdk).replaceAll(recordedUuid, first.uuid ?? ""),
              ) as SDKMessage,
            ]
          : [],
      );
      for (const sdkFrame of sdkFrames) yield* Effect.promise(() => engine.say(sdkFrame));
      yield* h.whenEntry((entry) => entry.kind === "turn");
      const view = yield* h.whenView((now) => !now.running);
      const entries = yield* h.session.transcript();
      expect(view.running).toBe(false);
      expect(agentStandingOf(publicState(view, false))).toBeUndefined();
      expect(
        rowOf({ helper: "h1", description: "Multiply", resumed: false }, view, entries),
      ).toMatchObject({
        state: "done",
        report: "391",
      });
      yield* Fiber.join(sending);
      // A following message after the turn ends starts a new turn.
      const next = yield* Effect.forkScoped(h.session.send({ id: "u-next", text: "Now add 1" }));
      const second = yield* engine.writtenAt(2);
      expect(second.priority).toBeUndefined();
      yield* Effect.promise(() => engine.say(frame.result([second.uuid ?? ""])));
      yield* Fiber.join(next);
      yield* h.whenView((now) => !now.running);
      expect(h.of("turn")).toHaveLength(2);
    }),
);

it.effect(
  "a follow-up sent while an un-echoed Claude prompt is still streaming steers into that turn",
  () =>
    Effect.gen(function* () {
      const engine = fakeEngine();
      const { engineDriver } = driverWith(engine);
      const h = yield* sessionHarness({}, { deps: { engine: "claude", driver: engineDriver } });
      const sending = yield* Effect.forkScoped(
        h.session.fromMatter({
          kind: "matter",
          id: "m-1",
          writer: { kind: "matter" },
          text: "What is 17*23?",
        }),
      );
      const first = yield* engine.writtenAt(1);
      const steps = fixture("no-echo");
      const recordedUuid = steps.find((step) => "wrote" in step)?.wrote ?? "";
      const sdkFrames = steps.flatMap((step) =>
        "sdk" in step
          ? [
              JSON.parse(
                JSON.stringify(step.sdk).replaceAll(recordedUuid, first.uuid ?? ""),
              ) as SDKMessage,
            ]
          : [],
      );
      for (const sdkFrame of sdkFrames.slice(0, -1))
        yield* Effect.promise(() => engine.say(sdkFrame));
      yield* h.whenEntry((entry) => entry.kind === "start");
      const steering = yield* Effect.forkScoped(
        h.session.send({ id: "u-steer", text: "Double-check" }),
      );
      const steer = yield* engine.writtenAt(2);
      expect(steer.priority).toBe("next");
      const finalResult = sdkFrames.at(-1) as SDKMessage & { user_message_uuids?: string[] };
      yield* Effect.promise(() =>
        engine.say({
          ...finalResult,
          user_message_uuids: [...(finalResult.user_message_uuids ?? []), steer.uuid ?? ""],
        } as SDKMessage),
      );
      yield* Fiber.join(sending);
      yield* Fiber.join(steering);
      yield* h.whenEntry((entry) => entry.kind === "turn");
      yield* h.whenView((now) => !now.running);
      expect(h.of("turn")).toHaveLength(1);
    }),
);
