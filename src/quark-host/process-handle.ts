import { fork } from "node:child_process";
import { dirname, join } from "node:path";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { identityOf, type QuarkIdentity } from "../contract/quark-identity.ts";
import type { ProcessRecords } from "../home/processes.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { ownProcess, type StopFailed } from "../owned-process.ts";
import type { OwnAgentEvent } from "../sdk/agent-journal.ts";
import type { CallAgentChange } from "../sdk/call-agent.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { MethodCall } from "../sdk/desktop.ts";
import { failureAccount, failureOf } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";
import { HOST_LIMITS } from "../sdk/limits.ts";
import type { LiveFrame } from "../sdk/live-frame.ts";
import type { WebEvent } from "../sdk/web.ts";
import { openChannel, processPort } from "./channel.ts";
import { makeCommandBroker } from "./command-broker.ts";
import { type DeadlineWheel, makeDeadlineWheel } from "./deadline-wheel.ts";
import type { StopFollows } from "./failures.ts";
import { ownAgentOf, type StampedAgent } from "./own-agent.ts";
import { type AgentsReleaseReason, Confirmations, OwnAgents, WebPages } from "./ports.ts";
import {
  answerOf,
  type CallContext,
  endedUnder,
  makeCalls,
  notRunningNow,
} from "./process-calls.ts";
import {
  type ConfirmationRefusal,
  nativeHandlers,
  type QuarkProcessEvents,
} from "./process-natives.ts";
import {
  type ProviderState,
  type QuarkProcessLaunch,
  quarkMessageSchema,
} from "./process-protocol.ts";
import { processSecrets } from "./process-secrets.ts";
import { type Failure, isFrameEvent, NativeRpcs, QuarkRpcs } from "./rpc.ts";

export type { CallContext, OuterCall } from "./process-calls.ts";
export type { ConfirmationRefusal, QuarkProcessEvents } from "./process-natives.ts";
export type { QuarkProcessLaunch } from "./process-protocol.ts";

const decodeMessage = Schema.decodeUnknownOption(quarkMessageSchema, { onExcessProperty: "error" });

// Each beat wakes the quark and main, Matter hidden or not, so few of them: a
// call has its own deadline, and only a quark stuck with none waits this long.
const HEARTBEAT_MS = 15_000;
const SILENT_MS = 60_000;
/** Loading the bundle has no deadline of its own; start as a whole does. */
const START_MS = 30_000;
/** How much of what Node printed before a process spoke its failure keeps. */
const BEFORE_SPEAKING_MAX = 2_000;
/** How long an ended process's last output may take to arrive. */
const STDERR_DRAIN_MS = 500;

/** How a quark's process ended: Matter ended it (`stopped`), it ended on
 * its own (`died`, with what it printed or the stack it reported), or it
 * stopped answering (`silent`). The one record of its end. */
export type Ended =
  | { readonly kind: "stopped"; readonly reason: string }
  | { readonly kind: "died"; readonly reason: string; readonly trace?: string }
  | { readonly kind: "silent"; readonly reason: string };

/** What the host's plan for the quark tells it as it starts. */
interface StartPlan {
  readonly home: string;
  readonly grants: Record<string, boolean>;
  readonly seen: boolean;
  readonly connections: Record<string, ProviderState>;
  readonly activationMs: number;
}

/** What Matter tells a running quark as it changes; none waits for the quark. */
interface Tell {
  /** Its providers as Matter has them now. */
  readonly providers: (providers: Record<string, ProviderState>) => void;
  /** The person's grants, as they change. Main checks them itself at every
   * call and every yes; the quark's process reads them for `Quark.allowed`. */
  readonly permissions: (grants: Record<string, boolean>) => void;
  readonly seen: (seen: boolean) => void;
  /** News of the quark's own agents, from main. */
  readonly agentsNews: (event: OwnAgentEvent) => void;
  /** What changed about an agent that called this quark. */
  readonly callAgentChanged: (change: CallAgentChange) => void;
  /** What happened to one of this quark's web surfaces, as main saw it. */
  readonly webEvent: (event: WebEvent) => void;
  /** The person set one of its secrets through Matter: its key alone, never the value. */
  readonly secretSet: (key: string) => void;
}

