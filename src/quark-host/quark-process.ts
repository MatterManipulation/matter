import type { WireCallPart } from "../sdk/call-parts.ts";
// One quark's backend, in a process of its own: Matter's main process starts
// it, sends it the installed package, and routes every call and
// subscription through the channel it was forked with (`channel.ts`, the
// envelopes in `rpc.ts`). What this file receives comes from Matter; what it
// sends, Matter checks.

import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { flushCompileCache, SourceMap } from "node:module";
import { join } from "node:path";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { type Implementation, QUARK, type QuarkDefinition } from "../sdk/backend/quark.ts";
import { Call, Settings, type State, type Web } from "../sdk/backend/services.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { LiveFrame } from "../sdk/live-frame.ts";
import { issuesText } from "../sdk/problems.ts";
import { contractOf, routeOf } from "../sdk/public-interface.ts";
import {
  type AnyFollowRef,
  type AnyMethodRef,
  type AnyService,
  SERVICE,
  wireOf,
} from "../sdk/service.ts";
import { callAnswered, whileCalled } from "./call-life.ts";
import { type Channel, openChannel, processPort } from "./channel.ts";
import { quarkDataDir } from "./data-folder.ts";
import { followKey, type Opened, runFollows } from "./follows.ts";
import { MethodInputInvalid, StateInputInvalid, WatchNameTaken } from "./input-failures.ts";
import { loadQuark } from "./quark-loader.ts";
import { makeWorld, type Native, type World } from "./quark-natives.ts";
import { inLogAlready, runLayer } from "./quark-run.ts";
import { quarkSettings } from "./quark-settings.ts";
import { type Watched, watchedOf } from "./quark-state.ts";
import { quarkWeb } from "./quark-web.ts";
import {
  type Failure,
  type FrameEvent,
  isFrameEvent,
  LOG_CARRIED_MAX,
  NativeRpcs,
  QuarkRpcs,
  type StartPlan,
} from "./rpc.ts";
import { clip, crossed, expectedFailure, NOT_RUNNING, ranInHandler } from "./settled.ts";

// The process's own refusals: what its runtime answers main before, or in
// place of, the quark's handlers. Their fields make their words, and none
// crosses beside them.
class NoBackend extends matterFailure<NoBackend>()("QUARK_START_FAILED", {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} is missing the code it needs to start.`,
  agentGuidance: ({ title }) => `${title} has no backend`,
}) {}
class BackendNotDefined extends matterFailure<BackendNotDefined>()("QUARK_START_FAILED", {
  message: "The quark isn't set up to start.",
  agentGuidance: `The backend must default-export defineQuark(…)`,
}) {}
class UsesUndeclared extends matterFailure<UsesUndeclared>()("QUARK_DECLARATION_CHANGED", {
  fields: { unlisted: Schema.Array(Schema.String) },
  unsent: ["unlisted"],
  message: "The quark uses connections its installed copy doesn't list.",
  guidance: "Ask your agent to rebuild the quark.",
  agentGuidance: ({ unlisted }) =>
    `Build the quark again.\nIt uses what its manifest doesn't declare: ${unlisted.join(", ")}`,
}) {}
class UsesLess extends matterFailure<UsesLess>()("QUARK_DECLARATION_CHANGED", {
  fields: { uses: Schema.Array(Schema.String) },
  unsent: ["uses"],
  message: "The quark no longer uses connections its installed copy lists.",
  guidance: "Ask your agent to rebuild the quark.",
  agentGuidance: ({ uses }) =>
    `Build the quark again.\nIt doesn't use ${uses.join(", ")}, which its manifest declares`,
}) {}
class StartTimedOut extends matterFailure<StartTimedOut>()("QUARK_START_FAILED", {
  fields: { activationMs: Schema.Number },
  unsent: ["activationMs"],
  message: ({ activationMs }) => `Its start didn't finish within ${activationMs / 1000} s`,
}) {}
class ServesUndeclared extends matterFailure<ServesUndeclared>()("QUARK_DECLARATION_CHANGED", {
  fields: { extra: Schema.Array(Schema.String) },
  unsent: ["extra"],
  message: "The quark offers connections its installed copy doesn't list.",
  guidance: "Ask your agent to rebuild the quark.",
  agentGuidance: ({ extra }) =>
    `Build the quark again.\nIt serves what its manifest doesn't declare: ${extra.join(", ")}`,
}) {}
class ImplementsLess extends matterFailure<ImplementsLess>()("QUARK_DECLARATION_CHANGED", {
  fields: { declared: Schema.Array(Schema.String) },
  unsent: ["declared"],
  message: "The quark hasn't supplied everything its installed copy lists.",
  guidance: "Ask your agent to rebuild the quark.",
  agentGuidance: ({ declared }) =>
    `Build the quark again.\nIt doesn't implement ${declared.join(", ")}`,
}) {}
class StartedAlready extends matterFailure<StartedAlready>()("QUARK_START_FAILED", {
  message: "It has started already.",
}) {}
class StoppedAsItStarted extends matterFailure<StoppedAsItStarted>()("QUARK_STOPPING", {
  message: "It stopped as it started.",
}) {}
class NoMethod extends matterFailure<NoMethod>()("UNKNOWN_METHOD", {
  fields: { service: Schema.String, member: Schema.String },
  unsent: ["service", "member"],
  message: "The quark doesn't offer that action.",
  agentGuidance: ({ service, member }) => `${service} has no method ${member}`,
}) {}
class NoState extends matterFailure<NoState>()("UNKNOWN_STATE", {
  fields: { service: Schema.String, member: Schema.String },
  unsent: ["service", "member"],
  message: "The quark doesn't offer that data.",
  agentGuidance: ({ service, member }) => `${service} has no state ${member}`,
}) {}

