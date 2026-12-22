import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { getSessionInfo, query } from "@anthropic-ai/claude-agent-sdk";
import { it } from "@effect/vitest";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vitest";
import { claudeDriver } from "../src/agent/drivers/claude.ts";
import type { SdkCallbacks, SdkDependencies } from "../src/agent/drivers/claude-adapter.ts";
import { sdkProcess } from "../src/agent/drivers/claude-process.ts";
import type { Sdk } from "../src/agent/drivers/claude-sdk.ts";
import * as ClaudeSession from "../src/agent/drivers/claude-session.ts";
import type { EngineEvent, EngineFirstUse, Use } from "../src/agent/drivers/engine.ts";
import { EngineLauncher, usedFor } from "../src/agent/drivers/engine.ts";
import { driverWith, fakeEngine, frame, limit } from "./claude-harness.ts";
import { fakeHost, sdkSource } from "./fake-engine.ts";

it.effect("a failed set_model at startup names the step and keeps SDK details private", () =>
  Effect.gen(function* () {
    const engine = fakeEngine({
      models: [{ value: "opus", displayName: "Opus", description: "" }],
    });
    const query = engine.sdk.query;
    engine.sdk.query = (input) => ({
      ...query(input),
      setModel: async () => {
        throw Object.assign(new Error("private provider detail"), {
          errorClass: "control_request_failed",
        });
      },
    });
    const failure = yield* Effect.flip(
      driverWith(engine).engineDriver.open(
        { folder: "/work", mode: "default", choices: { model: "opus" } },
        fakeHost(),
      ),
    );
    expect(failure).toMatchObject({
      _tag: "ENGINE_UNREADABLE",
      message: "Claude Code couldn't select this model",
      cause: { request: "set_model" },
    });
  }),
);

it.effect("Claude keeps an explicit Haiku choice when starting in default and entering Plan", () =>
  Effect.gen(function* () {
    const engine = fakeEngine({
      models: [
        {
          value: "haiku",
          displayName: "Haiku",
          description: "",
          resolvedModel: "claude-haiku-5-5",
        },
      ],
    });
    const query = engine.sdk.query;
    let runningModel: string | undefined;
    // Claude Code 2.1.325 routes the Haiku alias to Sonnet in Plan.
    // Its catalogue's resolved ID selects Haiku itself.
    engine.sdk.query = (input) => {
      const sdk = query(input);
      let selected = input.options.model;
      let plan = input.options.permissionMode === "plan";
      const resolve = () =>
        selected === "haiku" ? (plan ? "claude-sonnet-5-5" : "claude-haiku-5-5") : selected;
      runningModel = resolve();
      return {
        ...sdk,
        setPermissionMode: async (next) => {
          await sdk.setPermissionMode(next);
          plan = next === "plan";
          runningModel = resolve();
        },
        setModel: async (next) => {
          await sdk.setModel(next);
          selected = next;
          runningModel = resolve();
        },
      };
    };
    const session = yield* driverWith(engine).engineDriver.open(
      { folder: "/work", mode: "default", choices: { model: "haiku" } },
      fakeHost(),
    );
    expect(runningModel).toBe("claude-haiku-5-5");
    yield* session.setMode("plan");
    expect(runningModel).toBe("claude-haiku-5-5");
    expect((yield* session.catalogue).mode).toBe("plan");
  }),
);