/**
 * One quark process, as Matter's main process holds it, from its start:
 * nothing can be called in it before it is `Ready`. It is its own process
 * group, so ending it ends every subprocess the quark started. Once it has
 * ended, nothing it sends is read again.
 */
export interface QuarkProcess {
  readonly quark: InstalledQuark;
  readonly identity: QuarkIdentity;
  readonly pid: number;
  /** How it ended, once it has. */
  readonly ended: Deferred.Deferred<Ended>;
  /** Its run closed whole: its group and its commands are gone, and what
   * main did for it has settled, so nothing of it can still write. Fails
   * when that couldn't be verified. */
  readonly closed: Deferred.Deferred<void, CleanupUnverified>;
  /** Whether it closed whole, as far as is known now: false while it runs,
   * and for good once that couldn't be verified. */
  readonly exitVerified: Effect.Effect<boolean>;
  /** Done once a stop has been asked. */
  readonly stopAsked: Deferred.Deferred<void>;
  /** Starts the quark with the host's plan: answers once it is ready, or
   * fails with why it isn't (and its process is ended). */
  readonly ready: (plan: StartPlan) => Effect.Effect<Ready, Error>;
  /** Asks the quark to dispose and end; after the grace its group is ended
   * anyway. Answers why its cleanup failed, if it did; fails when its end
   * couldn't be verified. `follows`: what comes after, which the reads in
   * flight are told (the first stop asked says it). */
  readonly stop: (follows: StopFollows) => Effect.Effect<string | undefined, StopFailed>;
  /** Ends its group now. */
  readonly kill: (reason?: string) => Effect.Effect<void, StopFailed>;
  readonly tell: Tell;
  /** One of this quark's calls in flight, as a call it makes into another
   * quark sees it: undefined once it has ended, and before it started. */
  readonly callWithin: ReturnType<typeof makeCalls>["callWithin"];
}

/** A quark process that has started: calls and subscriptions reach it. */
export interface Ready extends QuarkProcess {
  /** One call into the quark (`process-calls.ts`). */
  readonly invoke: (
    call: MethodCall,
    limitMs: number,
    context?: CallContext,
  ) => Effect.Effect<JsonValue | undefined, Error>;
  /** A describing tool's line for a call with `input`, as main checked it
   * (`Describe`): what the quark answered, before main makes it one line.
   * Interrupting it ends the describer. */
  readonly describe: (
    service: string,
    member: string,
    input: JsonValue,
    agent?: StampedAgent,
  ) => Effect.Effect<unknown, Error>;
  /** Follows the state member `member` of `service` as `name`, with its
   * `input` for a state with an input, as main checked it: each frame, from
   * the snapshot on, reaches `frame` in the turn it arrives. Fails with why
   * it was lost: the quark refused or ended it, or its process ended. The
   * scope's end ends it. */
  readonly watch: (
    name: string,
    service: string,
    member: string,
    frame: (frame: LiveFrame) => void,
    input?: unknown,
  ) => Effect.Effect<never, Error, Scope.Scope>;
}

/** A start that ended before the quark said it was ready: `reason` is what
 * its slot logs, never the quark's own coded words. */
export class StartEnded extends Data.TaggedError("StartEnded")<{ readonly reason: string }> {}