// Electron needs ELECTRON_RUN_AS_NODE to run this file as Node; nothing the
// quark starts should inherit it, or an Electron app it opens starts as Node.
delete process.env.ELECTRON_RUN_AS_NODE;

type AnyImplementation = Implementation<AnyService, unknown>;
/** What main sends with the request `Tag`. */
type Payload<Tag extends string> = Rpc.Payload<
  Extract<RpcGroup.Rpcs<typeof QuarkRpcs>, { readonly _tag: Tag }>
>;

/** A started run: what `start` implemented, and what its handlers run with. */
interface Run {
  /** Each service's implementation, by its route (`<quark>.<name>`). */
  readonly services: ReadonlyMap<string, AnyImplementation>;
  /** What the run and the quark's own layer provide, for its handlers. */
  readonly context: Context.Context<never>;
  readonly scope: Scope.Closeable;
  /** Its states with an input, as windows read them. */
  readonly follows: Effect.Success<ReturnType<typeof runFollows<never>>>;
  /** Settles once what the run has logged so far is sent to main. */
  readonly logged: Effect.Effect<void>;
}

/** What work that ended in `cause` answers: the failure someone expected
 * (`expectedFailure`), or, for a bug, an unexpected failure whose cause goes
 * to the quark's log. */
const settledFailure = (cause: Cause.Cause<unknown>, what: string) =>
  Effect.gen(function* () {
    const expected = yield* expectedFailure(cause, what);
    if (expected) return expected;
    // A defect a fiber of the run's died of is in the log already (`inLogAlready`).
    if (inLogAlready(cause)) yield* Effect.logError(`${what} failed of the defect above`);
    else yield* Effect.logError(`${what} failed`, cause);
    return { message: `${what} failed unexpectedly; the quark's log has why.` } satisfies Failure;
  });

/** Stack frames in the quark's bundles, as the quark's own files and lines
 * (`src/index.ts:12:3`), from the source maps its package carries. */
const maps = new Map<string, SourceMap | null>();
function sourceStack(stack: string) {
  // A frame's file, from `/` or a Windows drive, runs to its last
  // `:line:column`, spaces and brackets included.
  return stack.replace(
    /((?:file:\/\/\/|\/|[A-Za-z]:\\).+?\.(?:cjs|mjs)):(\d+):(\d+)(?=\)?$)/gm,
    (frame, file: string, line, column) => {
      let map = maps.get(file);
      if (map === undefined) {
        try {
          map = new SourceMap(
            JSON.parse(
              readFileSync(
                file.startsWith("file:") ? new URL(`${file}.map`) : `${file}.map`,
                "utf8",
              ),
            ),
          );
        } catch {
          map = null;
        }
        maps.set(file, map);
      }
      const entry = map?.findEntry(Number(line) - 1, Number(column) - 1);
      return entry && "originalSource" in entry && entry.originalSource
        ? `${entry.originalSource}:${entry.originalLine + 1}:${entry.originalColumn + 1}`
        : frame;
    },
  );
}