it.effect("Claude accepts only the running model's own efforts, including a new level", () =>
  Effect.gen(function* () {
    const models: ModelInfo[] = [
      { value: "default", displayName: "Default", description: "", resolvedModel: "claude-opus" },
      {
        value: "opus",
        displayName: "Opus",
        description: "",
        resolvedModel: "claude-opus",
        supportsEffort: true,
        supportedEffortLevels: ["low", "future"] as ModelInfo["supportedEffortLevels"],
      },
      {
        value: "sonnet",
        displayName: "Sonnet",
        description: "",
        supportsEffort: true,
        supportedEffortLevels: ["high"],
      },
    ];
    const engine = fakeEngine({ models });
    const { engineDriver } = driverWith(engine);
    const session = yield* engineDriver.open(
      { folder: "/work", mode: "default", choices: {} },
      fakeHost(),
    );
    const effort = () =>
      Effect.map(session.catalogue, (catalogue) =>
        catalogue.options.find((option) => option.id === "effort"),
      );
    expect((yield* effort())?.values.map((value) => value.value)).toEqual(["low", "future"]);
    yield* session.setOption({ id: "effort", value: "future" });
    expect((yield* effort())?.current).toBe("future");
    expect(yield* Effect.flip(session.setOption({ id: "effort", value: "high" }))).toMatchObject({
      _tag: "OPTION_REFUSED",
      message: "Claude has no effort high",
    });
    yield* session.setOption({ id: "model", value: "sonnet" });
    expect(yield* Effect.flip(session.setOption({ id: "effort", value: "future" }))).toMatchObject({
      _tag: "OPTION_REFUSED",
      message: "Claude has no effort future",
    });
    yield* session.setOption({ id: "effort", value: "high" });
    yield* session.setOption({ id: "effort", value: "default" });
    expect((yield* effort())?.current).toBe("default");
    expect(engine.calls).toEqual([
      ["applyFlagSettings", { effortLevel: "future" }],
      ["applyFlagSettings", { effortLevel: "high" }],
      ["applyFlagSettings", { effortLevel: null }],
    ]);
  }),
);

it.effect(
  "Claude's catalogue, open, fork and quick answer take only the SDK at hand: with none, each fails in words saying it gets ready when used, downloading nothing and starting nothing",
  () =>
    Effect.gen(function* () {
      const engine = fakeEngine();
      let downloads = 0;
      const { engineDriver, processes } = driverWith(engine, undefined, {
        sdk: {
          download: () =>
            Effect.sync(() => {
              downloads += 1;
              return engine.sdk;
            }),
          here: Effect.succeed(Option.none()),
        },
      });
      const listed = yield* Effect.flip(engineDriver.catalogue({ folder: "/work", mode: "plan" }));
      expect(listed._tag).toBe("ENGINE_UNTIL_USED");
      const opened = yield* Effect.flip(
        engineDriver
          .open({ folder: "/work", mode: "default", choices: {} }, fakeHost())
          .pipe(Effect.scoped),
      );
      expect(opened).toMatchObject({
        _tag: "ENGINE_START_FAILED",
        message: "Claude gets ready when you send it a message",
      });
      expect([downloads, processes.started.length, engine.state.started]).toEqual([0, 0, false]);
      expect(yield* engineDriver.firstUse?.ready ?? Effect.succeed(true)).toBe(false);
    }),
);

it.effect(
  "a standalone catalogue writes no session, starts no MCP server, loads settings, and releases its processes",
  () =>
    Effect.gen(function* () {
      const read = fakeEngine({
        commands: [{ name: "review", description: "Review a change", argumentHint: "<pr>" }],
      });
      const { engineDriver, processes } = driverWith(read);
      const catalogue = yield* engineDriver.catalogue({ folder: "/work", mode: "plan" });
      expect(catalogue).toMatchObject({
        mode: "plan",
        commands: [{ name: "review", hint: "<pr>" }],
      });
      // The conversation's own settings, so the list is the one it gets; and
      // no MCP server but those passed, of which none is (`--strict-mcp-config`).
      expect(read.options).toMatchObject({
        settingSources: ["user", "project", "local"],
        strictMcpConfig: true,
        persistSession: false,
      });
      expect(read.options?.plugins).toBeUndefined();
      expect(read.options?.mcpServers).toBeUndefined();
      expect(read.written).toEqual([]);
      expect(read.state.closed).toBe(true);
      expect(processes.started.map((process) => process.ended)).toEqual([true, true]);
      const talk = fakeEngine();
      yield* driverWith(talk).engineDriver.open(
        { folder: "/work", mode: "default", choices: {} },
        fakeHost(),
      );
      expect(talk.options?.settingSources).toEqual(["user", "project", "local"]);
      expect(talk.options?.strictMcpConfig).toBeUndefined();
    }),
);