/** An end Matter couldn't verify: `description` is what its cleanup said. */
class StopUnverified extends matterFailure<StopUnverified>()("PROCESS_STOP_FAILED", {
  fields: { description: Schema.String },
  unsent: ["description"],
  message: "Matter couldn't confirm that the quark stopped.",
  agentGuidance: ({ description }) =>
    `Restart Matter before starting this quark again.\n${description}`,
  guidance: "Restart Matter before starting this quark again.",
}) {}
/** A quark asked to be ready while it stops: `reason`, how it ended, where it has. */
class QuarkEnding extends matterFailure<QuarkEnding>()("QUARK_NOT_RUNNING", {
  fields: { title: Schema.String, reason: Schema.optionalKey(Schema.String) },
  unsent: ["title", "reason"],
  message: ({ title }) => `${title} is stopping.`,
  guidance: "Start the quark again once Matter has finished stopping it.",
  agentGuidance: ({ title, reason }) =>
    `Start the quark again once Matter has finished stopping it.\n${reason ?? `${title} is stopping.`}`,
}) {}
class QuarkStopped extends matterFailure<QuarkStopped>()("QUARK_NOT_RUNNING", {
  fields: { quark: Schema.String, title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} stopped.`,
}) {}

/** A cleanup failure, in Matter's words for an end it couldn't verify. */
const stopFailed = (error: unknown): StopFailed =>
  failureOf(error).code === "PROCESS_STOP_FAILED"
    ? (error as StopFailed)
    : new StopUnverified({ description: failureAccount(error) });

/** The run's failed cleanup step, kept in `closed`; stop callers get its original failure. */
export class CleanupUnverified extends matterFailure<CleanupUnverified>()("PROCESS_STOP_FAILED", {
  fields: { step: Schema.String, cause: Schema.Defect() },
  unsent: ["step"],
  message: "Matter couldn't confirm that the quark stopped.",
}) {}

const cleanup = (step: string, work: Effect.Effect<void, StopFailed>) =>
  Effect.mapError(work, (cause) => new CleanupUnverified({ step, cause }));

/** Opens one quark's process for the scope it is asked in: the run itself
 * lives in a scope of its own under that one, which the process closes as it
 * ends; the outer scope's end, before that, ends it at once. */
export const openQuarkProcess = Effect.fnUntraced(function* (
  quark: InstalledQuark,
  launch: QuarkProcessLaunch,
  events: QuarkProcessEvents,
  refusal: ConfirmationRefusal,
  /** The ledger's records, which the command broker still takes as an object. */
  records: Pick<ProcessRecords, "track">,
  sharedWheel?: DeadlineWheel,
) {
  const identity = identityOf(quark);
  const outer = yield* Effect.scope;
  const run = yield* Scope.fork(outer);
  const ended = yield* Deferred.make<Ended>();
  const closed = yield* Deferred.make<void, CleanupUnverified>();
  const stopAsked = yield* Deferred.make<void>();
  /** Forks in the outer scope what must outlive the run: its own close. */
  const outlive = yield* FiberSet.makeRuntime<never>();
  // Last of the run's releases: a run that held nothing closed whole.
  yield* Scope.addFinalizer(run, Effect.asVoid(Deferred.succeed(closed, undefined)));
  const owned = yield* Effect.exit(
    ownProcess((leader) =>
      fork(launch.entry, {
        execPath: launch.node,
        execArgv: [],
        ...leader,
        stdio: ["ignore", "ignore", "pipe", "ipc"],
        env: launch.env ?? process.env,
        serialization: "json",
      }),
    ).pipe(Scope.provide(run)),
  );
  const exitVerified = Deferred.poll(closed).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(false),
        onSome: (outcome) =>
          Effect.match(outcome, { onFailure: () => false, onSuccess: () => true }),
      }),
    ),
  );
  /** Ends the run once: its end recorded, then its scope closed. */
  const end = (how: Ended): Effect.Effect<void, StopFailed> =>
    Effect.suspend(() => {
      if (Deferred.doneUnsafe(ended, Effect.succeed(how)))
        outlive(Effect.uninterruptible(Scope.close(run, Exit.void)));
      return Effect.mapError(Deferred.await(closed), ({ cause }) => stopFailed(cause));
    });
  const asStopped = <A>(reason: string, then: Effect.Effect<A, Error>) =>
    Effect.andThen(Effect.ignore(end({ kind: "stopped", reason })), then);
  const common = { quark, identity, ended, closed, exitVerified, stopAsked };
  // Matter couldn't contain or record it: nothing runs that it couldn't end.
  if (Exit.isFailure(owned)) {
    const failure = Cause.squash(owned.cause);
    const refused = new Error(
      failureOf(failure).code === "PROCESS_NOT_CONTAINED"
        ? failureAccount(failure)
        : `The quark process couldn't be recorded: ${failureAccount(failure)}`,
    );
    return {
      ...common,
      pid: 0,
      ready: () => asStopped(refused.message, Effect.fail(refused)),
      stop: () =>
        Effect.andThen(
          Deferred.succeed(stopAsked, undefined),
          Effect.as(end({ kind: "stopped", reason: "Stopped" }), undefined),
        ),
      kill: (reason?: string) => end({ kind: "stopped", reason: reason ?? "Stopped" }),
      tell: silentTell,
      callWithin: () => undefined,
    } satisfies QuarkProcess;
  }
  return yield* openRun(quark, launch, events, refusal, records, {
    ...common,
    owned: owned.value,
    run,
    outlive,
    end,
    sharedWheel,
  }).pipe(Scope.provide(run));
});