/** What the quark logs goes to Matter, which writes its log: a defect's
 * cause with the quark's own files and lines. Each entry is sent as it is
 * made, answered by nothing, in `sending`, which a failed start waits on:
 * main ends the process once its start answers. */
const logTo = (native: Native, sending: FiberSet.FiberSet<void>) =>
  Logger.make((options) => {
    const { message, logLevel, cause } = options;
    const level =
      logLevel === "Error" || logLevel === "Fatal"
        ? "error"
        : logLevel === "Warn"
          ? "warn"
          : "info";
    const text = (Array.isArray(message) ? message : [message]).map(String).join(" ");
    const fields = {
      ...Logger.formatStructured.log(options).annotations,
      ...(cause.reasons.length ? { cause: sourceStack(Cause.pretty(cause)) } : {}),
    };
    const encodedFields = Object.keys(fields).length
      ? JSON.stringify(fields, (_key, value) => (typeof value === "bigint" ? String(value) : value))
      : undefined;
    Effect.runFork(
      native
        .Log(
          {
            level,
            message: text.slice(0, LOG_CARRIED_MAX),
            ...(encodedFields ? { fields: encodedFields.slice(0, LOG_CARRIED_MAX) } : {}),
          },
          { discard: true },
        )
        .pipe(Effect.ignore, FiberSet.run(sending)),
    );
  });

/** What a start that ended in `cause` answers: as any work's, except that a
 * bug's words are the quark's to show, since its status is all anyone has. */
const startFailure = (cause: Cause.Cause<unknown>, report: Report) => {
  if (!Cause.hasDies(cause)) return settledFailure(cause, "Its start");
  const defect = Cause.squash(cause);
  const failure: Failure = {
    message: clip(`Its start failed: ${defect instanceof Error ? defect.message : String(defect)}`),
  };
  return Effect.as(report("Its start failed", cause), failure);
};

/** Writes an error to the quark's log and waits until it has gone to main,
 * for what a failed start says: main ends the process once its start
 * answers, so a log line sent after the answer would be lost. */
type Report = (message: string, cause: Cause.Cause<unknown>) => Effect.Effect<void>;
const reportTo =
  (native: Native): Report =>
  (message, cause) =>
    native
      .Log(
        // A defect a fiber of the run's died of is in the log already (`inLogAlready`).
        inLogAlready(cause)
          ? { level: "error", message: `${message} of the defect above` }
          : {
              level: "error",
              message,
              fields: JSON.stringify({ cause: sourceStack(Cause.pretty(cause)) }).slice(
                0,
                LOG_CARRIED_MAX,
              ),
            },
        { discard: true },
      )
      .pipe(Effect.ignore);

/** Starts the quark: loads its package, runs its `start` in a scope of the
 * run's own, and checks it implements every service its manifest declares,
 * and only those. */
