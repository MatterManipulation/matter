import { randomUUID } from "node:crypto";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import type { InstalledQuark } from "../home/registry.ts";
import { aborted } from "../owned-process.ts";
import type { Caller } from "../sdk/backend/services.ts";
import type { WireCallPart } from "../sdk/call-parts.ts";
import { isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type {
  ConfirmationInput,
  ConfirmationOutcome,
  ConfirmationResolution,
} from "../sdk/confirmations.js";
import type { MethodCall } from "../sdk/desktop.ts";
import { failureError, failureOf } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import type { QuarkPlace } from "../sdk/places.ts";
import type { ServiceCaller } from "../sdk/service-caller.ts";
import type { ToolCaller } from "../sdk/tool-caller.ts";
import { jsonBytes, tooLarge } from "./answer-size.ts";
import type { Asker } from "./call-options.ts";
import { checkedParts } from "./call-parts.ts";
import { type Channel, ChannelGone } from "./channel.ts";
import type { Deadline, DeadlineWheel } from "./deadline-wheel.ts";
import { permissionOff, type StopFollows } from "./failures.ts";
import type { QuarkIdentity } from "./identity.ts";
import { ownAgentOf, type StampedAgent } from "./own-agent.ts";
import type { PersonTurns } from "./person-turns.ts";
import type { Confirmations } from "./ports.ts";
import { QUARK_CALLS_IN_FLIGHT, quarkBusy } from "./process-protocol.ts";
import type { Failure, QuarkRpcs } from "./rpc.ts";

/** What the person said to a card. One that closed unanswered said nothing:
 * a turn that ends with no verdict reads `timeout`. */
type Verdict = ConfirmationResolution["decision"];

/** An allowed action found off now: its refusal, and the end of the call
 * that asks under it. */
type Refusal = { readonly error: Error; readonly end: () => void };

/** A call another was made within, as that one holds it. */
export interface OuterCall {
  /** Its allowed action, or that of a call it was made within, found off
   * now: the outermost one's refusal. */
  readonly refused: () => Refusal | undefined;
  /** Hears each verdict the person gives a card of it, or of a call made
   * within it, as they give it: the latest is its turn's. */
  readonly heard: (verdict: Verdict) => void;
  /** Runs `effect` as the person's turn with it, and with each call it was
   * made within: their deadlines stand still meanwhile. */
  readonly asking: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Answers once it, or a call it was made within, has ended: what a call
   * made within it puts to the person ends then. */
  readonly ended: Effect.Effect<void>;
}

/** What a caller says of a call beyond the call itself. */
export interface CallContext {
  /** For an agent's tool: whether it writes, so an answer too large to
   * pass says the write ran. */
  readonly effect?: "read" | "write";
  /** Matter's own call, as a hook it asks of the quark (`Forks`). */
  readonly matter?: true;
  /** What an agent's tool attached after its value, checked and stamped. */
  readonly parts?: (parts: readonly WireCallPart[]) => void;
  /** An agent's tool call, by Matter's ID for it. */
  readonly toolCall?: string;
  /** For an agent's tool call: shows under it the window its handler opened at `place`. */
  readonly opened?: (place: QuarkPlace) => Effect.Effect<void>;
  /** Hears when it asks the person, and how they answered. */
  readonly turns?: PersonTurns;
  /** Hears when the call is sent; the provider may act from then on. */
  readonly sent?: () => void;
  /** The agent behind it where the call began, as the host stamped it,
   * carried unchanged through every quark it reaches. */
  readonly agent?: StampedAgent;
  /** Who is behind the call: an agent, the person, a quark. */
  readonly asker?: Asker;
  /** For an agent's tool call: who made it, as main stamped it. */
  readonly caller?: ToolCaller;
  /** For another quark's call: which quark, as main routed it. */
  readonly from?: ServiceCaller;
  /** Its allowed action's refusal while the person has it off now: what it
   * asks the person is asked, and their yes counts, only while it's on. */
  readonly refusal?: () => Error | undefined;
  /** The call it was made within: what this call asks the person is asked,
   * and their yes counts, only while its allowed actions are on too; each
   * answer the person gives is its too, and it ends what this one asks. */
  readonly outer?: OuterCall;
}

/** One of this quark's calls in flight, as the process holds it from its
 * start to its answer: in the registry means live. */
interface Entry {
  readonly asker?: Asker;
  readonly agent?: StampedAgent;
  readonly opened?: CallContext["opened"];
  /** What the call does, as its tool declares it. */
  readonly effect: CallContext["effect"];
  readonly outer: OuterCall;
  /** Ends it with `error`, and tells the quark to stop it. */
  readonly end: (error: Error) => void;
  /** Ends it with `error`: its process has ended, or is stopping. */
  readonly close: (error: Error) => void;
  /** Stands its deadline still while `effect` runs. */
  readonly paused: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
}

/** A call's part in what Matter tells the quark of who calls. */
const callerOf = ({ matter, from, caller }: CallContext): Caller =>
  matter
    ? { kind: "matter" }
    : from
      ? { kind: "quark", quark: from.quark, title: from.title }
      : caller
        ? { kind: "agent" }
        : { kind: "window" };

/** A native request whose payload doesn't parse: the quark's bug, refused. */
class NativeRequestInvalid extends matterFailure<NativeRequestInvalid>()("INVALID_INPUT", {
  fields: { what: Schema.String, problem: Schema.String },
  unsent: ["what", "problem"],
  message: "Matter couldn't read the quark's request.",
  agentGuidance: ({ what, problem }) => `${what} isn't one Matter takes: ${problem}`,
  guidance: "Ask your agent to check the request.",
}) {}
export const invalid = (what: string, problem: string) =>
  new NativeRequestInvalid({ what, problem });

/** The detail carried by a quark's `PermissionOff` (`PERMISSION_OFF`) failure. */
const permissionDetail = Schema.decodeUnknownOption(Schema.Struct({ permission: Schema.String }));

/** What an RPC to the quark came to: its value, what it failed with, or
 * nothing, for one it never answered (interrupted, or its process gone),
 * which whoever ended it settles. A defect is an answer Matter couldn't read. */
export function answerOf<A>(
  exit: Exit.Exit<A, Failure | ChannelGone>,
  title: string,
): { ok: true; value: A } | { ok: false; error: Error } | undefined {
  if (Exit.isSuccess(exit)) return { ok: true, value: exit.value };
  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isSome(failure))
    return failure.value instanceof ChannelGone
      ? undefined
      : { ok: false, error: failureError(failure.value) };
  if (Cause.hasDies(exit.cause))
    return { ok: false, error: new Error(`${title} sent an answer Matter can't read`) };
  return undefined;
}

