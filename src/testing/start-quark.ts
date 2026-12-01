// startQuark: a quark's `start` run in the test's own process, on whatever
// clock the test runs (`it.effect`'s TestClock), with the services Matter's
// process gives a run (`runLayer`) over a stand-in for main that records
// what reaches the person. What only Matter can do (commands, web pages,
// providers) is runQuark's.
//
// It runs any quark's start, layers and handlers, so what they need and how
// they fail is unknown here by definition: the one file where that
// diagnostic is off.
// @effect-diagnostics anyUnknownInErrorContext:off

import { randomUUID } from "node:crypto";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { newAgentRecordId } from "../home/quark-agents.ts";
import { reachableAt } from "../quark-host/agent-address.ts";
import { addressOf, outsideAddressOf } from "../quark-host/agent-address-format.ts";
import { noSuchTool } from "../quark-host/agent-tools.ts";
import { agentsRequestOf, NoCallingAgent, stampedRequest } from "../quark-host/agents-broker.ts";
import { callAnswered } from "../quark-host/call-life.ts";
import { type CommandBroker, makeCommandBroker } from "../quark-host/command-broker.ts";
import { type Deadline, makeDeadlineWheel } from "../quark-host/deadline-wheel.ts";
import { permissionOff } from "../quark-host/failures.ts";
import { followKey, type Opened, runFollows } from "../quark-host/follows.ts";
import { ownAgentOf, type StampedAgent } from "../quark-host/own-agent.ts";
import { pollerOf } from "../quark-host/poller.ts";
import { callTimedOut } from "../quark-host/process-calls.ts";
import { commandNatives } from "../quark-host/process-natives.ts";
import type { GluonRefRequest } from "../quark-host/process-protocol.ts";
import { processesOf } from "../quark-host/processes.ts";
import { makeWorld, type Native } from "../quark-host/quark-natives.ts";
import { runLayer } from "../quark-host/quark-run.ts";
import { quarkSettings } from "../quark-host/quark-settings.ts";
import { quarkWeb } from "../quark-host/quark-web.ts";
import { expectedFailure, NOT_RUNNING } from "../quark-host/settled.ts";
import type { AgentKey } from "../sdk/agents.ts";
import type { QuarkDefinition } from "../sdk/backend/quark.ts";
import {
  Call,
  type Caller,
  type Notification,
  Poller,
  Processes,
  type QuarkState,
  Settings,
  type State,
} from "../sdk/backend/services.ts";
import { type ConfirmationInput, outcomeOfAnswer } from "../sdk/confirmations.ts";
import { describedLine } from "../sdk/described-call.ts";
import { failureError, failureOf } from "../sdk/errors.ts";
import { arrivedFailure, GenerateUnavailable } from "../sdk/failures.ts";
import { fileCause, removeTree } from "../sdk/files.ts";
import type { GluonRef } from "../sdk/gluons.ts";
import type { JsonValue } from "../sdk/json.ts";
import { deadlineOf, HOST_LIMITS, timeoutMs } from "../sdk/limits.ts";
import { codedResult, jsonContent } from "../sdk/mcp-results.ts";
import { contractOf, routeOf } from "../sdk/public-interface.ts";
import { serviceAddress } from "../sdk/routes.ts";
import {
  type AnyFollowRef,
  type AnyMethodRef,
  type AnyService,
  SERVICE,
  wireOf,
} from "../sdk/service.ts";
import { toolName } from "../sdk/tool-names.ts";
import type {
  AgentUnderTest,
  Asked,
  PersonAnswer,
  PersonOptions,
  QuarkUnderTest,
  ScriptedAgentMessage,
  StartQuarkOptions,
} from "./api.ts";
import { hostEntriesFolder } from "./hosted-home.ts";
import { agentRequestOf, scriptedAgents } from "./scripted-agents.ts";
import { standInGluons } from "./stand-in-gluons.ts";

type Handlers = Readonly<Record<string, unknown>>;
type Implemented = readonly {
  readonly service: AnyService;
  readonly handlers: Handlers;
  readonly describe?: Readonly<Record<string, unknown>>;
}[];

/** The quark's ID in a test of its definition, which carries none. */
const ID = "quark";

/** Main, as a test's quark reaches it: what reaches the person is recorded,
 * and what only Matter can do dies saying where it can be tested. */