// Untraced, as start, Invoke and Watch are: their spans would cost every
// call and nothing reads them.
const startRun = Effect.fnUntraced(function* (
  plan: StartPlan,
  native: Native,
  lifetime: Scope.Scope,
  world: World,
  web: Web["Service"],
  /** The run's scope, made by whoever started it, which closes it when the
   * start is stopped. */
  scope: Scope.Closeable,
) {
  const { quark } = plan;
  // What the run logs, sent for as long as the process lives.
  const sending = yield* FiberSet.make<void>().pipe(Scope.provide(lifetime));
  const backend = quark.manifest.backend;
  if (!backend) return yield* Effect.fail(crossed(new NoBackend({ title: quark.manifest.title })));
  const dataDir = quarkDataDir(plan.home, quark.manifest.id);
  yield* Effect.promise(() => mkdir(dataDir, { recursive: true, mode: 0o700 }));
  const loaded = yield* loadQuark(
    join(quark.directory, backend.entry),
    quark.directory,
    plan.resolveFrom,
  ).pipe(
    Scope.provide(scope),
    Effect.mapError(
      ({ cause }): Failure => ({
        message: clip(cause instanceof Error ? cause.message : String(cause)),
      }),
    ),
  );
  const definition = loaded.definition as QuarkDefinition;
  if (!(QUARK in definition)) return yield* Effect.fail(crossed(new BackendNotDefined()));
  // What it uses is what its manifest says it uses: main routes by the
  // manifest, so a definition that drifted from it is built again first.
  const uses = new Set(
    Object.values(quark.manifest.optionalDependencies ?? {}).flatMap((services) =>
      Object.entries(services).map(([address, { version }]) => `${address}@${version}`),
    ),
  );
  const unlisted = (definition.uses ?? [])
    .map((version) => routeOf(contractOf(version)?.provider ?? "", version))
    .filter((route) => !uses.delete(route));
  if (unlisted.length || uses.size)
    return yield* Scope.close(scope, Exit.void).pipe(
      Effect.andThen(
        Effect.fail(
          crossed(
            unlisted.length ? new UsesUndeclared({ unlisted }) : new UsesLess({ uses: [...uses] }),
          ),
        ),
      ),
    );
  const run = Layer.mergeAll(
    runLayer({
      id: quark.manifest.id,
      dataDir,
      native,
      world,
      web,
      uses: definition.uses ?? [],
      scope,
    }),
    Logger.layer([logTo(native, sending)]),
  );
  const started = yield* Effect.gen(function* () {
    let context = (yield* Layer.buildWithScope(run, scope)) as Context.Context<never>;
    const settings = yield* quarkSettings(definition).pipe(
      Effect.provideContext(context as Context.Context<State>),
      Effect.provideService(Scope.Scope, scope),
    );
    const provided = Layer.mergeAll(
      Layer.succeedContext(context),
      Layer.succeed(Settings, settings.settings),
    );
    // What the quark's layer and `start` need is what the run provides, and
    // they fail only with CodedFailure: `defineQuark` checks both. The SDK
    // declares what they need as any (QuarkSpec), erased for every quark.
    const own = definition.provide
      ? // @effect-diagnostics-next-line anyUnknownInErrorContext:off
        Layer.provideMerge(definition.provide as Layer.Layer<never, CodedFailure>, provided)
      : provided;
    context = (yield* Layer.buildWithScope(
      own as Layer.Layer<unknown, CodedFailure>,
      scope,
    )) as Context.Context<never>;
    // @effect-diagnostics-next-line anyUnknownInErrorContext:off
    const implemented = (yield* (definition.start as Effect.Effect<unknown, CodedFailure>).pipe(
      Effect.provideContext(context),
      Effect.provideService(Scope.Scope, scope),
    )) as readonly AnyImplementation[];
    return {
      context,
      implemented: settings.implementation
        ? [...implemented, settings.implementation]
        : implemented,
    };
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(plan.activationMs),
      orElse: () => Effect.fail(crossed(new StartTimedOut({ activationMs: plan.activationMs }))),
    }),
    // A start that failed closes what it acquired, and answers why it
    // failed, a cleanup that failed too going to its log; one that was
    // stopped is closed by the stop, which answers how its cleanup went.
    Effect.catchCause((cause) =>
      (Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.exit(Scope.close(scope, Exit.void)).pipe(
            Effect.flatMap((closed) =>
              Exit.isFailure(closed)
                ? reportTo(native)("Its cleanup failed as its start did", closed.cause)
                : Effect.void,
            ),
          )
      ).pipe(
        Effect.andThen(startFailure(cause, reportTo(native))),
        // Logged to the quark's own log, as anything its run logs.
        Effect.provide(Logger.layer([logTo(native, sending)])),
        // What its start logged is with main before the answer that ends it,
        // as why its saved data can't be read.
        Effect.tap(() => FiberSet.awaitEmpty(sending)),
        Effect.flatMap(Effect.fail),
      ),
    ),
  );
  const services = new Map<string, AnyImplementation>();
  for (const implementation of started.implemented)
    services.set(routeOf(quark.manifest.id, implementation.service), implementation);
  const declared = new Set(Object.keys(quark.manifest.services ?? {}));
  const extra = [...services.keys()].filter((route) => !declared.delete(route));
  if (extra.length || declared.size) {
    yield* Scope.close(scope, Exit.void);
    return yield* Effect.fail(
      crossed(
        extra.length
          ? new ServesUndeclared({ extra })
          : new ImplementsLess({ declared: [...declared] }),
      ),
    );
  }
  // Each member's wire form is made now, not on its first call (`wireOf`).
  for (const { service } of services.values())
    for (const ref of Object.values(service as unknown as Record<string, unknown>))
      if ((ref as AnyMethodRef | undefined)?.kind === "method") wireOf(ref as AnyMethodRef);
  return {
    services,
    context: started.context,
    scope,
    follows: yield* runFollows(scope, started.context),
    logged: FiberSet.awaitEmpty(sending),
  } satisfies Run;
});

/** A method's answer, as its output schema encodes it to JSON. One that
 * doesn't fit what it declares is a bug of the quark's. */