it.effect(
  "under an organisation's MCP policy, reading what Claude offers leaves that policy's servers to it",
  () =>
    Effect.gen(function* () {
      const folder = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "managed-mcp-")));
      yield* Effect.addFinalizer(() => Effect.promise(() => rm(folder, { recursive: true })));
      const policy = join(folder, "managed-mcp.json");
      yield* Effect.promise(() => writeFile(policy, JSON.stringify({ mcpServers: {} })));
      const read = fakeEngine();
      yield* driverWith(read, undefined, { managedMcp: policy }).engineDriver.catalogue({
        folder: "/work",
        mode: "default",
      });
      // Claude exits on the strict flag when the policy names servers none
      // passed: the organisation's servers are its policy to start.
      expect(read.options?.strictMcpConfig).toBeUndefined();
      expect(read.options?.settingSources).toEqual(["user", "project", "local"]);
    }).pipe(Effect.scoped),
);

it.effect("the launcher's exit ends a turn even while the SDK reader is waiting", () =>
  Effect.gen(function* () {
    const exited = yield* Deferred.make<{ code: number | null; signal: string | null }>();
    const released = yield* Ref.make(false);
    const engine = fakeEngine();
    const launcher: EngineLauncher["Service"] = {
      launch: (launch) =>
        Effect.gen(function* () {
          if (launch.args[0] === "auth")
            return {
              output: Stream.make(Buffer.from('{"loggedIn":true}')),
              write: () => Effect.void,
              exited: Effect.succeed({ code: 0, signal: null }),
              track: Effect.void,
            };
          yield* Effect.addFinalizer(() => Ref.set(released, true));
          return {
            output: Stream.fromEffect(Deferred.await(exited)).pipe(Stream.drain),
            write: () => Effect.void,
            exited: Deferred.await(exited),
            track: Effect.void,
          };
        }),
    };
    const driver = yield* claudeDriver({
      executable: "/claude",
      version: "2.1.319",
      env: {},
      identifying: yield* Semaphore.make(1),
      sdk: sdkSource(engine.sdk),
      linkSkills: Effect.void,
    }).pipe(Effect.provideService(EngineLauncher, launcher));
    const session = yield* driver.open(
      { folder: "/work", mode: "default", choices: {} },
      fakeHost(),
    );
    const events: EngineEvent[] = [];
    const reading = yield* session.events.pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          events.push(event);
        }),
      ),
      Effect.flip,
      Effect.forkScoped,
    );
    const prompting = yield* session
      .prompt({ input: [{ kind: "text", text: "hello" }], turn: "turn-1", speaker: "person" })
      .pipe(Effect.forkScoped);
    const message = yield* engine.writtenAt(1);
    yield* Effect.promise(() => engine.say(frame.echo(message.uuid ?? "")));
    yield* Fiber.join(prompting);
    yield* Deferred.succeed(exited, { code: 7, signal: null });
    expect(yield* Fiber.join(reading)).toMatchObject({
      _tag: "ENGINE_ENDED",
      detail: { report: "it exited with code 7" },
    });
    expect(events.at(-1)).toMatchObject({
      kind: "turn-ended",
      turn: "turn-1",
      end: { outcome: "failed" },
    });
    expect(yield* Ref.get(released)).toBe(true);
    expect(engine.state.closed).toBe(true);
  }),
);