function standIn(record: {
  readonly asked: Asked[];
  readonly notified: Notification[];
  readonly opened: { view: string; props?: JsonValue }[];
  readonly needs: import("../sdk/setup.ts").SaidNeed[];
  readonly answer: PersonOptions["answer"];
  /** Runs `effect` with call `call`'s deadline stopped, as main stops it
   * while a card of the call waits for the person. */
  readonly paused: <A, E, R>(
    call: string | undefined,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly generate: PersonOptions["generate"];
  readonly scripted: ReturnType<typeof scriptedAgents>;
  readonly onAgentMessage: PersonOptions["onAgentMessage"];
  readonly agentWaits: PersonOptions["agentWaits"];
  readonly gluonRef: (request: GluonRefRequest) => GluonRef;
  /** Matter's broker for the quark's commands. */
  readonly commands: Effect.Effect<CommandBroker>;
  /** The calls in flight, by ID, with the agent behind each, as main holds them. */
  readonly calls: ReadonlyMap<string, StampedAgent | undefined>;
}): Native {
  const { scripted } = record;
  /** A message an agent was told is the test's script's to answer, if it has one. */
  const answered = (message: ScriptedAgentMessage | undefined) =>
    message && record.onAgentMessage
      ? record.onAgentMessage(message).pipe(Effect.mapError(failureOf))
      : Effect.void;
  const secrets = new Map<string, string>();
  const confirm = ({ call, input }: { call?: string; input: ConfirmationInput }) =>
    record.paused(
      call,
      Effect.gen(function* () {
        const card: { input: Asked["input"]; answer: PersonAnswer | undefined } = {
          input,
          answer: undefined,
        };
        record.asked.push(card);
        if (!record.answer) return { decision: "timeout" as const };
        const given = record.answer(card.input);
        card.answer = Effect.isEffect(given) ? yield* given : given;
        return (
          outcomeOfAnswer(
            input,
            typeof card.answer === "string" ? { decision: card.answer } : card.answer,
          ) ?? { decision: "timeout" as const }
        );
      }),
    );
  // In-process cards share one answerer; permission boundaries use runQuark.
  const handled = new Map<string, (payload: never) => Effect.Effect<unknown, unknown>>([
    ...Object.entries(commandNatives(record.commands)),
    [
      "Generate",
      (request: import("../sdk/quick-answer.ts").QuickAnswerRequest) =>
        record.generate
          ? record.generate(request).pipe(
              Effect.map((value) => ({ value })),
              Effect.mapError(failureOf),
            )
          : // No script is no agent to ask, as in a Matter where none is set up.
            Effect.fail(failureOf(new GenerateUnavailable({ reason: "signed-out" }))),
    ],
    [
      "Agents",
      ({ request: asked }: { request: unknown }) =>
        Effect.gen(function* () {
          // Checked as the host checks it, so what Matter refuses fails here too.
          const request = yield* Effect.try({
            try: () =>
              stampedRequest(agentsRequestOf(asked), (id) =>
                record.calls.has(id) ? { agent: record.calls.get(id)?.known } : undefined,
              ),
            catch: failureOf,
          });
          const named = agentRequestOf(request);
          yield* (named && record.agentWaits?.(named)) || Effect.void;
          if (request.op === "send") {
            yield* answered(
              yield* Effect.try({ try: () => scripted.told(request), catch: failureOf }),
            );
            return { value: undefined };
          }
          return {
            value: yield* scripted.ask(request).pipe(Effect.mapError(failureOf)),
          };
        }),
    ],
    [
      // As main: the address is read in its one place, which refuses an
      // agent outside Matter, then told as either runner tells.
      "TellAgent",
      ({ to, text }: { to: string; text: string }) =>
        Effect.try({ try: () => scripted.tell(reachableAt(to), text), catch: failureOf }).pipe(
          Effect.flatMap(answered),
        ),
    ],
    ["Confirm", confirm],
    ["QuarkConfirm", confirm],
    ["QuarkConfirmCancel", () => Effect.void],
    [
      "Notify",
      ({ notification }: { notification: Notification }) =>
        Effect.sync(() => {
          record.notified.push(notification);
          return { outcome: "shown" };
        }),
    ],
    [
      "Open",
      ({ place }: { place: { view: string; params?: JsonValue } }) =>
        Effect.sync(() => {
          record.opened.push({
            view: place.view,
            ...(place.params === undefined ? {} : { props: place.params }),
          });
        }),
    ],
    [
      "Secret",
      ({ request }: { request: { action: string; key: string; value?: string } }) =>
        Effect.sync(() => {
          if (request.action === "set" && request.value !== undefined)
            secrets.set(request.key, request.value);
          if (request.action === "delete") secrets.delete(request.key);
          return { value: secrets.get(request.key) ?? null };
        }),
    ],
    [
      "Setup",
      ({ needs }: { needs: import("../sdk/setup.ts").SaidNeed[] }) =>
        Effect.sync(() => {
          record.needs.splice(0, record.needs.length, ...needs);
        }),
    ],
    ["GluonChanged", () => Effect.void],
    ["LoopbackOffer", () => Effect.void],
    ["LoopbackWithdraw", () => Effect.void],
    [
      "GluonRef",
      (request: GluonRefRequest) =>
        Effect.try({
          try: () => {
            // One an agent named, as main takes it: in an agent's call in flight.
            if (request.call !== undefined && !record.calls.get(request.call))
              throw record.calls.has(request.call)
                ? new NoCallingAgent({})
                : new Error("The call that named it has ended");
            return { ref: record.gluonRef(request) };
          },
          catch: failureOf,
        }),
    ],
    ["Log", () => Effect.void],
  ]);
  return new Proxy(
    {},
    {
      get: (_, name: string) =>
        handled.get(name) ??
        (() =>
          Effect.die(new Error(`startQuark has no Matter for ${name}: test it with runQuark`))),
    },
  ) as unknown as Native;
}

/** Main's own broker, as a test's quark has it: each program owned as main
 * owns it, ended with the scope that started it, and all of them with the
 * test's. Nothing outlives the test for a later Matter to reap, so nothing is
 * recorded. */
const testBroker = Effect.gen(function* () {
  const folder = yield* hostEntriesFolder();
  return yield* makeCommandBroker(
    { node: process.execPath, entry: join(folder, "command-launcher.mjs") },
    { track: () => () => {} },
    (failure) => Effect.logError(failure.message),
  );
});

/** Matter's own programs, as `startQuark`'s run has them, for a layer below it:
 * real programs through main's broker, each ended with its scope. */
export const testProcesses = Layer.effect(
  Processes,
  Effect.map(testBroker, (broker) =>
    processesOf(commandNatives(Effect.succeed(broker)) as unknown as Native),
  ),
);

/** Matter's own pace, with a window on screen: what `startQuark`'s run has, for a layer below it. */
export const testPoller = Layer.effect(Poller, Effect.map(SubscriptionRef.make(true), pollerOf));

/**
 * Runs the quark in the test's own process, on the test's clock (`TestClock`).
 *
 * Starts `definition` with Matter's services over a stand-in for Matter; see
 * `api.ts` for the full public contract. Use `runQuark` to run the quark's
 * real processes instead.
 */
export const startQuark = (
  definition: QuarkDefinition,
  options: StartQuarkOptions = {},
): Effect.Effect<QuarkUnderTest, unknown, Scope.Scope> =>
  Effect.gen(function* () {
    const dataDir = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "matter-start-quark-"))).pipe(
        Effect.flatMap((folder) => Effect.promise(() => realpath(folder))),
      ),
      (folder) =>
        removeTree(folder).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    const grants = Object.fromEntries(
      Object.entries(options.permissions ?? {}).flatMap(([key, on]) => (on ? [[key, true]] : [])),
    );
    // As if one of its windows were on screen, as runQuark's are.
    const world = yield* makeWorld({ grants, seen: true, connections: {} });
    const installation = randomUUID();
    const session = randomUUID();
    const outside: StampedAgent = {
      known: {
        kind: "outside",
        id: outsideAddressOf(session),
        session,
        access: "asks",
        name: "Test client",
      },
    };
    const scripted = scriptedAgents({ ...options, installation });
    // Its agents' news reaches the run as main's does.
    yield* Effect.acquireRelease(
      Effect.sync(() => scripted.hear((event) => PubSub.publishUnsafe(world.agentNews, event))),
      (stop) => Effect.sync(stop),
    );
    // Stamped as main stamps them: one life per key, the one its tells reach.
    const agentOf = (key: AgentKey): StampedAgent => {
      const record = scripted.records.get(key) ?? newAgentRecordId();
      scripted.records.set(key, record);
      return {
        known: {
          kind: "quark",
          quark: { id: ID, title: ID },
          id: addressOf({ kind: "quark", installation, key, record }),
          access: "asks",
          name: key,
        },
        owner: { installation, key },
      };
    };
    const asked: Asked[] = [];
    const notified: Notification[] = [];
    const opened: { view: string; props?: JsonValue }[] = [];
    const needs: import("../sdk/setup.ts").SaidNeed[] = [];
    // Main's own broker, made at the quark's first command.
    const commands = yield* Effect.cached(testBroker.pipe(Scope.provide(yield* Effect.scope)));
    // Each call's deadline, as main's wheel holds it, on the test's clock.
    const wheel = yield* makeDeadlineWheel;
    const deadlines = new Map<string, Deadline>();
    const calls = new Map<string, StampedAgent | undefined>();
    const native = standIn({
      calls,
      commands,
      scripted,
      onAgentMessage: options.onAgentMessage,
      agentWaits: options.agentWaits,
      needs,
      asked,
      notified,
      opened,
      answer: options.answer,
      paused: (call, effect) => {
        const deadline = call === undefined ? undefined : deadlines.get(call);
        return deadline ? deadline.pausedWhile(effect) : effect;
      },
      generate: options.generate,
      gluonRef: standInGluons(definition.uses ?? [], options.gluons),
    });
    const web = yield* quarkWeb(() => native);

    /** One run of `start`, in a scope of its own, which `restart` ends. */
    const begin = Effect.gen(function* () {
      const scope = yield* Scope.make();
      return yield* started(scope).pipe(
        // A start that fails ends what it acquired, as Matter's does.
        Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
      );
    });
    const started = (scope: Scope.Closeable) =>
      Effect.gen(function* () {
        const run = runLayer({
          id: ID,
          dataDir,
          native,
          world,
          web: web.service,
          uses: definition.uses ?? [],
          scope,
        });
        let context = (yield* Layer.buildWithScope(run, scope)) as Context.Context<never>;
        const settings = yield* quarkSettings(definition).pipe(
          Effect.provideContext(context as Context.Context<State>),
          Effect.provideService(Scope.Scope, scope),
        );
        let layers = Layer.mergeAll(
          Layer.succeedContext(context),
          Layer.succeed(Settings, settings.settings),
        ) as Layer.Layer<unknown, unknown>;
        for (const layer of [definition.provide, options.provide])
          if (layer)
            layers = Layer.provideMerge(
              layer as Layer.Layer<unknown, unknown, unknown>,
              layers,
            ) as Layer.Layer<unknown, unknown>;
        context = (yield* Layer.buildWithScope(layers, scope)) as Context.Context<never>;
        const implemented = (yield* (definition.start as Effect.Effect<Implemented, unknown>).pipe(
          Effect.provideContext(context),
          Effect.provideService(Scope.Scope, scope),
        )) as Implemented;
        return {
          scope,
          context,
          follows: yield* runFollows(scope, context),
          implemented: settings.implementation
            ? ([...implemented, settings.implementation] as Implemented)
            : implemented,
        };
      });
    /** The run now: none once stopped, until a restart. */
    let current: Effect.Success<typeof begin> | undefined = yield* begin;
    /** Ends the run: its scope closes, which stops its calls and its work.
     * It has no run from before the close, so nothing begins as it ends. */
    const end = Effect.suspend(() => {
      const ending = current;
      current = undefined;
      needs.length = 0;
      return ending ? Scope.close(ending.scope, Exit.void) : Effect.void;
    });
    yield* Effect.addFinalizer(() => end);
    // As the quark's process answers with no run (`quark-process.ts`).
    const running = Effect.suspend(() =>
      current ? Effect.succeed(current) : Effect.fail(NOT_RUNNING),
    );

    type MemberRef = Pick<AnyMethodRef, "service" | "member" | "provider">;
    /** The member's handler, found as Matter routes to it: by its service's
     * route, of the provider the ref names. */
    const handlerOf = (run: Effect.Success<typeof begin>, ref: MemberRef) => {
      const found = run.implemented.find(
        ({ service }) =>
          routeOf(ID, service) === serviceAddress(ID, { name: ref.service }) &&
          contractOf(service)?.provider === ref.provider,
      )?.handlers[ref.member];
      if (found === undefined)
        throw new Error(`The quark doesn't implement ${ref.service}.${ref.member}`);
      return found;
    };
    const stateOf = (ref: MemberRef) =>
      running.pipe(
        Effect.map((run) => handlerOf(run, ref) as QuarkState<never>),
        Effect.catch(({ message }) => Effect.die(new Error(message))),
      );

    /** Call `id`'s deadline on the wheel for the scope, as main's: set
     * before its handler starts, so its first card pauses it. Resolves once
     * `limitMs` has run out. */
    const deadlineFor = (id: string, limitMs: number) =>
      Effect.gen(function* () {
        const expired = yield* Deferred.make<void>();
        deadlines.set(id, yield* wheel.deadline(limitMs, Deferred.done(expired, Exit.void)));
        yield* Effect.addFinalizer(() => Effect.sync(() => deadlines.delete(id)));
        return Deferred.await(expired);
      });

    // Permission checks belong to the real host. This runner calls handlers
    // directly; permit changes Quark.allowed's snapshot for domain tests.
    const call = (
      ref: AnyMethodRef,
      given: unknown,
      caller: Caller,
      form: "typed" | "json",
      agent?: StampedAgent,
    ) =>
      Effect.gen(function* () {
        const wire = wireOf(ref);
        // The answer through its wire form, as main carries it.
        const answered = (value: unknown) =>
          wire.output.encode(value).pipe(Effect.flatMap(wire.output.decode), Effect.orDie);
        // One that declares none takes none, as an agent's `{}` reaches it as nothing.
        const sent =
          form === "typed"
            ? yield* wire.input.encode(given).pipe(Effect.orDie)
            : ref.spec.input
              ? given
              : undefined;
        const toolSpec = (ref.spec as { readonly tool?: { readonly ownAgents?: true } }).tool;
        if (
          caller.kind === "agent" &&
          toolSpec?.ownAgents === true &&
          ownAgentOf(agent, installation) === undefined
        )
          return yield* Effect.fail(failureOf(noSuchTool(toolName(ID, ref.member))));
        const input = yield* wire.input.decode(sent).pipe(Effect.orDie);
        const run = yield* running;
        // Refused before the handler runs while its allowed action is off,
        // as Matter's gate does; the re-check as a call acts is runQuark's.
        const { permission } = ref.spec as { readonly permission?: string };
        if (
          permission !== undefined &&
          SubscriptionRef.getUnsafe(world.grants)[permission] !== true
        )
          return yield* Effect.fail(
            failureOf(permissionOff({ manifest: { title: ID } } as never, permission)),
          );
        const handler = handlerOf(run, ref) as (input: unknown) => Effect.Effect<unknown, unknown>;
        // In the run's scope, as the process runs it: stopping the run stops it.
        const asCalled: typeof Call.Service = {
          id: randomUUID(),
          caller,
          agent: agent?.known,
          ownAgent: ownAgentOf(agent, installation),
          attach: () =>
            Effect.die(
              new Error("Test Call.attach with runQuark, which carries parts through main"),
            ),
        };
        const begun = Effect.suspend(() => handler(input)).pipe(
          Effect.scoped,
          Effect.provideService(Call, asCalled),
          Effect.provideContext(run.context),
          Effect.forkIn(run.scope, { startImmediately: true }),
        );
        // Its method's deadline, as main applies it: past it, the call ends.
        const { timeout, tool } = ref.spec as {
          readonly timeout?: Duration.Input;
          readonly tool?: { readonly read?: boolean };
        };
        // An agent's call of a tool that declares it only reads, as main
        // marks it: one past its time may be made again.
        const effect = caller.kind === "agent" && tool?.read ? "read" : undefined;
        const what = `${ref.service}.${ref.member}`;
        const limitMs = deadlineOf(timeout === undefined ? undefined : timeoutMs(timeout, what));
        // A caller that stops waiting cancels its call, as main's `Cancel`
        // does: begun and awaited as one step, so a caller stopped between
        // the two can't leave it running.
        calls.set(asCalled.id, agent);
        const exit = yield* Effect.scoped(
          Effect.gen(function* () {
            const expired = yield* deadlineFor(asCalled.id, limitMs);
            return yield* Effect.uninterruptibleMask((restore) =>
              Effect.flatMap(begun, (fiber) =>
                restore(Effect.raceFirst(Fiber.await(fiber), Effect.as(expired, undefined))).pipe(
                  Effect.onInterrupt(() => Fiber.interrupt(fiber)),
                  // Past it, the call fails at once, and its handler is
                  // cancelled behind the answer in the run's scope, never
                  // awaited, as main's `end` forks `Cancel` (process-calls.ts):
                  // a cleanup that blocks doesn't hold the caller's answer.
                  Effect.flatMap((ended) =>
                    ended
                      ? Effect.succeed(ended)
                      : Effect.as(
                          Effect.forkIn(Fiber.interrupt(fiber), run.scope, {
                            startImmediately: true,
                          }),
                          Exit.fail(failureOf(callTimedOut(ID, ref.member, limitMs, effect))),
                        ),
                  ),
                ),
              ),
            );
          }),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              calls.delete(asCalled.id);
              callAnswered(asCalled);
            }),
          ),
        );
        if (Exit.isSuccess(exit)) return yield* answered(exit.value);
        // By the process's rule (`expectedFailure`): a failure someone
        // expected crosses as its caller reads it; anything else is a bug,
        // which fails the test with its cause.
        const expected = yield* expectedFailure(exit.cause, `${ref.service}.${ref.member}`);
        return yield* expected
          ? Effect.fail(expected)
          : Effect.failCause(exit.cause).pipe(Effect.orDie);
      });
    /** A state with an input as a window reads it: the input through its
     * wire form, as main carries it, and one reader of the run's follow of
     * it for the scope, begun at once as a window's Watch is; a failure as
     * the class it declares, or Matter's. Its release is the scope's: a
     * cleanup that dies fails the scope's close. */
    const follow = (ref: AnyFollowRef, given: unknown) =>
      Effect.gen(function* () {
        const wire = wireOf(ref);
        const json = yield* wire.input.encode(given).pipe(Effect.orDie);
        const run = yield* running.pipe(Effect.orDie);
        const handler = handlerOf(run, ref) as (input: unknown) => Effect.Effect<Opened>;
        // Decoded as the follow opens, as the quark's process does it.
        const reader = yield* Effect.forkScoped(
          run.follows.read(followKey(ref.service, ref.member, json), () =>
            wire.input.decode(json).pipe(Effect.orDie, Effect.flatMap(handler)),
          ),
          { startImmediately: true },
        );
        const failed = (cause: Cause.Cause<unknown>) =>
          expectedFailure(cause, `${ref.service}.${ref.member}`).pipe(
            Effect.flatMap((expected) =>
              expected
                ? Effect.fail(arrivedFailure(ref.errors, expected))
                : Effect.failCause(cause).pipe(Effect.orDie),
            ),
          );
        return {
          until: (holds: (value: never) => boolean) =>
            Fiber.join(reader).pipe(
              Effect.flatMap((reading) =>
                (reading.state as QuarkState<never>).changes.pipe(
                  Stream.filter((value) => holds(value as never)),
                  Stream.runHead,
                  Effect.flatMap(Effect.fromOption),
                  Effect.raceFirst(reading.ended),
                ),
              ),
              Effect.catchCause(failed),
            ),
        };
      });
    /** A call as its typed caller reads it: a failure as the class its
     * method declares, or Matter's. */
    const typed = (ref: AnyMethodRef, given: unknown, caller: Caller, agent?: StampedAgent) =>
      call(ref, given, caller, "typed", agent).pipe(
        Effect.mapError((failure) => arrivedFailure(ref.errors, failure)),
      );
    const AGENT: Caller = { kind: "agent" };

    // From the definition, as the manifest names them: a stopped quark's
    // tools are still its tools, and calling one says it isn't running.
    const methodNamed = (tool: string) => {
      for (const service of definition.services)
        for (const member of Object.keys(service[SERVICE].members)) {
          const ref = (service as unknown as Record<string, AnyMethodRef>)[member];
          if (ref?.kind === "method" && ref.spec.tool && toolName(ID, member) === tool) return ref;
        }
      return undefined;
    };

    const agentClient = (agent: StampedAgent): AgentUnderTest => ({
      tools: Effect.sync((): readonly Tool[] => {
        const own = ownAgentOf(agent, installation) !== undefined;
        const listed: Tool[] = [];
        for (const service of definition.services)
          for (const member of Object.keys(service[SERVICE].members)) {
            const ref = (service as unknown as Record<string, AnyMethodRef>)[member];
            const spec = ref?.kind === "method" ? ref.spec.tool : undefined;
            if (!spec || (spec.ownAgents === true && !own)) continue;
            listed.push({
              name: toolName(ID, member),
              title: spec.title,
              description: spec.description,
              inputSchema: { type: "object" },
            });
          }
        return listed;
      }),
      describe: (ref, ...given) =>
        Effect.gen(function* () {
          if (
            (ref.spec as { readonly tool?: { readonly ownAgents?: true } }).tool?.ownAgents ===
              true &&
            ownAgentOf(agent, installation) === undefined
          )
            return undefined;
          const run = yield* running;
          const describer = run.implemented.find(
            ({ service }) =>
              routeOf(ID, service) === serviceAddress(ID, { name: ref.service }) &&
              contractOf(service)?.provider === ref.provider,
          )?.describe?.[ref.member];
          if (!ref.spec.tool?.describes || typeof describer !== "function") return undefined;
          // As Matter: no describer is asked for a call whose allowed action
          // isn't on; Matter's own card says such a call in its own words.
          const { permission } = ref.spec as { readonly permission?: string };
          if (
            permission !== undefined &&
            SubscriptionRef.getUnsafe(world.grants)[permission] !== true
          )
            return undefined;
          const wire = wireOf(ref as AnyMethodRef);
          const input = yield* wire.input.encode(given[0]).pipe(Effect.flatMap(wire.input.decode));
          const describe = describer as (
            input: unknown,
            context: { ownAgent: AgentKey | undefined },
          ) => Effect.Effect<string | undefined, unknown>;
          const begun = Effect.suspend(() =>
            describe(input, { ownAgent: ownAgentOf(agent, installation) }),
          ).pipe(
            Effect.scoped,
            Effect.provideContext(run.context),
            Effect.forkIn(run.scope, { startImmediately: true }),
          );
          const answer = yield* Effect.uninterruptibleMask((restore) =>
            Effect.flatMap(begun, (fiber) =>
              restore(Fiber.join(fiber)).pipe(
                Effect.onInterrupt(() => Fiber.interrupt(fiber)),
                Effect.timeoutOption(HOST_LIMITS.describeMs),
              ),
            ),
          );
          return current === run && Option.isSome(answer) ? describedLine(answer.value) : undefined;
        }).pipe(Effect.orElseSucceed(() => undefined)),
      call: (ref, ...input) => typed(ref, input[0], AGENT, agent) as never,
      // What the agent reads: the answer as text, or JSON; a coded failure as its fields.
      mcp: (tool, input) =>
        Effect.gen(function* () {
          const ref = methodNamed(tool);
          if (!ref)
            return yield* Effect.die(
              new Error(`No tool ${tool}: tools are matter_${ID}_<snake_case(member)>`),
            );
          const exit = yield* Effect.exit(call(ref, input ?? {}, AGENT, "json", agent));
          if (Exit.isSuccess(exit)) {
            const value = yield* wireOf(ref).output.encode(exit.value).pipe(Effect.orDie);
            return value === undefined || value === null
              ? { content: [{ type: "text", text: "Done." }] }
              : typeof value === "string"
                ? { content: [{ type: "text", text: value }] }
                : (jsonContent(value) as CallToolResult);
          }
          // As main writes a failure that crossed to it for an agent.
          const failure = Cause.findErrorOption(exit.cause);
          const written = Option.isSome(failure) && codedResult(failureError(failure.value));
          return written
            ? (written as CallToolResult)
            : yield* Effect.failCause(exit.cause).pipe(Effect.orDie);
        }),
    });

    const quark: QuarkUnderTest = {
      get setup() {
        return needs;
      },
      call: (ref, ...input) => typed(ref, input[0], { kind: "window" }) as never,
      agent: agentClient(outside),
      ownAgent: (key) => agentClient(agentOf(key)),
      read: (ref) => Effect.flatMap(stateOf(ref), (state) => state.get) as never,
      follow: (ref, input) => follow(ref, input) as never,
      until: (ref, holds) =>
        Effect.flatMap(stateOf(ref), (state) =>
          state.changes.pipe(
            Stream.filter((value) => holds(value as never)),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
            Effect.orDie,
          ),
        ) as never,
      stop: end,
      restart: Effect.gen(function* () {
        yield* end;
        current = yield* begin.pipe(Effect.orDie);
      }) as Effect.Effect<void>,
      permit: (permission, on) =>
        Effect.gen(function* () {
          yield* SubscriptionRef.update(world.grants, (now) => {
            const { [permission]: _, ...rest } = now;
            return on ? { ...rest, [permission]: true } : rest;
          });
        }),
      dataDir,
      agents: scripted.agents,
      asked,
      notified,
      opened,
    };
    return quark;
  });