const answerOf = (ref: AnyMethodRef, value: unknown): Effect.Effect<{ value?: unknown }> =>
  wireOf(ref)
    .output.encode(value)
    .pipe(
      Effect.map((encoded) => (encoded === undefined ? {} : { value: encoded })),
      Effect.orDie,
    );

const program = Effect.gen(function* () {
  const lifetime = yield* Effect.scope;
  const world = yield* makeWorld({ grants: {}, seen: false, connections: {} });
  const run: { current: Run | undefined } = { current: undefined };
  /** The start going on, which stopping interrupts, and the scope of the
   * run it makes, which stopping closes. */
  let starting: Fiber.Fiber<Run, Failure> | undefined;
  let startingScope: Scope.Closeable | undefined;
  /** Each call's handler and the `Call` it was given, by main's name for the call. */
  const calls = new Map<
    string,
    { readonly fiber: Fiber.Fiber<{ value?: unknown }, unknown>; readonly given: object }
  >();
  /** Ends a call: main has, so what it gave the call's work is answered first,
   * before the handler's cleanup can release work that would use it. */
  const endCalls = (
    ending: readonly { readonly fiber: Fiber.Fiber<unknown, unknown>; readonly given: object }[],
  ) =>
    Effect.suspend(() => {
      for (const { given } of ending) callAnswered(given);
      return Fiber.interruptAll(ending.map(({ fiber }) => fiber));
    });
  const stopped = yield* Deferred.make<void>();
  let channel: Channel<RpcGroup.Rpcs<typeof NativeRpcs>> | undefined;

  const web = yield* quarkWeb(() => channel?.client as unknown as Native);

  const current = Effect.suspend(() =>
    run.current ? Effect.succeed(run.current) : Effect.fail(NOT_RUNNING),
  );
  const memberOf = (active: Run, service: string, member: string) => {
    const implementation = active.services.get(service);
    if (!implementation || !Object.hasOwn(implementation.service[SERVICE].members, member))
      return undefined;
    return {
      ref: (implementation.service as unknown as Record<string, unknown>)[member],
      handler: (implementation.handlers as Record<string, unknown>)[member],
    };
  };

  /** Ends the run: its start or calls first, then its scope, which drains
   * its state's writes. */
  const stop = Effect.gen(function* () {
    // Taken first: the start, ending, would otherwise hand it on as its own.
    const pending = startingScope;
    startingScope = undefined;
    if (starting) yield* Fiber.interrupt(starting);
    yield* endCalls([...calls.values()]);
    const scope = run.current?.scope ?? pending;
    run.current = undefined;
    if (!scope) return {};
    const exit = yield* Effect.exit(Scope.close(scope, Exit.void));
    return Exit.isFailure(exit) ? { error: clip(Cause.pretty(exit.cause)) } : {};
  });

  const start = Effect.fnUntraced(function* ({ plan }: Payload<"Start">) {
    if (starting || run.current) return yield* Effect.fail(crossed(new StartedAlready()));
    const native = channel?.client as unknown as Native;
    // Its beat, for main's watchdog, for as long as the process lives.
    yield* Effect.sync(() => channel?.emit({ type: "heartbeat" })).pipe(
      Effect.repeat(Schedule.spaced(Duration.millis(plan.heartbeatMs))),
      Effect.forkIn(lifetime),
    );
    yield* SubscriptionRef.set(world.grants, plan.grants);
    yield* SubscriptionRef.set(world.seen, plan.seen);
    yield* SubscriptionRef.set(world.providers, plan.connections);
    const scope = yield* Scope.make();
    startingScope = scope;
    starting = yield* startRun(plan, native, lifetime, world, web.service, scope).pipe(
      Effect.forkIn(lifetime),
    );
    const exit = yield* Fiber.await(starting);
    starting = undefined;
    // Stopped meanwhile: the stop has its scope, and says how it closed.
    if (startingScope !== scope) return yield* Effect.fail(crossed(new StoppedAsItStarted()));
    startingScope = undefined;
    if (Exit.isSuccess(exit)) {
      run.current = exit.value;
      // Main ends the process group without Node's normal exit, so pending
      // bytecode must reach the cache before main can stop this process.
      yield* Effect.sync(flushCompileCache);
      return;
    }
    const failure = Cause.findErrorOption(exit.cause);
    return yield* Effect.fail(
      Option.isSome(failure) ? failure.value : crossed(new StoppedAsItStarted()),
    );
  });

  const invoke = Effect.fnUntraced(function* ({
    call,
    service,
    member,
    input,
    caller,
    agent,
    ownAgent,
    toolCall,
  }: Payload<"Invoke">) {
    const active = yield* current;
    const found = memberOf(active, service, member);
    const ref = found?.ref as AnyMethodRef | undefined;
    if (!found || ref?.kind !== "method" || typeof found.handler !== "function")
      return yield* Effect.fail(crossed(new NoMethod({ service, member })));
    const decoded =
      yield* // One that declares none gets none, as an agent's `{}` or a window's nothing.
      wireOf(ref)
        .input.decode(ref.spec.input ? input : undefined)
        .pipe(
          // What the person typed, as its check words it, at its field: a
          // window shows it as it is. The shape advice is an agent's.
          Effect.mapError((issue) =>
            crossed(new MethodInputInvalid({ member, problem: issuesText(issue) })),
          ),
        );
    const parts: WireCallPart[] = [];
    // Erased here; `defineQuark` checks it fails only as its member declares.
    const handler = found.handler as (input: unknown) => Effect.Effect<unknown, CodedFailure>;
    const given: typeof Call.Service = {
      id: call,
      caller,
      agent,
      ownAgent,
      ...(toolCall ? { toolCall } : {}),
      attach: Effect.fn("Call.attach")(function* (...attached) {
        yield* whileCalled(given, "Call.attach");
        for (const part of attached)
          parts.push(
            "image" in part
              ? {
                  image: Buffer.from(part.image).toString("base64"),
                  mimeType: part.mimeType,
                  ...(part.audience === "agent" ? { audience: "agent" as const } : {}),
                }
              : part,
          );
      }),
    };
    const fiber = yield* Effect.suspend(() => handler(decoded)).pipe(
      Effect.flatMap((value) => answerOf(ref, value)),
      Effect.map((answer) => ({ ...answer, ...(parts.length ? { parts } : {}) })),
      Effect.scoped,
      Effect.provideService(Call, given),
      Effect.provideContext(active.context),
      // Deferring this fork adds a scheduler turn to every call.
      Effect.forkIn(active.scope, { startImmediately: true }),
    );
    calls.set(call, { fiber, given });
    const exit = yield* Fiber.await(fiber).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          calls.delete(call);
          callAnswered(given);
        }),
      ),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    return yield* settledFailure(exit.cause, `${service}.${member}`).pipe(
      Effect.map((failure) => ranInHandler(failure, exit.cause)),
      Effect.provideContext(active.context),
      // A bug's line is with main before the answer that ends its call: the
      // channel is ordered, so a test's runner has it when the call fails.
      Effect.tap((failure) => (failure.code === undefined ? active.logged : Effect.void)),
      Effect.flatMap(Effect.fail),
    );
  });

  /** A describing tool's line for one call (`Describers`): with the run's
   * services and no `Call`, as a state with an input's work has none. What
   * it answers crosses as it is: main makes it one line. */
  const describe = Effect.fnUntraced(function* ({
    service,
    member,
    input,
    ownAgent,
  }: Payload<"Describe">) {
    const active = yield* current;
    const found = memberOf(active, service, member);
    const ref = found?.ref as AnyMethodRef | undefined;
    const describer = (
      active.services.get(service)?.describe as Record<string, unknown> | undefined
    )?.[member];
    if (ref?.kind !== "method" || typeof describer !== "function")
      return yield* Effect.fail(crossed(new NoMethod({ service, member })));
    const decoded = yield* wireOf(ref)
      .input.decode(ref.spec.input ? input : undefined)
      .pipe(
        Effect.mapError((issue) =>
          crossed(new MethodInputInvalid({ member, problem: issuesText(issue) })),
        ),
      );
    const run = describer as (
      input: unknown,
      context: { ownAgent: typeof ownAgent },
    ) => Effect.Effect<unknown, CodedFailure>;
    const exit = yield* Effect.suspend(() => run(decoded, { ownAgent })).pipe(
      Effect.scoped,
      Effect.provideContext(active.context),
      Effect.exit,
    );
    if (Exit.isSuccess(exit)) return typeof exit.value === "string" ? { value: exit.value } : {};
    return yield* settledFailure(exit.cause, `${service}.${member}'s describe`).pipe(
      Effect.provideContext(active.context),
      Effect.flatMap(Effect.fail),
    );
  });

  const cancel = ({ call }: Payload<"Cancel">) =>
    Effect.suspend(() => {
      const called = calls.get(call);
      // Its `Invoke` answers once the handler has ended, which may be
      // later: one that ignores its cancellation runs on.
      return called ? Effect.asVoid(Effect.forkIn(endCalls([called]), lifetime)) : Effect.void;
    });

  /** The subscriptions open, by main's name for each: how each ends. */
  const open = new Map<string, () => void>();
  /** Unwatched before their `Watch` opened (each request runs on its own),
   * which then ends as it opens. */
  const ended = new Set<string>();
  /** Sends `watched` under `watch`: its value, then each commit after it,
   * registered at once, so none falls between. Each frame is written as its
   * commit happens, in the commit's own turn, so a call's answer can't
   * overtake its change. Nothing bounds them on their way to a window that
   * stops reading (docs/architecture/live-state.md). Answers how to stop. */
  const sendFrames = (watch: string, watched: Watched) => {
    let seq = 0;
    const send = (frame: LiveFrame) =>
      channel?.emit({ type: "frame", watch, frame } satisfies FrameEvent);
    const { snapshot, stop } = watched.watch((ops) => {
      seq += 1;
      send({ seq, ops });
    });
    send({ seq: 0, value: snapshot });
    return stop;
  };
  const watchState = ({ watch, service, member, input }: Payload<"Watch">) =>
    Effect.gen(function* () {
      const active = yield* current;
      const found = memberOf(active, service, member);
      if ((found?.ref as AnyFollowRef | undefined)?.kind === "follow")
        return yield* follow(active, found?.ref as AnyFollowRef, found?.handler, watch, input);
      const watched = watchedOf(found?.handler);
      if (!watched || input !== undefined)
        return yield* Effect.fail(crossed(new NoState({ service, member })));
      if (open.has(watch)) return yield* Effect.fail(crossed(new WatchNameTaken()));
      if (ended.delete(watch)) return;
      const unwatched = yield* Deferred.make<void>();
      // Released however it ends, by `Unwatch` or the run's end: its
      // watcher and its name go with it.
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          open.set(watch, () => Deferred.doneUnsafe(unwatched, Exit.void));
          return sendFrames(watch, watched);
        }),
        (stop) =>
          Effect.sync(() => {
            stop();
            open.delete(watch);
          }),
      );
      return yield* Deferred.await(unwatched);
    }).pipe(Effect.scoped);
  /** A state with an input for `watch`: one reader of the run's follow of
   * that input (`runFollows`), until `Unwatch`, or until it fails, which
   * ends the watch with why. */
  const follow = (
    active: Run,
    ref: AnyFollowRef,
    handler: unknown,
    watch: string,
    input: unknown,
  ) =>
    Effect.gen(function* () {
      const what = `${ref.service}.${ref.member}`;
      // Decoded as the follow opens, under its scope and its deadline: a
      // decoder that waits is ended by Unwatch, the run's end and the 30 s.
      const opening = () =>
        wireOf(ref)
          .input.decode(input)
          .pipe(
            Effect.mapError((issue) =>
              crossed(new StateInputInvalid({ member: ref.member, problem: issue.message })),
            ),
            // Erased here; `defineQuark` checks it fails only as its member declares.
            Effect.flatMap(
              handler as (input: unknown) => Effect.Effect<Opened, CodedFailure, Scope.Scope>,
            ),
          );
      const unwatched = yield* Deferred.make<void>();
      // Registered with no turn between, so an `Unwatch` finds it, or is found.
      const taken = yield* Effect.sync(() => {
        if (open.has(watch)) return "taken" as const;
        if (ended.delete(watch)) return "ended" as const;
        open.set(watch, () => Deferred.doneUnsafe(unwatched, Exit.void));
        return "open" as const;
      });
      if (taken === "taken") return yield* Effect.fail(crossed(new WatchNameTaken()));
      if (taken === "ended") return;
      const serve = Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => open.delete(watch)));
        const reading = yield* active.follows.read(
          followKey(ref.service, ref.member, input),
          opening,
        );
        const watched = watchedOf(reading.state);
        if (!watched)
          return yield* Effect.die(
            new Error(
              `${what} answered a state its run didn't make: use State.memory or State.stored`,
            ),
          );
        const stop = sendFrames(watch, watched);
        yield* Effect.addFinalizer(() => Effect.sync(stop));
        return yield* reading.ended;
      });
      return yield* Effect.raceFirst(Deferred.await(unwatched), serve).pipe(
        Effect.scoped,
        Effect.catchCause((cause) =>
          settledFailure(cause, what).pipe(
            Effect.provideContext(active.context),
            Effect.flatMap(Effect.fail),
          ),
        ),
      );
    });
  const unwatch = ({ watch }: Payload<"Unwatch">) =>
    Effect.sync(() => {
      const end = open.get(watch);
      if (end) end();
      else ended.add(watch);
    });

  // What main says of the quark's world, for the run's services to read.
  // Main holds the grants and decides; the quark reads them (`Quark.allowed`).
  const grants = ({ grants }: Payload<"Grants">) => SubscriptionRef.set(world.grants, grants);
  const seen = ({ seen }: Payload<"Seen">) => SubscriptionRef.set(world.seen, seen);
  const secretSet = ({ key }: Payload<"SecretSet">) =>
    Effect.asVoid(PubSub.publish(world.secretSets, key));
  const callAgentChanged = ({ change }: Payload<"CallAgentChanged">) =>
    Effect.asVoid(PubSub.publish(world.callAgents, change));
  const providerStates = ({ providers }: Payload<"ProviderStates">) =>
    SubscriptionRef.set(world.providers, providers);

  const stopRun = () => stop.pipe(Effect.tap(() => Deferred.succeed(stopped, undefined)));

  const agentsNews = ({ event }: Payload<"AgentsNews">) =>
    Effect.asVoid(PubSub.publish(world.agentNews, event));
  const webEvent = ({ event }: Payload<"WebEvent">) => web.receive(event);

  channel = yield* openChannel(processPort(process), {
    served: QuarkRpcs,
    called: NativeRpcs,
    onEvent: (event) => {
      // A provider's frame, for a follow the quark has open.
      if (isFrameEvent(event)) world.follows.get(event.watch)?.(event.frame);
    },
    handlers: QuarkRpcs.toHandlers({
      AgentsNews: agentsNews,
      WebEvent: webEvent,
      Start: start,
      Invoke: invoke,
      Describe: describe,
      Cancel: cancel,
      Watch: watchState,
      Unwatch: unwatch,
      Grants: grants,
      Seen: seen,
      SecretSet: secretSet,
      CallAgentChanged: callAgentChanged,
      ProviderStates: providerStates,
      Stop: stopRun,
    }),
  });

  // Matter is gone: the run ends within the grace it would have given, then
  // this process's group, and with it every subprocess the quark started.
  process.on("disconnect", () => {
    const end = () => {
      // On Windows the group is a job Matter holds, which ends the rest.
      if (process.platform === "win32") process.exit(1);
      try {
        process.kill(-process.pid, "SIGKILL");
      } catch {
        process.exit(1);
      }
    };
    setTimeout(end, 5_000).unref();
    // Node's own event, with Matter gone: the run's stop goes on in no fiber
    // of the run's, which may be ending with it, and the process exits after.
    // @effect-diagnostics-next-line runEffectInsideEffect:off
    Effect.runPromise(stop).finally(end);
  });

  yield* Deferred.await(stopped);
  // Matter ends this process's group once it reads the answer, so the
  // answer can't be lost to an exit racing it; this is for a Matter that
  // never does.
  // Unreferenced: it never holds the process open, as an Effect sleep would.
  // @effect-diagnostics-next-line globalTimersInEffect:off
  setTimeout(() => process.exit(0), 2_000).unref();
  return yield* Effect.never;
});

/** What a thrown value says, from a reporter that can't itself throw. */
function thrown(error: unknown): { error: string; stack?: string } {
  try {
    if (error instanceof Error)
      return {
        error: clip(error.message),
        ...(typeof error.stack === "string" ? { stack: clip(sourceStack(error.stack)) } : {}),
      };
    return { error: clip(String(error)) };
  } catch {
    return { error: "A value that can't be shown as text" };
  }
}

// A failure the quark didn't catch ends its process, as in any Node program;
// Matter hears what it was first, so the quark's failure names it.
const crash = (error: unknown) => {
  const exit = () => process.exit(1);
  setTimeout(exit, 1_000).unref();
  if (!process.connected || !process.send) return exit();
  process.send(["e", { type: "crashed", ...thrown(error) }], exit);
};
process.on("uncaughtException", crash);
process.on("unhandledRejection", crash);

void Effect.runPromise(Effect.scoped(program)).catch(crash);