it.effect("interrupting open releases a launch while the caller's scope stays open", () =>
  Effect.gen(function* () {
    const launching = yield* Deferred.make<void>();
    const released = yield* Ref.make(false);
    const engine = fakeEngine();
    const launcher: EngineLauncher["Service"] = {
      launch: (launch) =>
        Effect.gen(function* () {
          if (launch.args[0] === "auth")
            return {
              output: Stream.make(Buffer.from('{"loggedIn":true}')),
              write: () => Effect.void,
              exited: Effect.succeed({ code: 0, signal: null }),
              track: Effect.void,
            };
          yield* Effect.addFinalizer(() => Ref.set(released, true));
          yield* Deferred.succeed(launching, undefined);
          return yield* Effect.never;
        }),
    };
    const driver = yield* claudeDriver({
      executable: "/claude",
      version: "2.1.319",
      env: {},
      identifying: yield* Semaphore.make(1),
      sdk: sdkSource(engine.sdk),
      linkSkills: Effect.void,
    }).pipe(Effect.provideService(EngineLauncher, launcher));
    const session = yield* driver
      .open({ folder: "/work", mode: "default", choices: {} }, fakeHost())
      .pipe(Effect.forkScoped);
    yield* Deferred.await(launching);
    yield* Fiber.interrupt(session);
    expect(yield* Ref.get(released)).toBe(true);
    expect(engine.state.closed).toBe(true);
  }),
);

it.effect("closing the session settles a prompt still awaiting the SDK's acknowledgement", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    const engine = fakeEngine();
    const { engineDriver } = driverWith(engine);
    const session = yield* engineDriver
      .open({ folder: "/work", mode: "default", choices: {} }, fakeHost())
      .pipe(Scope.provide(scope));
    const prompting = yield* session
      .prompt({ input: [{ kind: "text", text: "hello" }], turn: "pending", speaker: "person" })
      .pipe(Effect.flip, Effect.forkScoped);
    yield* engine.writtenAt(1);
    yield* Scope.close(scope, Exit.void);
    expect(yield* Fiber.join(prompting)).toMatchObject({ _tag: "ENGINE_ENDED" });
    expect(engine.state.closed).toBe(true);
  }),
);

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
  "before Claude's first start downloads its SDK, it asks who is signed in: nobody, and nothing downloads",
  () =>
    Effect.gen(function* () {
      const engine = fakeEngine();
      const loads: unknown[] = [];
      const source = (here: boolean) => ({
        download: (use: Use) =>
          Effect.sync(() => {
            loads.push(use);
            return engine.sdk;
          }),
        here: Effect.succeed(here ? Option.some(engine.sdk) : Option.none()),
      });
      const prepare = (driver: { firstUse?: EngineFirstUse }) =>
        driver.firstUse?.prepare(usedFor("send")) ?? Effect.die("Claude readies its SDK");
      const signedOut = driverWith(engine, { loggedIn: false }, { sdk: source(false) });
      const refused = yield* Effect.flip(prepare(signedOut.engineDriver));
      expect(refused).toMatchObject({ _tag: "ENGINE_SIGNED_OUT" });
      expect(loads).toEqual([]);
      // Signed in, it downloads for the use; with a copy at hand, it asks nothing at all.
      const signedIn = driverWith(engine, undefined, { sdk: source(false) });
      // Its work gone while Claude answered (`still` says none): nothing downloads.
      const gone = driverWith(engine, undefined, { sdk: source(false) }).engineDriver;
      expect(
        yield* gone.firstUse?.prepare(usedFor("send"), Effect.succeed(undefined)) ??
          Effect.die("Claude readies its SDK"),
      ).toBe(false);
      expect(loads).toEqual([]);
      yield* prepare(signedIn.engineDriver);
      expect(loads).toEqual([usedFor("send")]);
      const atHand = driverWith(engine, { loggedIn: false }, { sdk: source(true) });
      yield* prepare(atHand.engineDriver);
      expect([loads.length, atHand.processes.started.length]).toEqual([1, 0]);
    }),
);