const silentTell: Tell = {
  providers: () => {},
  permissions: () => {},
  seen: () => {},
  agentsNews: () => {},
  callAgentChanged: () => {},
  webEvent: () => {},
  secretSet: () => {},
};

const openRun = Effect.fnUntraced(function* (
  quark: InstalledQuark,
  launch: QuarkProcessLaunch,
  events: QuarkProcessEvents,
  refusal: ConfirmationRefusal,
  records: Pick<ProcessRecords, "track">,
  of: {
    readonly identity: QuarkIdentity;
    readonly ended: Deferred.Deferred<Ended>;
    readonly closed: Deferred.Deferred<void, CleanupUnverified>;
    readonly exitVerified: Effect.Effect<boolean>;
    readonly stopAsked: Deferred.Deferred<void>;
    readonly owned: import("../owned-process.ts").Owned<import("node:child_process").ChildProcess>;
    readonly run: Scope.Closeable;
    readonly outlive: <A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E>;
    readonly end: (how: Ended) => Effect.Effect<void, StopFailed>;
    readonly sharedWheel: DeadlineWheel | undefined;
  },
) {
  const { identity, ended, closed, stopAsked, owned, end, outlive, sharedWheel } = of;
  const { child } = owned;
  const { title } = quark.manifest;
  const pid = child.pid ?? 0;
  const done = () => Deferred.isDoneUnsafe(ended);
  const stopping = () => done() || Deferred.isDoneUnsafe(stopAsked);
  /** Forks into the run's scope: it ends with the run. */
  const within = yield* FiberSet.makeRuntime<never>();
  const fork = <A, E>(effect: Effect.Effect<A, E>) => void within(effect);
  const commands = yield* makeCommandBroker(
    {
      node: launch.node,
      entry: join(dirname(launch.entry), "command-launcher.mjs"),
      env: launch.env,
    },
    records,
    (error) => events.commandFailed(error),
  );
  const secrets = yield* processSecrets(quark, identity, stopping);
  const agents = yield* OwnAgents;
  // Its pages, in a scope of their own in the run's: they close as a stop
  // begins, and with the run however it ends.
  const pagesScope = yield* Scope.fork(of.run);
  const pages = yield* (yield* WebPages)
    .open(identity, (event) => self.tell.webEvent(event))
    .pipe(Scope.provide(pagesScope));
  // What Node printed before the process spoke, for a failure to keep; and
  // the stack a crash reported. Both belong to how the run ends.
  let beforeSpeaking: string | undefined = "";
  let crash: { error: string; stack?: string } | undefined;
  let stopFollows: StopFollows | undefined;
  const exited = Deferred.makeUnsafe<void>();
  child.once("exit", () => Deferred.doneUnsafe(exited, Effect.void));
  // A child that never started reports it here, and that is its end; a
  // later failure (a message it couldn't be sent) isn't, and is kept in its
  // log. Every one is heard, or Node throws the next in main. Its exit, or
  // the first end said, wins.
  child.on("error", (error) => {
    if (child.pid !== undefined) {
      fork(events.log("error", `Matter's channel to it failed: ${error.message}`, undefined));
      return;
    }
    Deferred.doneUnsafe(exited, Effect.void);
    fork(end({ kind: "died", reason: error.message }));
  });
  // The run's end, before anything else is released: what it holds ends,
  // its group is gone, and what main did for it has settled.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      Deferred.doneUnsafe(ended, Effect.succeed({ kind: "stopped", reason: "Stopped" }));
      const how = yield* Deferred.await(ended);
      calls.endAll(endedUnder(quark, "ended", how.reason));
      yield* Scope.close(pagesScope, Exit.void);
      const cleaned = yield* Effect.all(
        [
          // Its exit is awaited only once its group's end is verified.
          cleanup("quark group", Effect.andThen(owned.kill, Deferred.await(exited))),
          cleanup("commands", Effect.mapError(commands.close, stopFailed)),
          cleanup(
            "secrets",
            secrets.drain.pipe(Effect.catchDefect((defect) => Effect.fail(stopFailed(defect)))),
          ),
          cleanup(
            "agents",
            Effect.mapError(
              agents.release(
                identity,
                how.kind === "stopped"
                  ? ({
                      kind: "stopped",
                      follows: stopFollows ?? "quarks",
                    } satisfies AgentsReleaseReason)
                  : ({ kind: "crash" } satisfies AgentsReleaseReason),
              ),
              (error) => stopFailed(error),
            ),
          ),
        ],
        { concurrency: "unbounded", mode: "result" },
      );
      const failed = cleaned.find((result) => result._tag === "Failure");
      if (failed?._tag === "Failure") {
        yield* events.commandFailed(failureOf(failed.failure.cause));
        yield* Deferred.fail(closed, failed.failure);
      } else yield* Deferred.succeed(closed, undefined);
    }),
  );
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const data = (chunk: Buffer) => {
        if (beforeSpeaking !== undefined)
          beforeSpeaking = `${beforeSpeaking}${chunk.toString("utf8")}`.slice(-BEFORE_SPEAKING_MAX);
      };
      child.stderr?.on("data", data);
      return data;
    }),
    (data) => Effect.sync(() => child.stderr?.off("data", data)),
  );
  const wheel = sharedWheel ?? (yield* makeDeadlineWheel);
  const beat = yield* heartbeatWatchdog(
    launch.heartbeatMs ?? HEARTBEAT_MS,
    launch.silentMs ?? SILENT_MS,
    Effect.ignore(end({ kind: "silent", reason: "The quark stopped responding" })),
  );
  /** Each subscription made here, by its name, while it is open. */
  const watches = new Map<string, (frame: LiveFrame) => void>();
  const receive = (raw: unknown) => {
    if (done()) return;
    beforeSpeaking = undefined;
    // A frame is the hot path: its subscription's reader takes it as it is.
    if (isFrameEvent(raw)) return void watches.get(raw.watch)?.(raw.frame);
    // The event lane carries only these; anything else is dropped.
    const parsed = decodeMessage(raw);
    if (Option.isNone(parsed)) return;
    const message = parsed.value;
    switch (message.type) {
      case "heartbeat":
        beat();
        return;
      case "crashed":
        crash = { error: message.error, ...(message.stack ? { stack: message.stack } : {}) };
        return;
      default:
        // Every message has a case: one added without one doesn't compile.
        message satisfies never;
    }
  };
  // The calls and the channel's handlers are made before it, and reach it
  // once it is open: nothing calls them before.
  const calls = makeCalls({
    quark,
    identity,
    wheel,
    fork,
    client: () => channel.client,
    confirmations: yield* Confirmations,
    callsFull: events.callsFull,
  });
  const channel = yield* openChannel(processPort(child), {
    served: NativeRpcs,
    called: QuarkRpcs,
    handlers: yield* nativeHandlers({
      quark,
      identity,
      events,
      refusal,
      calls,
      commands,
      secrets,
      pages,
      stopping,
      stopped: Effect.raceFirst(Deferred.await(stopAsked), Effect.asVoid(Deferred.await(ended))),
      spoke: () => {
        beforeSpeaking = undefined;
      },
      emit: (event) => void channel.emit(event),
    }),
    onEvent: receive,
  });
  // The process ending on its own: what it printed before it spoke is its
  // failure's, once Node has written it.
  fork(
    Effect.gen(function* () {
      yield* Deferred.await(exited);
      const stderr = child.stderr;
      if (beforeSpeaking !== undefined && stderr && !stderr.readableEnded)
        yield* Effect.callback<void>((resume) => {
          const drained = () => resume(Effect.void);
          stderr.once("end", drained);
          return Effect.sync(() => stderr.off("end", drained));
        }).pipe(Effect.timeoutOption(STDERR_DRAIN_MS));
      const printed = crash ? undefined : beforeSpeaking?.trim();
      const trace = crash?.stack ?? (printed || undefined);
      yield* Effect.ignore(
        end({
          kind: "died",
          reason: crash
            ? `Crashed: ${crash.error}`
            : `The quark process stopped (${child.signalCode ?? child.exitCode ?? "unknown"})${printed ? " before it started; its log has what Node printed" : ""}`,
          ...(trace ? { trace } : {}),
        }),
      );
    }),
  );
  const discard = { discard: true } as const;
  /** Tells the quark a fact; nothing waits for it. */
  const say = <A, E>(send: Effect.Effect<A, E>) => {
    if (!done()) fork(send);
  };
  const kill = (reason?: string) => end({ kind: "stopped", reason: reason ?? "Stopped" });
  const stopped = Deferred.makeUnsafe<string | undefined, StopFailed>();
  const stopWork = Effect.fnUntraced(function* (follows: StopFollows) {
    stopFollows = follows;
    calls.endAll(endedUnder(quark, follows, "The quark is stopping"));
    yield* Scope.close(pagesScope, Exit.void);
    const asked = yield* commands.close.pipe(
      Effect.mapError(failureAccount),
      Effect.matchEffect({
        onFailure: (error) => Effect.succeed({ error }),
        onSuccess: () =>
          done() || !child.connected ? Effect.succeed({ error: undefined }) : channel.client.Stop(),
      }),
      Effect.timeoutOrElse({
        duration: HOST_LIMITS.shutdownMs,
        orElse: () => Effect.succeed({ error: "Quark shutdown deadline exceeded" }),
      }),
      Effect.exit,
    );
    const how = Deferred.isDoneUnsafe(ended) ? yield* Deferred.await(ended) : undefined;
    const failure = Exit.isSuccess(asked) ? asked.value.error : how?.reason;
    yield* Deferred.complete(stopped, Effect.as(kill(failure), failure));
  });
  const stop = (follows: StopFollows): Effect.Effect<string | undefined, StopFailed> =>
    Effect.suspend(() => {
      if (Deferred.isDoneUnsafe(stopAsked)) return Deferred.await(stopped);
      // Ended already, without being asked: there is nothing left to stop.
      if (done())
        return Effect.as(
          Effect.mapError(Deferred.await(closed), ({ cause }) => stopFailed(cause)),
          undefined,
        );
      Deferred.doneUnsafe(stopAsked, Effect.void);
      outlive(Effect.uninterruptible(stopWork(follows)));
      return Deferred.await(stopped);
    });
  const self: Ready = {
    quark,
    identity,
    pid,
    ended,
    closed,
    exitVerified: of.exitVerified,
    stopAsked,
    stop,
    kill,
    ready: (plan) =>
      Effect.suspend(() => {
        if (stopping())
          return Effect.flatMap(Deferred.poll(ended), (how) =>
            Effect.flatMap(Option.isSome(how) ? how.value : Effect.succeed(undefined), (end) =>
              Effect.fail(new QuarkEnding({ title, reason: end?.reason })),
            ),
          );
        if (!pid) {
          const error = new StartEnded({ reason: "The quark process didn't start" });
          return Effect.andThen(Effect.ignore(kill(error.reason)), Effect.fail(error));
        }
        const start = channel.client
          .Start({
            plan: {
              quark,
              ...plan,
              heartbeatMs: launch.heartbeatMs ?? HEARTBEAT_MS,
              ...(launch.resolveFrom ? { resolveFrom: launch.resolveFrom } : {}),
            },
          })
          .pipe(
            Effect.timeoutOrElse({
              duration: START_MS,
              orElse: () =>
                Effect.fail({
                  message: `Its process wasn't ready within ${START_MS / 1000} s`,
                } satisfies Failure),
            }),
            Effect.exit,
            Effect.flatMap((exit) => {
              const answer = answerOf(exit, title);
              // None: its process ended, which says why below.
              return answer ? Effect.succeed(answer) : Effect.never;
            }),
          );
        const halted = Effect.raceFirst(
          Deferred.await(stopAsked),
          Effect.asVoid(Deferred.await(ended)),
        ).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              Effect.flatMap(Deferred.poll(ended), (how) =>
                Effect.flatMap(Option.isSome(how) ? how.value : Effect.succeed(undefined), (end) =>
                  Effect.fail(new StartEnded({ reason: end?.reason ?? "The quark is stopping" })),
                ),
              ),
            ),
          ),
        );
        // Its end, or a stop, decides first; then its answer, which a failed
        // start's own end can't overtake.
        return Effect.flatMap(Effect.raceFirst(start, halted), (answer) => {
          beat();
          return answer.ok
            ? Effect.succeed(self)
            : Effect.andThen(Effect.ignore(kill(answer.error.message)), Effect.fail(answer.error));
        });
      }),
    tell: {
      providers: (providers) => say(channel.client.ProviderStates({ providers }, discard)),
      permissions: (grants) => say(channel.client.Grants({ grants }, discard)),
      seen: (seen) => say(channel.client.Seen({ seen }, discard)),
      agentsNews: (event) => say(channel.client.AgentsNews({ event }, discard)),
      callAgentChanged: (change) => say(channel.client.CallAgentChanged({ change }, discard)),
      webEvent: (event) => say(channel.client.WebEvent({ event })),
      secretSet: (key) => say(channel.client.SecretSet({ key }, discard)),
    },
    invoke: (call, limitMs, context) =>
      Effect.suspend(() =>
        done() ? Effect.fail(notRunningNow(quark)) : calls.invoke(call, limitMs, context),
      ),
    describe: (service, member, input, agent) =>
      Effect.suspend(() => {
        const ownAgent = ownAgentOf(agent, quark.installation);
        return done()
          ? Effect.fail(notRunningNow(quark))
          : Effect.flatMap(
              Effect.exit(
                channel.client.Describe({
                  service,
                  member,
                  input,
                  ...(ownAgent === undefined ? {} : { ownAgent }),
                }),
              ),
              (exit) => {
                const answer = answerOf(exit, title);
                if (!answer) return Effect.fail(notRunningNow(quark));
                return answer.ok ? Effect.succeed(answer.value.value) : Effect.fail(answer.error);
              },
            );
      }),
    watch: (name, service, member, frame, input) =>
      Effect.gen(function* () {
        if (done() || watches.has(name)) return yield* Effect.fail(notRunningNow(quark));
        // Its own envelope ends it, never an interrupt: its `Watch` answers,
        // and no frame of it follows. One that answered by itself (a state
        // with an input whose work failed) is ended already: an `Unwatch`
        // then would wait in the process for the next watch of its name.
        let answered = false;
        yield* Effect.acquireRelease(
          Effect.sync(() => watches.set(name, frame)),
          () =>
            Effect.sync(() => {
              watches.delete(name);
              if (!answered) say(channel.client.Unwatch({ watch: name }, discard));
            }),
        );
        const watching = within(
          channel.client.Watch({
            watch: name,
            service,
            member,
            ...(input === undefined ? {} : { input }),
          }),
        );
        const exit = yield* Fiber.await(watching);
        answered = true;
        const answer = answerOf(exit, title);
        return yield* Effect.fail(
          answer && !answer.ok
            ? answer.error
            : new QuarkStopped({ quark: quark.manifest.id, title }),
        );
      }),
    callWithin: calls.callWithin,
  };
  return self as QuarkProcess;
});

/** Count ticks, not elapsed time: after system sleep a healthy quark's next
 * beat may arrive just after main's watchdog wakes. Answers what a beat
 * calls. */
const heartbeatWatchdog = Effect.fnUntraced(function* (
  heartbeatMs: number,
  silentMs: number,
  expired: Effect.Effect<void>,
) {
  const every = heartbeatMs * 2;
  const limit = Math.max(2, Math.ceil(silentMs / every));
  let beaten = true;
  let silent = 0;
  yield* Effect.sleep(every).pipe(
    Effect.andThen(
      Effect.suspend(() => {
        silent = beaten ? 0 : silent + 1;
        beaten = false;
        return silent >= limit ? expired : Effect.void;
      }),
    ),
    Effect.forever,
    Effect.forkScoped,
  );
  return () => {
    beaten = true;
  };
});