/** The quark isn't running, or has stopped: a call can't be made. */
class QuarkNotRunningNow extends matterFailure<QuarkNotRunningNow>()("QUARK_NOT_RUNNING", {
  // Surely not run, and it can go once the quark runs (`notNow`).
  fields: { quark: Schema.String, title: Schema.String, notNow: Schema.Literal(true) },
  unsent: ["title"],
  message: ({ title }) => `${title} isn't running now.`,
  guidance: "Try again in a moment.",
}) {}
export const notRunningNow = (quark: InstalledQuark) =>
  new QuarkNotRunningNow({ quark: quark.manifest.id, title: quark.manifest.title, notNow: true });

/** A call the process ended under: its effect is uncertain. `reason`: why it ended. */
class QuarkStoppedUnderCall extends matterFailure<QuarkStoppedUnderCall>()("QUARK_NOT_RUNNING", {
  fields: {
    quark: Schema.String,
    mayHaveRun: Schema.Boolean,
    title: Schema.String,
    reason: Schema.String,
  },
  unsent: ["title"],
  message: ({ title }) => `${title} stopped before answering. Whether it took effect is unknown.`,
  guidance: "Check what changed before trying again.",
  agentGuidance: ({ title, reason, quark }) =>
    `Check what it changed before calling again; ${MATTER_TOOLS.log}({quark:"${quark}"}) has what happened.\n${title} stopped before it answered; its effect is uncertain: ${reason}`,
}) {}
export const notRunning = (quark: InstalledQuark, reason: string) =>
  new QuarkStoppedUnderCall({
    quark: quark.manifest.id,
    mayHaveRun: true,
    title: quark.manifest.title,
    reason,
  });

/** How a read ended under its quark: by what follows the quark's stop, or
 * its process ending unasked (`ended`). */
type ReadEnd = StopFollows | "ended";
/** Each end's words: what the person and the agent read, then what the agent
 * does. A read is the tool's own declaration, which nothing checks: the words
 * give it as the reason, never say that nothing changed, and never promise the
 * quark is back (a replacement may fail to start). */