it.effect("sdkProcess delivers final stdout output before closing stdout or reporting exit", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    const chunks = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const exited = yield* Deferred.make<{ code: number | null; signal: string | null }>();
    const ready = yield* Deferred.make<void>();
    const failed = yield* Deferred.make<unknown>();
    const order: string[] = [];
    const launcher: EngineLauncher["Service"] = {
      launch: () =>
        Effect.succeed({
          output: Stream.fromQueue(chunks),
          write: () => Effect.void,
          exited: Deferred.await(exited),
          track: Effect.void,
        }),
    };
    const tasks = yield* FiberMap.make<string>();
    const runTask = yield* FiberMap.runtimePromise(tasks)();
    let next = 0;
    const run = <A, E>(effect: Effect.Effect<A, E>, signal?: AbortSignal) => {
      const promise = runTask(`sdk-${++next}`, effect, { signal });
      promise.catch(() => {});
      return promise;
    };
    const child = sdkProcess(
      launcher,
      scope,
      run,
      {
        command: "/claude",
        args: [],
        cwd: "/work",
        env: {},
        signal: new AbortController().signal,
      },
      (cause) =>
        Effect.sync(() => {
          order.push("failed");
        }).pipe(Effect.andThen(Deferred.succeed(failed, cause)), Effect.asVoid),
      Deferred.succeed(ready, undefined).pipe(Effect.asVoid),
    );
    const received: string[] = [];
    const stdoutEnded = yield* Deferred.make<void>();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      order.push("data");
      received.push(chunk);
    });
    child.stdout.once("end", () => {
      order.push("end");
      Deferred.doneUnsafe(stdoutEnded, Exit.void);
    });
    child.once("exit", () => {
      order.push("exit");
    });

    yield* Deferred.await(ready);
    const payload =
      '{"type":"result","is_error":true,"startup_failure_reason":"gateway_signin_required","errors":["Sign in required"]}\n';
    // Process exits while its last stdout chunk is still draining.
    yield* Deferred.succeed(exited, { code: 1, signal: null });
    yield* Queue.offer(chunks, Buffer.from(payload));
    yield* Queue.end(chunks);

    yield* Deferred.await(stdoutEnded);
    expect(yield* Deferred.await(failed)).toBe("it exited with code 1");
    expect(received.join("")).toBe(payload);
    expect(order.indexOf("data")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("data")).toBeLessThan(order.indexOf("end"));
    expect(order.indexOf("exit")).toBeLessThan(order.indexOf("failed"));
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect(
  "sdkProcess still reports exit when a descendant keeps child.output open past the drain limit",
  () =>
    Effect.gen(function* () {
      const scope = yield* Scope.fork(yield* Effect.scope);
      const exited = yield* Deferred.make<{ code: number | null; signal: string | null }>();
      const ready = yield* Deferred.make<void>();
      const failed = yield* Deferred.make<unknown>();
      const launcher: EngineLauncher["Service"] = {
        launch: () =>
          Effect.succeed({
            output: Stream.never,
            write: () => Effect.void,
            exited: Deferred.await(exited),
            track: Effect.void,
          }),
      };
      const tasks = yield* FiberMap.make<string>();
      const runTask = yield* FiberMap.runtimePromise(tasks)();
      let next = 0;
      const run = <A, E>(effect: Effect.Effect<A, E>, signal?: AbortSignal) => {
        const promise = runTask(`sdk-${++next}`, effect, { signal });
        promise.catch(() => {});
        return promise;
      };
      sdkProcess(
        launcher,
        scope,
        run,
        {
          command: "/claude",
          args: [],
          cwd: "/work",
          env: {},
          signal: new AbortController().signal,
        },
        (cause) => Deferred.succeed(failed, cause).pipe(Effect.asVoid),
        Deferred.succeed(ready, undefined).pipe(Effect.asVoid),
      );
      yield* Deferred.await(ready);
      yield* Deferred.succeed(exited, { code: 7, signal: null });
      yield* TestClock.adjust("500 millis");
      expect(yield* Deferred.await(failed)).toBe("it exited with code 7");
      yield* Scope.close(scope, Exit.void);
    }),
);

