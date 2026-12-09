import { randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  type CallTarget,
  idOf,
  type QuarkIdentity,
  sameIdentity,
} from "../contract/quark-identity.ts";
import type { Connection } from "../door/connection.ts";
import type { InstalledQuark } from "../home/registry.ts";
import type { AgentForkPlace, AgentForkRequest } from "../sdk/agents.ts";
import { declaredMethod } from "../sdk/build/manifest.ts";
import { type CodedFailure, isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { MatterState, QuarkDescriptor } from "../sdk/contracts.ts";
import type { CopyAsk, CopyOpened, CopyPlan } from "../sdk/copies-schema.ts";
import type { MethodCall, WatchReply } from "../sdk/desktop.ts";
import { invalidInput, problemOf, problemText } from "../sdk/errors.ts";
import { ConfirmationBusy } from "../sdk/failures.ts";
import { isJsonValue, type JsonValue } from "../sdk/json.ts";
import { deadlineOf, QUARK_LIMITS } from "../sdk/limits.ts";
import type { LiveFrame } from "../sdk/live-frame.ts";
import { holdOf } from "../sdk/setup.ts";
import { jsonBytes, tooLarge } from "./answer-size.ts";
import { Bindings } from "./bindings.ts";
import { CallAgents } from "./call-agents.ts";
import { type CallOptions, methodCallOf, type PermissionAsk } from "./call-options.ts";
import { type Caller, callerViewer } from "./callers.ts";
import {
  askerChanged,
  hostStopping,
  keptOff,
  notRunning,
  permissionAsked,
  permissionChanged,
  permissionOff,
  permissionUnanswered,
  quarkChanged,
  startedAgainSince,
  startingAgain,
  unknownQuark,
} from "./failures.ts";
import { MethodInputInvalid } from "./input-failures.ts";
import { HostJsonCheck } from "./json-check.ts";
import { makeMatterCalls, PERSON } from "./matter-calls.ts";
import { askedBy, deepFrozen, permissionCard } from "./permission-card.ts";
import { type ActionOffer, Confirmations } from "./ports.ts";
import { operationVisibleTo } from "./quark-tools.ts";

class UnknownMethod extends matterFailure<UnknownMethod>()("UNKNOWN_METHOD", {
  fields: { title: Schema.String, service: Schema.String, member: Schema.String },
  unsent: ["title", "service", "member"],
  message: ({ title }) => `${title} doesn't offer that action.`,
  agentGuidance: ({ title, service, member }) =>
    `Call a method the service declares.\n${title}'s ${service} has no method ${member}`,
}) {}
class MethodSchemaInvalid extends matterFailure<MethodSchemaInvalid>()("SERVICE_SCHEMA_INVALID", {
  fields: { member: Schema.String, reason: Schema.String, title: Schema.String },
  unsent: ["member", "reason", "title"],
  message: "The quark couldn't check those details.",
  guidance: "Ask your agent to check the request.",
  agentGuidance: ({ member, reason, title }) =>
    `Fix the method's input in ${title} and install it again.\n${member}'s input schema doesn't compile: ${reason}`,
}) {}
/** A call to a provider made in a call the host no longer has. */
class CallItWasMadeInEnded extends matterFailure<CallItWasMadeInEnded>()("ABORTED", {
  fields: { mayHaveRun: Schema.Boolean },
  message: "The call this was made in has ended.",
  guidance: "Nothing was sent.",
}) {}

export type { CallOptions } from "./call-options.ts";

import type { CallContext, QuarkProcess } from "./process-handle.ts";
import type { UseRequest } from "./process-protocol.ts";
import { QuarkLogs } from "./quark-log.ts";
import { QuarkSlots } from "./quark-slot.ts";
import { QuarkStates } from "./quark-states.ts";
import { makeWindowWatches } from "./window-watches.ts";

/** A call whose input a quark process couldn't read as JSON. */
class InputNotJson extends matterFailure<InputNotJson>()("INVALID_INPUT", {
  message: "A call's input is not JSON",
}) {}

/** A refusal as the person reads it under the call: its words, then what
 * they can do. */
const toldLine = (failure: CodedFailure) => {
  const { message, guidance } = problemOf(failure);
  return guidance ? `${message} ${guidance}` : message;
};

/** Whether the host stops, or has stopped. */
export const hostStops = (state: MatterState) =>
  state.hostStatus === "stopping" ||
  state.hostStatus === "stopped" ||
  state.hostStatus === "failed";

/**
 * The one path into a quark, with no state of its own: every call, whoever
 * makes it (the window, an agent, a consumer quark, Matter itself), goes
 * through `into`, which checks the method is declared, the input fits, the
 * allowed action is on and takes the method's deadline, then finds the
 * process after the last wait. A consumer's follows and the window's
 * subscriptions go to the provider running now.
 */
export class Router extends Context.Service<
  Router,
  {
    readonly into: (
      target: CallTarget,
      call: MethodCall,
      duringStop: boolean,
      options?: CallOptions,
    ) => Effect.Effect<JsonValue | undefined, Error>;
    /** A describing tool's line for a call an agent asks to make, as the
     * quark answers it (`describe`): asked only of a call the gate above
     * would let through now, its allowed action on (no quark code runs for a
     * call before the person allowed its action), and dropped when what
     * answers is no longer the run it was asked of. None for a call that
     * would be refused, a tool that doesn't describe, or a quark that fails
     * to say. */
    readonly describe: (
      target: CallTarget,
      call: MethodCall,
      caller?: Caller,
    ) => Effect.Effect<unknown, Error>;
    /** A call the person makes: a palette command, a card's tool call, a
     * window's port (bound to `run`), a quark's tests. */
    readonly call: (
      quarkId: string,
      call: MethodCall,
      run?: number,
    ) => Effect.Effect<JsonValue | undefined, Error>;
    /** A consumer's call to one of its providers, which it may make only for
     * an interface it declared and a provider it can bind. */
    readonly use: (consumer: QuarkProcess, request: UseRequest) => Effect.Effect<unknown, Error>;
    /** A consumer's subscription to a provider's state member, through an
     * interface it declared, for the scope it is asked in. */
    readonly follow: (
      consumer: QuarkProcess,
      request: Omit<UseRequest, "input" | "during">,
      frame: (frame: LiveFrame) => void,
    ) => Effect.Effect<never, Error, Scope.Scope>;
    /** Follows a state member of `quarkId` as `watch`, the asking
     * connection's own name for it, until it ends it or ends: each frame,
     * then once that it is lost, if it is, reaches that connection alone
     * (`matter.subscribeServices`), possibly before this answers. Bound to
     * `run` for a window's port; to none for a quark's tests. */
    readonly watch: (
      quarkId: string,
      service: string,
      member: string,
      watch: string,
      run?: number,
      /** For a state with an input: its input, checked as a call's is. */
      input?: unknown,
    ) => Effect.Effect<WatchReply, never, Connection>;
    /** Ends one of the asking connection's subscriptions; never waits on the quark. */
    readonly unwatch: (quarkId: string, watch: string) => Effect.Effect<void, never, Connection>;
    /** The host stops: every connection's subscriptions end. */
    readonly unwatchAll: Effect.Effect<void>;
    /** A provider stopped: every connection's subscriptions to it are let go, unsaid. */
    readonly providerGone: (provider: string) => Effect.Effect<void>;
    /** The refusal of what asks under `permission` while the person has it off
     * for `quark` now; none while it's on. Read at once, as a quark's process
     * checks it before a card and at the person's yes. */
    readonly notAllowed: (
      quark: Pick<InstalledQuark, "installation" | "manifest">,
      permission: string,
    ) => CodedFailure | undefined;
    /** A quark's gluons: one item's description from its kind's, or a search
     * of every kind its manifest offers, merged up to the limit. */
    readonly gluons: (
      target: CallTarget,
      member: "find" | "describe",
      input: unknown,
    ) => Effect.Effect<unknown, Error>;
    /** A quark by ID, as installed; an unknown one is refused. */
    readonly named: (quarkId: string) => Effect.Effect<QuarkDescriptor, CodedFailure>;
    /** `quark`, when it is ready; otherwise why it isn't. */
    readonly running: (quark: QuarkDescriptor) => Effect.Effect<QuarkDescriptor, CodedFailure>;
    /** Where the quark of `installation` keeps the person's fork of one of its agents. */
    readonly askFork: (
      installation: string,
      fork: AgentForkRequest,
      placed?: (place: AgentForkPlace) => void,
    ) => Effect.Effect<AgentForkPlace, Error>;
    /** The worktree of one of its agents' subagents, as the quark of
     * `installation` plans and opens it (`Copies`). */
    readonly copies: {
      readonly plan: (installation: string, ask: CopyAsk) => Effect.Effect<CopyPlan, Error>;
      readonly open: (installation: string, copy: string) => Effect.Effect<CopyOpened, Error>;
    };
    /** Runs `code` in `folder` through the one running quark that serves
     * Matter's `Shell` hook, as the person's call. With none, or several, nothing runs. */
    readonly runShell: (code: string, folder: string) => Effect.Effect<void, Error>;
  }
>()("@matter/Router") {
  static readonly layer: Layer.Layer<
    Router,
    never,
    QuarkStates | QuarkSlots | QuarkLogs | Bindings | CallAgents | Confirmations | HostJsonCheck
  > = Layer.effect(
    Router,
    Effect.gen(function* () {
      const states = yield* QuarkStates;
      const slots = yield* QuarkSlots;
      const logs = yield* QuarkLogs;
      const bindings = yield* Bindings;
      const callAgents = yield* CallAgents;
      const confirmations = yield* Confirmations;
      /** Checks input against each method's declared schema. */
      const inputs = yield* HostJsonCheck;
      const fail = <A = never>(error: Error): Effect.Effect<A, Error> => Effect.fail(error);

      const named = (quarkId: string) =>
        Effect.flatMap(states.raw, (state) => {
          const quark = state.quarks.find((entry) => entry.manifest.id === quarkId);
          return quark ? Effect.succeed(quark) : Effect.fail(unknownQuark(quarkId, state.quarks));
        });
      const whyNot = (quark: QuarkDescriptor) =>
        Effect.gen(function* () {
          const id = quark.manifest.id;
          return notRunning(
            quark,
            logs.knownFile(id),
            yield* slots.phaseOf(id),
            hostStops(yield* states.raw),
          );
        });
      const running = (quark: QuarkDescriptor) =>
        quark.status === "ready"
          ? Effect.succeed(quark)
          : Effect.flatMap(whyNot(quark), Effect.fail);
      /** Why a quark that was asked for has no process to call now: it
       * doesn't run, or it stopped since it was checked. */
      const unavailable = (quarkId: string) =>
        Effect.gen(function* () {
          const quark = yield* named(quarkId);
          return yield* Effect.fail(
            quark.status !== "ready" ? yield* whyNot(quark) : startingAgain(quark),
          );
        });
      /** The switch as the person left it: on, kept off, or undecided. */
      const switchOf = (state: MatterState, installation: string, permission: string) =>
        state.permissions.installations[installation]?.[permission];
      const notAllowed = (
        quark: Pick<InstalledQuark, "installation" | "manifest">,
        permission: string,
      ) => {
        const now = switchOf(
          SubscriptionRef.getUnsafe(states.state),
          quark.installation,
          permission,
        );
        if (now === true) return undefined;
        return now === false ? keptOff(quark, permission) : permissionOff(quark, permission);
      };

      /** What a call meets before its quark sees it, in order: the host
       * running, the quark's process, its identity and run, a declared
       * method and input that fits. The caller enforces its allowed action
       * through `refusal`; describing a call reads it without acting. */
      const admitted = (
        target: CallTarget,
        call: MethodCall,
        duringStop: boolean,
        options: Pick<CallOptions, "run"> = {},
      ) =>
        Effect.gen(function* () {
          const raw = yield* states.raw;
          if (hostStops(raw) && !duringStop) return yield* fail(hostStopping());
          // Quark processes speak JSON; a value it would coerce is refused, not changed.
          if (call.input !== undefined && !isJsonValue(call.input))
            return yield* fail(new InputNotJson());
          const quarkId = idOf(target);
          const child = yield* slots.callable(quarkId, duringStop);
          if (!child) return yield* unavailable(quarkId);
          const { manifest } = child.quark;
          // A quark installed again or updated has also started again: the
          // identity says what happened, so it is checked before the run.
          if (typeof target !== "string" && !sameIdentity(child.identity, target))
            return yield* fail(quarkChanged(manifest.title));
          if (
            options.run !== undefined &&
            raw.quarks.find((quark) => quark.manifest.id === quarkId)?.run !== options.run
          )
            return yield* fail(startedAgainSince(quarkId, manifest.title));
          // A call is checked against what its method declares before the
          // quark sees it, and a member it doesn't declare isn't called.
          const policy = declaredMethod(manifest, call.service, call.member);
          if (!policy)
            return yield* fail(
              new UnknownMethod({
                title: manifest.title,
                service: call.service,
                member: call.member,
              }),
            );
          // One of its agent tools, however it is reached: an agent's call,
          // or the quark's own window calling the method its tool is.
          const operation = manifest.operations.find(
            (each) => each.service === call.service && each.member === call.member,
          );
          const problem = yield* Effect.try({
            // A method that takes no input declares an empty object: what an
            // agent's tool call sends for it, and what none stands for.
            try: () =>
              inputs.problem(operation?.inputSchema ?? policy.input, call.input ?? {}, "input"),
            catch: (error) =>
              new MethodSchemaInvalid({
                member: call.member,
                reason: problemText(error),
                title: manifest.title,
              }),
          });
          // Every input is checked here, against what it declares, before its
          // quark sees it: one coded answer for every caller.
          if (problem)
            return yield* fail(
              operation
                ? invalidInput(operation.name, problem, {
                    detail: { inputSchema: operation.inputSchema },
                  })
                : new MethodInputInvalid({ member: call.member, problem }),
            );
          // What acts as the person waits for their allowed action, whoever
          // calls (an agent, another quark, the quark's own window). The one
          // gate: every call into a quark comes here, and its process checks
          // again around each confirmation the call, or a call made within
          // it, asks.
          const permission = operation?.permission ?? policy.permission;
          const refusal = permission ? () => notAllowed(child.quark, permission) : undefined;
          return { child, policy, operation, permission, refusal };
        });

      /** The actions a card asks to turn on now, one card for each action of
       * an installation (`installation`, then the action, apart). */
      const asking = new Set<string>();

      const into = (
        target: CallTarget,
        call: MethodCall,
        duringStop: boolean,
        options: CallOptions = {},
      ): Effect.Effect<JsonValue | undefined, Error> =>
        admit(target, call, duringStop, options, true);

      const admit = (
        target: CallTarget,
        call: MethodCall,
        duringStop: boolean,
        options: CallOptions,
        mayAsk: boolean,
      ): Effect.Effect<JsonValue | undefined, Error> =>
        Effect.gen(function* () {
          const { child, policy, operation, permission, refusal } = yield* admitted(
            target,
            call,
            duringStop,
            options,
          );
          // A call made within one whose action is off reaches no quark.
          const inherited = options.outer?.refused();
          if (inherited) return yield* fail(inherited.error);
          const refused = refusal?.();
          if (refused) {
            // An agent's direct call of a tool whose action the person hasn't
            // decided asks them, before its quark sees anything of it.
            const { ask } = options;
            const direct = mayAsk && !options.from && !options.outer && !options.matter;
            if (
              !direct ||
              !ask ||
              !permission ||
              !operation ||
              !askable(yield* states.raw, child.quark, permission)
            )
              return yield* fail(refused);
            return yield* askToTurnOn(child, operation, permission, call, duringStop, options, ask);
          }
          // Each call has its own method's deadline, however it is reached.
          const deadline = deadlineOf(operation?.timeoutMs ?? policy.timeoutMs);
          const {
            matter,
            parts,
            toolCall,
            opened,
            turns,
            sent,
            caller,
            asker,
            from,
            outer,
            callAgent,
            agent,
          } = options;
          const context: CallContext = {
            ...(matter ? { matter } : {}),
            ...(parts ? { parts } : {}),
            ...(toolCall ? { toolCall } : {}),
            ...(opened ? { opened } : {}),
            ...(turns ? { turns } : {}),
            ...(sent ? { sent } : {}),
            ...(caller ? { caller } : {}),
            ...(asker ? { asker } : {}),
            ...(from ? { from } : {}),
            ...(outer ? { outer } : {}),
            ...(callAgent ? { agent: callAgent } : {}),
            ...(refusal ? { refusal } : {}),
            ...(agent ? { effect: agent } : {}),
          };
          const result = yield* child.invoke(call, deadline, context);
          yield* Effect.try(() =>
            tooLarge(
              `${child.quark.manifest.title}'s ${call.member}`,
              jsonBytes(result),
              QUARK_LIMITS.resultBytes,
              agent,
            ),
          ).pipe(Effect.mapError(({ cause }) => cause as Error));
          return result;
        });

      /** Whether the person may be asked to turn `permission` of `quark` on:
       * only one they haven't decided, in a file Matter could read, that
       * nothing its setup still needs holds off. */
      const askable = (
        state: MatterState,
        quark: Pick<InstalledQuark, "installation">,
        permission: string,
      ) =>
        !state.permissions.unreadable &&
        switchOf(state, quark.installation, permission) === undefined &&
        !holdOf(
          state.quarks.find((each) => each.installation === quark.installation)?.setup,
          permission,
        );

      /**
       * Matter's card for an agent's direct call of a tool whose allowed
       * action is undecided, bound to the quark as it runs now, the tool and
       * a frozen copy of the input. The person's yes from a connection of
       * their own writes `true` and Keep off `false` (`ActionOffer`), each
       * only while the card still stands; then the bound call goes through
       * the same admission as any, with that copy. A card closed unanswered
       * writes nothing. One card at a time asks for an action of an
       * installation: another call meanwhile is told so.
       */
      const askToTurnOn = (
        child: Effect.Success<ReturnType<typeof admitted>>["child"],
        operation: NonNullable<Effect.Success<ReturnType<typeof admitted>>["operation"]>,
        permission: string,
        call: MethodCall,
        duringStop: boolean,
        options: CallOptions,
        ask: PermissionAsk,
      ) =>
        Effect.gen(function* () {
          const { quark, identity } = child;
          const key = `${quark.installation}\u0000${permission}`;
          return yield* Effect.acquireUseRelease(
            // Claimed in one step: two calls can't both be the one that asks.
            Effect.sync(() => {
              if (asking.has(key)) return false;
              asking.add(key);
              return true;
            }),
            (claimed) =>
              claimed
                ? askedToTurnOn(
                    child,
                    identity,
                    operation,
                    permission,
                    call,
                    duringStop,
                    options,
                    ask,
                  )
                : fail(permissionAsked(quark, permission)),
            (claimed) => Effect.sync(() => (claimed ? void asking.delete(key) : undefined)),
          );
        });

      const askedToTurnOn = (
        child: Effect.Success<ReturnType<typeof admitted>>["child"],
        identity: QuarkIdentity,
        operation: NonNullable<Effect.Success<ReturnType<typeof admitted>>["operation"]>,
        permission: string,
        call: MethodCall,
        duringStop: boolean,
        options: CallOptions,
        ask: PermissionAsk,
      ) =>
        Effect.gen(function* () {
          const { quark } = child;
          // What runs at the yes is what was asked, whatever the caller's
          // object becomes meanwhile.
          const bound: MethodCall = Object.freeze({
            service: call.service,
            member: call.member,
            ...(call.input === undefined ? {} : { input: deepFrozen(structuredClone(call.input)) }),
          });
          // Who asks and how it works as the card is raised: the yes stands
          // only for this.
          const standing = yield* ask.standing;
          const caller = options.asker ? yield* options.asker : undefined;
          const shown = permissionCard(
            quark.manifest,
            operation,
            permission,
            askedBy(caller, yield* ask.engine),
            bound.input,
          );
          /** The quark still runs as the card was raised for. */
          const same = Effect.map(
            slots.callable(identity.id, duringStop),
            (now) => now !== undefined && sameIdentity(now.identity, identity),
          );
          const undecided = Effect.map(
            states.raw,
            (state) => switchOf(state, quark.installation, permission) === undefined,
          );
          /** While the person's answer is being written: the switch's
           * change it makes is the card's own, not one made in Settings. */
          const answering = yield* SubscriptionRef.make(false);
          const offer: ActionOffer = {
            permission,
            card: shown.card,
            begin: (decision) =>
              Effect.gen(function* () {
                if (!(yield* same) || !(yield* undecided)) return "ended" as const;
                // A no is always taken; a yes only from the agent that asked, as it was.
                if (decision === "confirmed" && (yield* ask.standing) !== standing)
                  return yield* Effect.fail(askerChanged());
                yield* SubscriptionRef.set(answering, true);
                return "stands" as const;
              }),
            answered: (written) => (written ? Effect.void : SubscriptionRef.set(answering, false)),
          };
          /** The card stops standing: its quark changed, or the switch was
           * decided in Settings while it waited or was put aside. */
          const broken = Stream.zipLatest(
            SubscriptionRef.changes(states.state),
            SubscriptionRef.changes(answering),
          ).pipe(
            Stream.filter(([, writing]) => !writing),
            Stream.mapEffect(() =>
              Effect.map(Effect.all([same, undecided]), ([still, open]) => !still || !open),
            ),
            Stream.filter(Boolean),
            Stream.runHead,
          );
          let shownToPerson = false;
          const outcome = yield* Effect.scoped(
            Effect.gen(function* () {
              const asked = yield* confirmations.ask(identity, shown.input, caller, offer);
              shownToPerson = asked.waiting;
              // The agent's turn hears that it waits on the person, and how they answered.
              if (asked.waiting) options.turns?.("asking");
              const answered = yield* Effect.raceFirst(
                asked.outcome,
                Effect.as(broken, { decision: "timeout" as const }),
              );
              if (asked.waiting) options.turns?.(answered.decision);
              return answered;
            }),
          );
          /** Says under the call, where its conversation shows it, how its
           * card ended: in the words the person reads. */
          const told = (line: string) =>
            shownToPerson && options.told ? options.told(line) : Effect.void;
          const ended = (error: CodedFailure) => Effect.andThen(told(toldLine(error)), fail(error));
          // What the person's answer, or what changed meanwhile, comes to.
          if (!(yield* same)) return yield* ended(quarkChanged(quark.manifest.title));
          // Their yes or Keep off is in the file: only the card writes a
          // decision and answers it so.
          if (outcome.decision === "cancelled") return yield* ended(keptOff(quark, permission));
          if (outcome.decision === "confirmed") {
            yield* told(`Turned on “${shown.card.action}” for ${quark.manifest.title}.`);
            // On, by their yes: the bound call, through the same admission as
            // any call, which asks nothing again.
            return yield* admit(identity, bound, duringStop, options, false);
          }
          // Decided in Settings while the call waited: it ends, and may be made again.
          if (!(yield* undecided)) return yield* ended(permissionChanged(quark, permission));
          if (outcome.decision === "busy") return yield* fail(new ConfirmationBusy());
          if ((yield* ask.standing) !== standing) return yield* ended(askerChanged());
          return yield* ended(permissionUnanswered(quark, permission));
        });

      const windowWatches = yield* makeWindowWatches(unavailable, inputs);
      const matterCalls = makeMatterCalls(into, states, slots);

      return Router.of({
        into,
        describe: (target, call, caller) =>
          Effect.gen(function* () {
            const agent = caller ? yield* callAgents.of(caller, idOf(target)) : undefined;
            // Only a call the quark would be let to run now is described: a
            // refused one, its allowed action not on included, keeps the
            // tool's title, and its quark hears nothing of it.
            const admission = yield* Effect.result(admitted(target, call, false));
            if (admission._tag === "Failure") return undefined;
            const { child, operation, refusal } = admission.success;
            if (!operation?.describes || refusal?.()) return undefined;
            if (!operationVisibleTo(operation, child.quark, callerViewer(caller))) return undefined;
            const said = yield* child.describe(call.service, call.member, call.input ?? {}, agent);
            // The line is the run's it was asked of: one that comes back
            // once that run began to stop, or another took its place, is
            // dropped.
            const now = yield* slots.callable(idOf(target), false);
            if (now !== child || Deferred.isDoneUnsafe(child.stopAsked)) return undefined;
            if (hostStops(yield* states.raw)) return undefined;
            return said;
          }),
        call: (quarkId, call, run) =>
          into(quarkId, call, false, { asker: PERSON, ...(run === undefined ? {} : { run }) }),
        use: (consumer, { provider, service, member, input, during }) =>
          Effect.gen(function* () {
            const consumerId = consumer.quark.manifest.id;
            // The consumer's own call this one was made within: whoever is
            // behind it (an agent, or the person) asks, the person's time to
            // decide pauses it, their answers are its turn's as they give
            // them, and the provider asks them only while its allowed actions are on.
            const within = during ? consumer.callWithin(during) : undefined;
            // Made in a call the host no longer has (it ended meanwhile): it
            // isn't made, never as the quark's own.
            if (during !== undefined && !within)
              return yield* fail(new CallItWasMadeInEnded({ mayHaveRun: false }));
            yield* bindings.usedRoute(consumer.quark, provider, service);
            // A provider it may call hears what changes about the agent behind it too.
            if (within?.agent) yield* callAgents.reached(within.agent.known.id, provider);
            const call = yield* Effect.try(() =>
              methodCallOf({ service, member, ...(input === undefined ? {} : { input }) }),
            ).pipe(Effect.mapError(({ cause }) => cause as Error));
            const attempt = { mayHaveRun: false };
            return yield* into(provider, call, true, {
              sent: () => {
                attempt.mayHaveRun = true;
              },
              from: { quark: consumerId, title: consumer.quark.manifest.title },
              asker:
                within?.asker ??
                Effect.succeed({ kind: "quark" as const, quark: consumer.quark.manifest.title }),
              ...(within
                ? { ...(within.agent ? { callAgent: within.agent } : {}), outer: within.outer }
                : {}),
            }).pipe(
              Effect.catch((error) =>
                Effect.gen(function* () {
                  const gone =
                    !(yield* slots.callable(provider, true)) ||
                    (isCodedFailure(error) && error.code === "QUARK_NOT_RUNNING");
                  return yield* fail(
                    gone
                      ? yield* bindings.unavailable(consumerId, provider, attempt.mayHaveRun)
                      : error,
                  );
                }),
              ),
            );
          }),
        follow: (consumer, { provider, service, member }, frame) =>
          Effect.gen(function* () {
            const consumerId = consumer.quark.manifest.id;
            yield* bindings.usedRoute(consumer.quark, provider, service);
            const child = yield* slots.callable(provider, false);
            if (!child)
              return yield* fail(yield* bindings.unavailable(consumerId, provider, false));
            // A provider that goes reads as one of its consumers' unavailable
            // providers, as a call to it does, never as its own stop.
            return yield* child
              .watch(`follow-${randomUUID()}`, service, member, frame)
              .pipe(
                Effect.catch((error) =>
                  isCodedFailure(error) && error.code === "QUARK_NOT_RUNNING"
                    ? Effect.flatMap(bindings.unavailable(consumerId, provider, false), fail)
                    : fail(error),
                ),
              );
          }),
        ...windowWatches,
        notAllowed,
        named,
        running,
        ...matterCalls,
      });
    }),
  );
}