const READ_ENDS: Record<
  ReadEnd,
  { readonly said: (title: string) => string; readonly next: string }
> = {
  again: {
    said: (title) =>
      `${title} was restarting before answering. That tool only reads, so call it again once it is ready.`,
    next: "Make the same call again once it is ready.",
  },
  removed: {
    said: (title) => `${title} was removed before answering, so there is nothing to call now.`,
    next: "Don't call it again: only the person can install it again.",
  },
  off: {
    said: (title) => `${title} was turned off before answering. That tool only reads.`,
    next: `Don't retry: turning it on is the person's. Ask with ${MATTER_TOOLS.quarkSwitch} only if your work needs it.`,
  },
  broken: {
    said: (title) =>
      `${title} stopped before answering, and the version replacing it can't run. That tool only reads.`,
    next: "Don't retry: its source needs a fix, and to be installed again.",
  },
  quarks: {
    said: (title) =>
      `Matter stopped its quarks before ${title} answered. That tool only reads, so call it again once they run.`,
    next: `Make the same call again once ${MATTER_TOOLS.quarks} shows it running.`,
  },
  ended: {
    said: (title) =>
      `${title} stopped before answering. That tool only reads, so call it again once it runs.`,
    next: `Make the same call again once ${MATTER_TOOLS.quarks} shows it running.`,
  },
};
/** A read its quark's process ended under: its tool declares it changes
 * nothing (`mayHaveRun: false`), so the same call can be made again. */
class ReadEnded extends matterFailure<ReadEnded>()("QUARK_NOT_RUNNING", {
  fields: {
    quark: Schema.String,
    mayHaveRun: Schema.Literal(false),
    title: Schema.String,
    end: Schema.Literals(Object.keys(READ_ENDS) as ReadEnd[]),
    reason: Schema.String,
  },
  unsent: ["title", "reason"],
  message: ({ title, end }) => READ_ENDS[end].said(title),
  agentGuidance: ({ title, end, reason, quark }) =>
    `${READ_ENDS[end].next} Its tool declares it only reads; ${MATTER_TOOLS.log}({quark:"${quark}"}) has what happened.\n${title} stopped before it answered: ${reason}`,
}) {}

/** How each call its quark's process ends under ends, by what its tool
 * declares: a read (`end` says what follows); anything else may have taken
 * effect. `reason`: why the process ended. */
export const endedUnder =
  (quark: InstalledQuark, end: ReadEnd, reason: string) =>
  (effect: CallContext["effect"]): Error =>
    effect === "read"
      ? new ReadEnded({
          quark: quark.manifest.id,
          mayHaveRun: false,
          title: quark.manifest.title,
          end,
          reason,
        })
      : notRunning(quark, reason);

/** A call its caller stopped. `mayHaveRun` is false for one that was never
 * sent, and true for one stopped after, when it may have run. */
class CallStopped extends matterFailure<CallStopped>()("ABORTED", {
  fields: { mayHaveRun: Schema.optionalKey(Schema.Boolean) },
  message: "The call was stopped.",
  guidance: ({ mayHaveRun }) =>
    mayHaveRun === false
      ? "The call was not sent; retry when needed."
      : "Check its outcome before retrying.",
}) {}
/** A call its caller stopped: `sent`, after it was sent, when it may have run. */
export const callStopped = (sent: boolean) => new CallStopped({ mayHaveRun: sent });

/** A call that ran past its time. */
class QuarkTimeout extends matterFailure<QuarkTimeout>()("QUARK_TIMEOUT", {
  // Past its time, it may have run (`mayHaveRun`), but for one whose tool
  // declares it only reads.
  fields: {
    title: Schema.String,
    member: Schema.String,
    limitMs: Schema.Number,
    mayHaveRun: Schema.Boolean,
  },
  unsent: ["title", "member", "limitMs"],
  message: ({ title, member, limitMs }) =>
    `${title} didn't answer ${member} within ${limitMs / 1000} s.`,
  guidance: ({ mayHaveRun }) =>
    mayHaveRun
      ? "Check whether it happened before trying again."
      : "That tool only reads, so try again.",
  agentGuidance: ({ mayHaveRun }) =>
    `If it needs longer, its quark can give it more time, up to ${QUARK_LIMITS.callMaxMs / 1000} s: timeoutMs on a method, timeoutMs on a tool.\n${mayHaveRun ? "The outcome is unknown. Check whether it happened before trying again." : "That tool only reads, so make the same call again."}`,
}) {}