it.live(
  "the real Claude SDK message reader over sdkProcess delivers a startup-failure result written just before exit to the driver",
  () =>
    Effect.gen(function* () {
      const runWithResult = (resultFrame: Record<string, unknown>) =>
        Effect.scoped(
          Effect.gen(function* () {
            const chunks = yield* Queue.unbounded<Uint8Array, Cause.Done>();
            const exited = yield* Deferred.make<{ code: number | null; signal: string | null }>();
            const launcher: EngineLauncher["Service"] = {
              launch: (launch) =>
                Effect.gen(function* () {
                  if (launch.args[0] === "auth")
                    return {
                      output: Stream.make(Buffer.from('{"loggedIn":true,"email":"a@example.com"}')),
                      write: () => Effect.void,
                      exited: Effect.succeed({ code: 0, signal: null }),
                      track: Effect.void,
                    };
                  // Model a child that writes its startup-failure result and exits immediately
                  // when the SDK sends its initialize control request.
                  return {
                    output: Stream.fromQueue(chunks),
                    write: () =>
                      Effect.gen(function* () {
                        yield* Deferred.succeed(exited, { code: 1, signal: null });
                        yield* Queue.offer(chunks, Buffer.from(`${JSON.stringify(resultFrame)}\n`));
                        yield* Queue.end(chunks);
                      }),
                    exited: Deferred.await(exited),
                    track: Effect.void,
                  };
                }),
            };
            const driver = yield* claudeDriver({
              executable: "/claude",
              version: "2.1.319",
              env: {},
              identifying: yield* Semaphore.make(1),
              // The dev dependency's own SDK, as a home's copy serves it.
              sdk: sdkSource({ query, getSessionInfo } as Sdk),
              linkSkills: Effect.void,
            }).pipe(Effect.provideService(EngineLauncher, launcher));
            return yield* Effect.flip(
              driver.open({ folder: "/work", mode: "default", choices: {} }, fakeHost()),
            );
          }),
        );

      const gateway = yield* runWithResult({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        startup_failure_reason: "gateway_signin_required",
        errors: ["Gateway sign-in required"],
      });
      expect(gateway).toMatchObject({ _tag: "ENGINE_SIGNED_OUT" });

      const org = yield* runWithResult({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        startup_failure_reason: "org_config_refused",
        errors: ["Your organization does not allow Claude Code."],
      });
      expect(org).toMatchObject({
        _tag: "ENGINE_REFUSED",
        message: "Your organization does not allow Claude Code.",
        guidance: "Sign in again or ask your admin.",
      });

      const tooOld = yield* runWithResult({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        startup_failure_reason: "cli_version_too_old",
        errors: [
          "It looks like your version of Claude Code (2.0.0) needs an update.\nA newer version (2.1.0 or higher) is required to continue.",
        ],
      });
      expect(tooOld).toMatchObject({
        _tag: "ENGINE_TOO_OLD",
        message:
          "It looks like your version of Claude Code (2.0.0) needs an update.\nA newer version (2.1.0 or higher) is required to continue.",
        guidance: "Update Claude Code in Settings → Providers, or the way you installed it.",
      });

      const expired = yield* runWithResult({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: ["Login expired · Please run /login"],
      });
      // Claude's words name its own terminal's command: the notice says Matter's
      // way on, and keeps them for the log. That frame alone isn't a sign-out.
      expect(expired).toMatchObject({
        _tag: "ENGINE_REFUSED",
        message: "Claude didn't start",
        guidance: "Try again, or sign in to Claude.",
        detail: { report: "Login expired · Please run /login" },
      });
    }),
);

const generateInput = {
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
        linkSkills: Effect.void,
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
      const fiber = yield* Effect.forkScoped(driver.generate(generateInput));
      yield* Deferred.await(launched);
      const prompt = yield* fake.writtenAt(1);
      expect(prompt.message.content).toBe(generateInput.prompt);
      expect(fake.options).toMatchObject({
        model: generateInput.model,
        outputFormat: { type: "json_schema", schema: generateInput.schema },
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