/** A call `title`'s quark didn't answer within its deadline, `limitMs`: the
 * host's failure, and `startQuark`'s on the test's clock. A `read`, by its
 * tool's declaration, may be made again. */
export const callTimedOut = (
  title: string,
  member: string,
  limitMs: number,
  effect?: CallContext["effect"],
) => new QuarkTimeout({ title, member, limitMs, mayHaveRun: effect !== "read" });

/** A call for a caller that still stops with a signal, as the host does
 * until it moves: one stopped before it was made is never sent, and one
 * stopped on its way stops the call, as the caller's own interruption does. */
export const untilAborted = <A, E, R>(
  call: Effect.Effect<A, E, R>,
  signal: AbortSignal | undefined,
  stopped: (mayHaveRun: boolean) => Error = callStopped,
): Effect.Effect<A, E | Error, R> =>
  signal?.aborted
    ? Effect.fail(stopped(false))
    : signal
      ? Effect.raceFirst(call, Effect.andThen(aborted(signal), Effect.fail(stopped(true))))
      : call;

/** What the process's calls are made over. */
export interface CallsOf {
  readonly quark: InstalledQuark;
  readonly identity: QuarkIdentity;
  readonly wheel: DeadlineWheel;
  /** Forks into the run's scope. */
  readonly fork: <A, E>(effect: Effect.Effect<A, E>) => void;
  /** The quark's group, on the run's channel. */
  readonly client: () => Channel<RpcGroup.Rpcs<typeof QuarkRpcs>>["client"];
  /** Puts a card to the person. */
  readonly confirmations: Confirmations["Service"];
  /** A host-owned saturation trace, outside the quark's log budget. */
  readonly callsFull: (line: string) => Effect.Effect<void>;
}

const busySnapshot = Schema.fromJsonString(
  Schema.Struct({
    calls: Schema.Record(Schema.String, Schema.Finite),
    oldestMs: Schema.Finite,
  }),
);

/** The calls of one process, each from its start to its answer. */
export function makeCalls(of: CallsOf) {
  const { quark, wheel } = of;
  const { title } = quark.manifest;
  /** Each call in flight, from its start to its answer, by its ID. */
  const registry = new Map<string, Entry>();
  /** Admission outlasts the caller registry: cancelled handlers still hold places. */
  const places = new Map<string, { readonly member: string; readonly started: number }>();
  let reportedFull = false;

  /** Calls into the quark. Past `limitMs` the call fails with QUARK_TIMEOUT;
   * the deadline stands still while a card of the call, or of a call made
   * within it, is open, since the person's time to decide isn't the quark's.
   * The caller stopping waiting tells the quark to stop it. A call keeps its
   * place among the quark's `QUARK_CALLS_IN_FLIGHT` until its handler has
   * ended there, even once its caller stopped waiting. */
  const invoke = (
    call: MethodCall,
    limitMs: number,
    context: CallContext = {},
  ): Effect.Effect<JsonValue | undefined, Error> =>
    // A place taken is a place returned: nothing ends this between the take
    // and the fork that releases it; only the wait for the answer can be.
    Effect.uninterruptibleMask((restore) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        Effect.suspend(() => {
          if (places.size < QUARK_CALLS_IN_FLIGHT)
            return placedCall(call, limitMs, context, restore, now);
          if (!reportedFull) {
            reportedFull = true;
            const members = new Map<string, number>();
            let oldest = now;
            for (const { member, started } of places.values()) {
              members.set(member, (members.get(member) ?? 0) + 1);
              oldest = Math.min(oldest, started);
            }
            const fields = {
              calls: Object.fromEntries([...members].sort(([a], [b]) => a.localeCompare(b))),
              oldestMs: Math.max(0, now - oldest),
            };
            // Queue the host's durable line before this refusal answers.
            return Schema.encodeEffect(busySnapshot)(fields).pipe(
              Effect.orDie,
              Effect.flatMap((json) => of.callsFull(`Quark call limit reached ${json}`)),
              Effect.andThen(Effect.fail(quarkBusy(title))),
            );
          }
          return Effect.fail(quarkBusy(title));
        }),
      ),
    );

  function placedCall(
    call: MethodCall,
    limitMs: number,
    context: CallContext,
    restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
    started: number,
  ) {
    const { turns, outer, refusal, sent, effect, parts } = context;
    const id = randomUUID();
    const answer = Deferred.makeUnsafe<JsonValue | undefined, Error>();
    const ended = Deferred.makeUnsafe<void>();
    let deadline: Deadline | undefined;
    // The person's turn: how many cards of it, or of calls made within it,
    // wait for them now, and their last answer since they were asked.
    let asking = 0;
    let answered: Verdict | undefined;
    const turnOver = () => {
      if (asking === 0) return;
      asking = 0;
      turns?.(answered ?? "timeout");
    };
    /** Settles the call once: its turn with the person ends first, before
     * the answer, which reads what they said. */
    const settle = (reply: Exit.Exit<JsonValue | undefined, Error>) => {
      if (!registry.delete(id)) return false;
      turnOver();
      Deferred.doneUnsafe(ended, Effect.void);
      Deferred.doneUnsafe(answer, reply);
      return true;
    };
    const end = (error: Error) => {
      // Its handler ends in the quark too, and answers once it has.
      if (settle(Exit.fail(error))) of.fork(of.client().Cancel({ call: id }));
    };
    // The outermost refusal first: the call that began the chain ends,
    // whatever the calls made within it do with an answer of their own.
    const refused = (): Refusal | undefined => {
      const above = outer?.refused();
      if (above) return above;
      const error = refusal?.();
      return error && { error, end: () => end(error) };
    };
    const entry: Entry = {
      ...(context.asker ? { asker: context.asker } : {}),
      ...(context.agent ? { agent: context.agent } : {}),
      ...(context.opened ? { opened: context.opened } : {}),
      effect,
      end,
      close: (error) => void settle(Exit.fail(error)),
      paused: (work) => (deadline ? deadline.pausedWhile(work) : work),
      outer: {
        refused,
        heard: (verdict) => {
          if (!registry.has(id)) return;
          answered = verdict;
          outer?.heard(verdict);
        },
        asking: (work) => {
          const own = Effect.acquireUseRelease(
            Effect.sync(() => {
              if (!registry.has(id)) return;
              asking += 1;
              if (asking > 1) return;
              answered = undefined;
              turns?.("asking");
            }),
            () => entry.paused(work),
            () =>
              Effect.sync(() => {
                if (!registry.has(id) || asking === 0) return;
                if (asking > 1) asking -= 1;
                else turnOver();
              }),
          );
          return outer ? outer.asking(own) : own;
        },
        ended: outer ? Effect.raceFirst(Deferred.await(ended), outer.ended) : Deferred.await(ended),
      },
    };
    registry.set(id, entry);
    places.set(id, { member: `${call.service}.${call.member}`, started });
    const ownAgent = ownAgentOf(context.agent, quark.installation);
    of.fork(
      Effect.scoped(
        Effect.gen(function* () {
          deadline = yield* wheel.deadline(
            limitMs,
            Effect.sync(() => end(callTimedOut(title, call.member, limitMs, effect))),
          );
          const exit = yield* Effect.exit(
            of.client().Invoke({
              call: id,
              service: call.service,
              member: call.member,
              ...(call.input === undefined ? {} : { input: call.input }),
              caller: callerOf(context),
              ...(context.agent ? { agent: context.agent.known } : {}),
              ...(ownAgent === undefined ? {} : { ownAgent }),
              ...(context.toolCall ? { toolCall: context.toolCall } : {}),
            }),
          );
          settle(replyOf(exit));
        }),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            places.delete(id);
            reportedFull = false;
          }),
        ),
      ),
    );
    sent?.();
    return restore(Deferred.await(answer)).pipe(
      Effect.onInterrupt(() => Effect.sync(() => end(callStopped(true)))),
    );

    function replyOf(
      exit: Exit.Exit<
        { readonly value?: unknown; readonly parts?: unknown },
        Failure | ChannelGone
      >,
    ): Exit.Exit<JsonValue | undefined, Error> {
      const reply = answerOf(exit, title);
      if (!reply) return Exit.fail(endedUnder(quark, "ended", "The quark process ended")(effect));
      if (!reply.ok) {
        const failed = failureOf(reply.error);
        const permission =
          failed.code === "PERMISSION_OFF"
            ? Option.getOrUndefined(permissionDetail(failed.detail))?.permission
            : undefined;
        const declared =
          permission !== undefined &&
          quark.manifest.permissions?.some((entry) => entry.id === permission);
        return Exit.fail(declared ? permissionOff(quark, permission) : reply.error);
      }
      try {
        tooLarge(call.member, jsonBytes(reply.value), QUARK_LIMITS.resultBytes, effect);
        // Every caller meets the same limits, even one that drops the parts.
        const checked = checkedParts(reply.value.parts ?? [], quark, effect);
        parts?.(checked);
        return Exit.succeed(reply.value.value as JsonValue | undefined);
      } catch (error) {
        return Exit.fail(
          isCodedFailure(error) ? error : invalid("Those attachments", "invalid parts"),
        );
      }
    }
  }

  /** One of this quark's calls in flight, as a call it makes into another
   * quark sees it: who is behind it, whom it acts for, and the call itself
   * (`outer`). Undefined once it has ended. */
  const callWithin = (callId: string) => {
    const entry = registry.get(callId);
    if (!entry) return undefined;
    return {
      ...(entry.asker ? { asker: entry.asker } : {}),
      ...(entry.agent ? { agent: entry.agent } : {}),
      outer: entry.outer,
    };
  };

  /**
   * Asks the person for the quark, during its call `callId`, and answers how
   * they decided: `timeout` for a card that closed unanswered, because its
   * call, or one it was made within, ended, or the quark stopped waiting.
   * The call's deadline stands still while the card is open. Its allowed
   * action, or that of a call it was made within, found off as the person
   * would be asked, or at their yes: the quark hears no yes, and the call
   * ends as it would have begun once the person's turn is recorded.
   */
  const confirmation = (
    callId: string,
    input: ConfirmationInput,
  ): Effect.Effect<ConfirmationOutcome> => {
    const during = registry.get(callId);
    if (!during) return Effect.succeed({ decision: "timeout" });
    let refused: Refusal | undefined;
    const card = Effect.gen(function* () {
      const asker = during.asker;
      const caller = asker
        ? yield* asker.pipe(
            Effect.catch((error) =>
              Effect.andThen(
                Effect.sync(() => during.end(error)),
                Effect.fail(undefined),
              ),
            ),
            // It rejects with its ports' failures, each an Error: anything
            // else is Matter's bug.
            Effect.catchDefect((error) =>
              error instanceof Error
                ? Effect.andThen(
                    // Who asked can't be named: the call ends with why, and nobody is asked.
                    Effect.sync(() => during.end(error)),
                    Effect.fail(undefined),
                  )
                : Effect.die(error),
            ),
          )
        : undefined;
      refused = during.outer.refused();
      if (refused) return { decision: "timeout" } as const;
      const asked = yield* of.confirmations.ask(of.identity, input, caller);
      const listened = asked.outcome.pipe(
        Effect.tap(({ decision }) =>
          Effect.sync(() => {
            // The person's verdict is the turn's of every call up the chain
            // as they give it, before a refusal ends one.
            if (asked.waiting && (decision === "confirmed" || decision === "cancelled"))
              during.outer.heard(decision);
          }),
        ),
      );
      const outcome = yield* asked.waiting ? during.outer.asking(listened) : listened;
      if (outcome.decision === "confirmed") refused = during.outer.refused();
      return refused ? ({ decision: "timeout" } as const) : outcome;
    });
    // Its call, or the call that one was made within, ended: the card goes,
    // unanswered, wherever it had got to, and a late yes reaches nothing.
    return Effect.raceFirst(
      during.paused(Effect.scoped(card)),
      during.outer.ended.pipe(Effect.as({ decision: "timeout" } as const)),
    ).pipe(
      Effect.catch(() => Effect.succeed({ decision: "timeout" } as const)),
      Effect.ensuring(Effect.sync(() => refused?.end())),
    );
  };

  /** The call `callId`, while it is live: who is behind it, its end, and
   * where a window its handler opened shows. */
  const live = (callId: string) => {
    const entry = registry.get(callId);
    return entry && { asker: entry.asker, ended: entry.outer.ended, opened: entry.opened };
  };

  /** Every call in flight ends, each with what `ending` answers for what it
   * does: the process has ended or is stopping. */
  const endAll = (ending: (effect: CallContext["effect"]) => Error) => {
    for (const [, entry] of [...registry]) entry.close(ending(entry.effect));
  };

  return { invoke, callWithin, confirmation, live, endAll };
}
