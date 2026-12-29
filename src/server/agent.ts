import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as SubscriptionRef from "effect/SubscriptionRef";
import * as SynchronizedRef from "effect/SynchronizedRef";
import type { AgentEvent } from "../agent/bridge.ts";
import type { EngineId } from "../agent/engines.ts";
import { endRecorded } from "../agent/process-tree.ts";
import {
  type AgentReply,
  type AgentRequest,
  type ConversationEarlierRead,
  type ConversationEntriesRead,
  type ConversationItem,
  type ConversationReadAsk,
  type ConversationWindowRead,
  isAnswered,
  LINKED_REPLIES,
  type LinkedReply,
  type LinkedRequest,
  PICK_OUTCOMES,
  type QuarkAgentKey,
  type QuarkAgentRequest,
  type ResetLimit,
  type UnderCall,
} from "../agent/protocol.ts";
import type { MatterChange, QuarkAgentOwner, QuarkAgentSnapshot } from "../agent/quark-sessions.ts";
import type { IntegrationRequest } from "../contract/integrations.ts";
import type { HomeFileUnreadable, HomeFileWriteFailed, StoredFailure } from "../home/file.ts";
import { RecordedProcesses } from "../home/processes.ts";
import { deleteInstallation, recordedInstallations } from "../home/quark-agents.ts";
import type { MatterReport } from "../home/transcript.ts";
import { type KeyedListeners, keyedListeners, type Listeners, listeners } from "../listeners.ts";
import { ProcessLedger } from "../owned-process.ts";
import { EndpointAccess, unavailableCause } from "../quark-host/endpoint-access.ts";
import type { AgentsReleaseReason } from "../quark-host/ports.ts";
import type { AgentForkPlace } from "../sdk/agents.ts";
import type { Attachment } from "../sdk/attachments.ts";
import { isCodedFailure } from "../sdk/coded-error.ts";
import type {
  ConversationAddress,
  ConversationTarget,
  HelperConversation,
  OwnConversation,
  ParentConversation,
  QuarkConversation,
  SideConversation,
} from "../sdk/conversations.ts";
import type { CutOffKind } from "../sdk/cut-off.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import type { Person } from "../sdk/person.ts";
import type { AgentPreferences } from "../sdk/preferences.ts";
import type { QuickAnswerRequest } from "../sdk/quick-answer.ts";
import { unmoved } from "../unmoved.ts";
import {
  AgentNotRunning,
  AgentNotStarted,
  AgentsUnavailable,
  type AskFailure,
} from "./agent/failures.ts";
import {
  type ComputerAskCancelled,
  type ComputerAsked,
  type CopyAsked,
  type DescribeAsked,
  makeHeard,
} from "./agent/heard.ts";
import { makeKept, ownerName, sameAgent } from "./agent/kept.ts";
import { type Ended, makeOwned } from "./agent/owned.ts";
import { type AgentProcess, startProcess } from "./agent/process.ts";
import { type OpenAgent, type QuarkAgentEvent, reopening } from "./agent/reopen.ts";
import { Attachments } from "./attachments.ts";

/** Why a message's attachments couldn't be kept before it went. */
type CommitFailure = Effect.Error<ReturnType<Attachments["Service"]["commit"]>>;

export type { QuarkAgentEvent } from "./agent/reopen.ts";

/** A request that never reached the agent process, as the person reads it. */
const NOT_RUNNING: Problem = { code: "AGENT_NOT_RUNNING", message: "Matter's agent isn't running" };

/** What the agent needs of main that main's layer doesn't hold yet. */
export class AgentPorts extends Context.Service<
  AgentPorts,
  {
    /** The skills folders of the quarks a session starting now gets. */
    readonly skills: Effect.Effect<string[]>;
    /** The tools of Matter's endpoint that only read, and those that ask
     * the person themselves, as it lists them now. */
    readonly reads: Effect.Effect<{ tools: string[]; asking: string[] }>;
    /** Who the person said they are, as it is now. */
    readonly person: Effect.Effect<Person>;
    /** Each time what Matter's endpoint lists of the quarks' tools moves. */
    readonly toolsMoved: Stream.Stream<void>;
    /** A line for the agent process's log, `_agent.log`. */
    readonly log: (line: string, detail?: string) => Effect.Effect<void>;
    /** The devices paired here now; none when their record can't be read. */
    readonly paired: Effect.Effect<readonly string[] | null>;
    /** Holds `port` as Matter's own for the scope this runs in (`OwnPorts`). */
    readonly hold: (port: number) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@matter/AgentPorts") {}

/** Where the agent process is: none yet, one running in its own scope, or
 * Matter quitting, which starts none. */
type Phase =
  | { readonly kind: "none" }
  | {
      readonly kind: "running";
      readonly process: AgentProcess;
      readonly scope: Scope.Closeable;
      readonly ended: Fiber.Fiber<void>;
    }
  | { readonly kind: "quit" };

/** An installation's requests of its agents: taken while it is open, and
 * waited for by its close, which refuses new ones. */
interface Installation {
  readonly kind: "open" | "closing";
  readonly scope: Scope.Closeable;
  readonly work: FiberSet.FiberSet<unknown, unknown>;
}

/**
 * Main's side of the agent process. It starts the process when one is first
 * needed, relays the window's and quarks' requests to it and its news to
 * whoever hears it, records every process it runs, and ends it as Matter
 * quits. What it keeps of agents is what a window that reloads, or a quark's
 * card, reads again.
 */
export class Agent extends Context.Service<
  Agent,
  {
    /** Matter's agent's view now: none while no agent process runs. */
    readonly view: SubscriptionRef.SubscriptionRef<import("../agent/view.ts").AgentView | null>;
    /** What the window hears: each view, and an end, with why when it said so. */
    readonly events: Listeners<AgentEvent>;
    /** What quarks' agents ask the person now, each named for the card. */
    readonly waiting: SubscriptionRef.SubscriptionRef<import("../agent/bridge.ts").AgentWaiting[]>;
    /** Quark conversations and their activity, named as on the card. */
    readonly activity: SubscriptionRef.SubscriptionRef<
      import("../agent/bridge.ts").QuarkAgentActivity[]
    >;
    /** News of Matter's agent's conversation, of its side questions, of
     * quarks' agents, and a usage limit nothing took over. */
    readonly matterNews: Listeners<MatterChange>;
    readonly ownNews: Listeners<{ conversation: OwnConversation; change: MatterChange }>;
    /** A linked helper's stored access changed (mode update, close or process end). */
    readonly helperAccessChanged: Listeners<void>;
    readonly quarkNews: Listeners<QuarkAgentEvent>;
    readonly limited: Listeners<{ owner: ConversationAddress; reset: ResetLimit }>;
    /** What another computer follows of the trees it started here changed,
     * under that computer's device's ID (`LinkedTrees`). */
    readonly linkedNews: KeyedListeners<void>;
    /** What another computer's agents ask of the trees they start here. */
    readonly linked: <R extends LinkedRequest>(
      request: R,
    ) => Effect.Effect<LinkedReply<R["kind"]>, AskFailure>;
    /** What a call an agent asks to make would do, which the host, built
     * over this, answers (`describeCall`). */
    readonly describes: Listeners<DescribeAsked>;
    /** The agent process's asks of another computer, which the host, built
     * over this, answers through `Computers`. */
    readonly computerAsks: Listeners<ComputerAsked | ComputerAskCancelled>;
    /** What the agents ask of their quarks' worktrees (`copy-ask`). */
    readonly copyAsks: Listeners<CopyAsked>;
    /** How many helpers this computer's agents have open on each computer. */
    readonly helpersElsewhere: Listeners<Readonly<Record<string, number>>>;
    /** What the person did to a computer, for the helpers there: answered
     * with how many were open there. */
    readonly computerHelpers: (
      computer: string,
      act: "count" | "stop" | "removed" | "off" | "on",
    ) => Effect.Effect<number, AskFailure>;
    readonly accessOf: (
      conversation: "matter" | QuarkAgentKey,
    ) => Effect.Effect<import("../agent/engines.ts").AgentAccess>;
    /** The mode it works in now, as its engine names it (`kept.modeOf`). */
    readonly modeOf: (conversation: "matter" | QuarkAgentKey) => Effect.Effect<string>;
    /** The known access of a linked helper running here, or undefined when
     * read-only, plan, unknown or not yet seen. */
    readonly helperAccessOf: (
      helper: HelperConversation,
    ) => Effect.Effect<import("../agent/engines.ts").AgentAccess | undefined>;
    /** A request from the window; the process starts if it hasn't. One that
     * can't go says why, so the window keeps what it asked. */
    readonly request: (request: AgentRequest) => Effect.Effect<AgentReply>;
    /** Bounded window read computed inside the agent process so window reads
     * don't copy full journals across Node IPC. */
    readonly readConversation: {
      (
        conversation: ConversationTarget,
        read: Extract<ConversationReadAsk, { kind: "window" }>,
      ): Effect.Effect<ConversationWindowRead, AskFailure | AgentsUnavailable>;
      (
        conversation: ConversationTarget,
        read: Extract<ConversationReadAsk, { kind: "earlier" }>,
      ): Effect.Effect<ConversationEarlierRead, AskFailure | AgentsUnavailable>;
      (
        conversation: ConversationTarget,
        read: Extract<ConversationReadAsk, { kind: "entries" }>,
      ): Effect.Effect<ConversationEntriesRead, AskFailure | AgentsUnavailable>;
    };
    /** New chat from here on a quark's agent: the fork's address, where its
     * quark's hook said (`into`). */
    readonly fork: (
      from: QuarkConversation,
      turn: string,
      summary: boolean,
      into: AgentForkPlace,
    ) => Effect.Effect<QuarkConversation, AskFailure>;
    readonly openSide: (from: ParentConversation) => Effect.Effect<SideConversation, AskFailure>;
    readonly closeSide: (side: SideConversation) => Effect.Effect<void, AskFailure>;
    /** The folder a side question open now works in, whatever became of its parent since. */
    readonly sideFolder: (side: SideConversation) => Effect.Effect<string | undefined>;
    /** A quark's request of one of its agents. `owner.installation` is the
     * one the request came from: main's to say, never the quark's. */
    readonly quarkAgent: (
      owner: QuarkAgentOwner,
      request: QuarkAgentRequest,
    ) => Effect.Effect<unknown, AskFailure | AgentsUnavailable | CommitFailure>;
    /** A quick answer; interrupted, the agent process cancels it. */
    readonly generate: (
      installation: string,
      title: string,
      request: QuickAnswerRequest,
    ) => Effect.Effect<unknown, AskFailure | AgentsUnavailable>;
    readonly integrations: (request: IntegrationRequest) => Effect.Effect<unknown, AskFailure>;
    /** An engine's choices; `held`: only the catalogue Matter holds, or null. */
    /** `chosen`: the person uses the engine for a conversation, a new
     * box open on it, which readies what it needs first; otherwise a listing. */
    readonly engineOptions: (
      engine: EngineId,
      held?: true,
      chosen?: boolean,
    ) => Effect.Effect<unknown, AskFailure>;
    readonly quarkAgentsList: (
      installation: string,
    ) => Effect.Effect<unknown, AskFailure | AgentsUnavailable>;
    /** Matter's own message to one of a quark's agents, or a quark's through
     * Matter, kept until written there. It names the life it is for (`record`). */
    readonly tellQuarkAgent: (
      owner: QuarkAgentKey,
      report: MatterReport & { record: string },
    ) => Effect.Effect<void, AskFailure>;
    /** Matter's own message to its agent's conversation, kept until written. */
    readonly tell: (report: MatterReport) => Effect.Effect<void, AskFailure>;
    /** Something for one conversation alone (a card, a page, a schedule's run,
     * an app's request, the person's act), answered once that conversation
     * has it. A quark agent's is refused while its quark stops. */
    readonly toConversation: (
      to: ConversationAddress,
      item: ConversationItem,
    ) => Effect.Effect<unknown, AskFailure | AgentsUnavailable | CommitFailure>;
    /** The quark stopped: nothing more of its installation is taken, what
     * was taken settles, its agents close, then whatever their engines still
     * run ends, before the quark may start again. */
    readonly closeQuarkAgents: (
      installation: string,
      reason?: AgentsReleaseReason,
    ) => Effect.Effect<void, Ended>;
    /** Which recorded agents of `installation` aren't open yet and have a
     * cut-off turn ready to carry on under the person's preference. */
    readonly cutOffQuarkAgents: (
      installation: string,
    ) => Effect.Effect<readonly string[], AskFailure>;
    /** Matter is quitting: a quark's agents closed from now on end a turn
     * they run cut off by the quit, not as their quark stopped. */
    readonly quitting: Effect.Effect<void>;
    /** Matter is quitting to install an update: interrupted turns say
     * "Matter updated" instead of "Matter quit". */
    readonly updating: Effect.Effect<void>;
    /** Clears `updating` if the restart or install failed so later stops are
     * classified by their own reason. */
    readonly clearUpdating: Effect.Effect<void>;
    /** The quarks installed now: every other installation's agents go. */
    readonly quarksInstalled: (
      installations: readonly string[],
    ) => Effect.Effect<void, AskFailure | StoredFailure | HomeFileUnreadable | HomeFileWriteFailed>;
    /** What a call shows under it, for the conversation that made the call. */
    readonly showUnderCall: (to: ConversationAddress, shown: UnderCall) => Effect.Effect<void>;
    /** The person changed what they said about themselves. */
    readonly personChanged: (person: Person) => Effect.Effect<void>;
    /** The person changed agent preferences. */
    readonly preferencesChanged: (preferences: AgentPreferences) => Effect.Effect<void>;
    /** Which agent conversations have a task still running or waiting in Matter. */
    readonly tasksWorking: (conversations: readonly ConversationAddress[]) => Effect.Effect<void>;
    /** In development: a rebuilt agent process replaces a running one. */
    readonly restart: Effect.Effect<void>;
  }
>()("@matter/Agent") {
  /** Needs main's `Attachments`, the home's ledger, Matter's endpoint and `AgentPorts`. */
  static readonly layer = (config: AgentConfig) => Layer.effect(Agent, make(config));
}

interface AgentConfig {
  node: string;
  entry: string;
  home: string;
  /** Matter couldn't read the login shell's PATH (`LoginPath.unread`). */
  pathUnread: boolean;
}

const make = Effect.fn("Agent.make")(function* (config: AgentConfig) {
  const scope = yield* Effect.scope;
  /** Where each agent process's scope, and what watches it end, lives:
   * closed only after quitting has asked the process to end. */
  const processes = yield* Scope.fork(scope);
  const ports = yield* AgentPorts;
  const access = yield* EndpointAccess;
  const attachments = yield* Attachments;
  const ledger = yield* ProcessLedger;
  const { unmovedRecords } = yield* RecordedProcesses;
  const kept = yield* makeKept();
  const owned = yield* makeOwned(unmovedRecords, ports.log, processes, (left) =>
    // The kill code is still promise code.
    unmoved(() => endRecorded(left)),
  );
  const events = listeners<AgentEvent>();
  const matterNews = listeners<MatterChange>();
  const ownNews = listeners<{ conversation: OwnConversation; change: MatterChange }>();
  const helperAccessChanged = listeners<void>();
  const quarkNews = listeners<QuarkAgentEvent>();
  const limited = listeners<{ owner: ConversationAddress; reset: ResetLimit }>();
  const describes = listeners<DescribeAsked>();
  const computerAsks = listeners<ComputerAsked | ComputerAskCancelled>();
  const copyAsks = listeners<CopyAsked>();
  const helpersElsewhere = listeners<Readonly<Record<string, number>>>();
  const linkedNews = keyedListeners<void>();
  const phase = yield* SynchronizedRef.make<Phase>({ kind: "none" });
  /** Every quark agent open now, as its quark last opened it: an agent
   * process that ends takes them with it, and the next opens each again. */
  const openAgents = yield* Ref.make<ReadonlyMap<string, OpenAgent>>(new Map());
  /** Conversations with live tasks in Matter, replayed if the agent process restarts. */
  const liveTaskOwners = yield* Ref.make<readonly ConversationAddress[]>([]);
  const installations = yield* SynchronizedRef.make<ReadonlyMap<string, Installation>>(new Map());
  /** Held while quark agents are opened again: a quark's own requests wait for it. */
  const reopenLane = yield* Semaphore.make(1);
  const deaths = yield* Queue.unbounded<void>();
  const reopener = yield* FiberHandle.make<void, never>();

  /** The ports the agent process's engines' servers listen at, each held
   * until it says it no longer does, or the process ends. */
  const enginePorts = yield* Ref.make<ReadonlyMap<number, Scope.Closeable>>(new Map());
  const letGo = (port: number) =>
    Effect.flatMap(
      Ref.modify(enginePorts, (all) => {
        const rest = new Map(all);
        rest.delete(port);
        return [all.get(port), rest] as const;
      }),
      (held) => (held ? Scope.close(held, Exit.void) : Effect.void),
    );
  const listening = (port: number, open: boolean) =>
    Effect.gen(function* () {
      yield* letGo(port);
      if (!open) return;
      const held = yield* Scope.fork(processes);
      yield* Scope.provide(ports.hold(port), held);
      yield* Ref.update(enginePorts, (all) => new Map(all).set(port, held));
    });
  const heard = makeHeard({
    kept,
    listening,
    owned,
    helperToken: access.issueHelper,
    skills: ports.skills,
    paired: ports.paired,
    reads: ports.reads,
    log: ports.log,
    describes,
    computerAsks,
    copyAsks,
    helpersElsewhere,
    events,
    matterNews,
    ownNews,
    helperAccessChanged,
    quarkNews,
    limited,
    linkedNews,
  });

  /** Starts the agent process for a scope of its own, inside the service's.
   * Its start and its watcher are one step no interruption splits (the
   * caller's fiber may be a request quit interrupts): a process started and
   * never watched would leave `phase` empty, and the next request would
   * start another beside it. The waits before it stay interruptible, and so
   * does the start itself, whose own failure closes its scope. */
  const launch = Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      // Matter's endpoint, and Matter's agent's own token for it.
      const mcp = yield* restore(access.address).pipe(
        Effect.map(({ url, agentToken }) => ({ url, token: agentToken })),
        Effect.mapError((failure) => new AgentNotStarted({ cause: unavailableCause(failure) })),
      );
      // What the last agent process ran has ended before the next runs
      // anything: two engines never work one folder at once.
      yield* restore(owned.settled);
      yield* restore(owned.verified);
      const person = yield* restore(ports.person);
      const processScope = yield* Scope.fork(processes);
      const working = yield* Ref.get(liveTaskOwners);
      const replay = [
        ...(yield* Ref.get(kept.reports)).values(),
        ...(yield* Ref.get(kept.quarkReports)).values(),
        ...(working.length
          ? [{ type: "tasks-working" as const, conversations: [...working] }]
          : []),
      ];
      const started = yield* restore(
        startProcess({
          node: config.node,
          entry: config.entry,
          home: config.home,
          pathUnread: config.pathUnread,
          mcp,
          person,
          replay,
          heard,
        }).pipe(Scope.provide(processScope), Effect.provideService(ProcessLedger, ledger)),
      ).pipe(Effect.onError(() => Scope.close(processScope, Exit.void)));
      const ended = yield* Effect.forkIn(processEnded(started, processScope), processes);
      return { kind: "running" as const, process: started, scope: processScope, ended };
    }),
  );

  /** The agent process, started when none runs: two callers get the same one. */
  const running: Effect.Effect<AgentProcess, AskFailure> = SynchronizedRef.modifyEffect(
    phase,
    (now): Effect.Effect<readonly [AgentProcess, Phase], AskFailure> => {
      if (now.kind === "running") return Effect.succeed([now.process, now]);
      if (now.kind === "quit") return Effect.fail(new AgentNotRunning({}));
      return Effect.map(launch, (started) => [started.process, started] as const);
    },
  ).pipe(
    Effect.tapError((error) =>
      Effect.andThen(
        ports.log(
          `The agent couldn't start: ${problemOf(error instanceof AgentNotStarted ? error.cause : error).message}`,
        ),
        events.tell({ type: "ended" }),
      ),
    ),
  );

  /** The agent process ended. What it ran still runs in groups of its own:
   * main ends it, then drops the records. Unasked, the window hears why, and
   * the log keeps what it last printed when it failed without saying why. */
  const processEnded = Effect.fn("Agent.processEnded")(function* (
    ending: AgentProcess,
    processScope: Scope.Closeable,
  ) {
    const exited = yield* ending.exited;
    const quitting = yield* SynchronizedRef.modifyEffect(phase, (now) =>
      Effect.gen(function* () {
        // What it opened for the person, such as a sign-in's browser, runs on.
        yield* ending.release;
        yield* Scope.close(processScope, Exit.void);
        // Its engines' servers ended with it.
        yield* Effect.forEach([...(yield* Ref.get(enginePorts)).keys()], letGo, { discard: true });
        yield* owned.endAll;
        yield* kept.processEnded;
        yield* helperAccessChanged.tell(undefined);
        const mine = now.kind === "running" && now.process === ending;
        return [now.kind === "quit", mine ? ({ kind: "none" } as const) : now] as const;
      }),
    );
    // An end while they were being opened again leaves them failed, with no
    // second try, so an agent process that can't run isn't started in a loop.
    if (!quitting) {
      yield* Queue.offer(deaths, undefined);
      yield* FiberHandle.run(reopener, reopening(reopenPort, deaths, reopenLane.withPermit), {
        onlyIfMissing: true,
      });
    }
    yield* ports.log(`The agent process ended: ${exited.why}`, exited.printed);
    yield* events.tell(
      quitting
        ? { type: "view", view: null }
        : { type: "ended", ...(exited.problem ? { problem: exited.problem } : {}) },
    );
  });

  const ask = (message: Parameters<AgentProcess["ask"]>[0]) =>
    Effect.flatMap(running, (started) => started.ask(message));

  /** A request of an installation's agents, refused while that installation
   * stops, and counted until it settles, so its stop waits for it. */
  const admitted = <A, E>(installation: string, work: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      const taking = yield* SynchronizedRef.modifyEffect(
        installations,
        (
          now,
        ): Effect.Effect<
          readonly [Installation, ReadonlyMap<string, Installation>],
          AgentsUnavailable
        > => {
          const at = now.get(installation);
          if (at?.kind === "closing") return Effect.fail(new AgentsUnavailable({}));
          if (at) return Effect.succeed([at, now]);
          return Effect.gen(function* () {
            const own = yield* Scope.fork(scope);
            const work = yield* FiberSet.make().pipe(Scope.provide(own));
            const opened: Installation = { kind: "open", scope: own, work };
            return [opened, new Map(now).set(installation, opened)] as const;
          });
        },
      );
      const fiber = yield* FiberSet.run(taking.work, work);
      return yield* Fiber.join(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
    });

  const reopenPort = {
    open: Ref.get(openAgents),
    reopenOne: ({ owner, request }: OpenAgent) =>
      admitted(
        owner.installation,
        ask((id) => ({ type: "quark-agent", id, owner, request })),
      ).pipe(
        // The agent process answers a get with the agent's snapshot.
        Effect.map((snapshot) => snapshot as QuarkAgentSnapshot),
      ),
    reopened: (owner: QuarkAgentKey) => replayReports(owner),
    tell: quarkNews.tell,
  } as const;

  const replayReports = (owner: QuarkAgentKey) =>
    Effect.gen(function* () {
      const now = yield* SynchronizedRef.get(phase);
      if (now.kind !== "running") return;
      for (const report of (yield* Ref.get(kept.quarkReports)).values())
        if (sameAgent(report.owner, owner)) yield* now.process.send(report);
    });
  const dropReports = (gone: Parameters<typeof kept.dropQuarkReports>[0]) =>
    Effect.gen(function* () {
      for (const report of yield* kept.dropQuarkReports(gone))
        yield* ports.log(`A finished task's report had no agent left to take it: ${report.id}`);
    });
  /** The running process, if one runs, without starting one. */
  const runningNow = Effect.map(SynchronizedRef.get(phase), (now) =>
    now.kind === "running" ? now.process : undefined,
  );
  // An agent process started later lists the tools as they are then.
  yield* ports.toolsMoved.pipe(
    Stream.runForEach(() =>
      Effect.flatMap(runningNow, (now) => (now ? now.send({ type: "tools-moved" }) : Effect.void)),
    ),
    Effect.forkIn(scope),
  );
  /** Kept before a message goes, so the agent never reads a copy still moving. */
  const commitOf = (sent: readonly Attachment[] | undefined) =>
    sent ? attachments.commit(sent) : Effect.void;

  const quarkAgent = Effect.fn("Agent.quarkAgent")(function* (
    owner: QuarkAgentOwner,
    request: QuarkAgentRequest,
  ) {
    const value = yield* admitted(
      owner.installation,
      Effect.gen(function* () {
        yield* reopenLane.withPermit(Effect.void);
        // Kept before it goes, so the agent never reads a copy still moving.
        if (request.op === "send") yield* commitOf(request.message.attachments);
        return yield* ask((id) => ({ type: "quark-agent", id, owner, request }));
      }),
    );
    // One that settles while its quark stops isn't kept: the stop closes it.
    // Kept as a get: opened again after a crash, it is read whole.
    if (
      (request.op === "get" || request.op === "open") &&
      (yield* SynchronizedRef.get(installations)).get(owner.installation)?.kind !== "closing"
    ) {
      yield* Ref.update(openAgents, (now) =>
        new Map(now).set(ownerName(owner), { owner, request: { ...request, op: "get" } }),
      );
      yield* replayReports(owner);
    }
    if (request.op === "delete") {
      yield* Ref.update(openAgents, (now) => withoutKey(now, ownerName(owner)));
      yield* dropReports((report) => sameAgent(report.owner, owner));
    }
    return value;
  });

  const toConversation = (to: ConversationAddress, item: ConversationItem) => {
    const asked = Effect.gen(function* () {
      // Kept before it goes, so the agent never reads a copy still moving.
      if (item.kind === "window" && item.request.op === "send")
        yield* commitOf(item.request.attachments);
      return yield* ask((id) => ({ type: "conversation", id, to, item }));
    });
    if (to.kind !== "quark") return asked;
    // A quark's agents being opened again after their process ended take it once open.
    const reopened = Effect.andThen(reopenLane.withPermit(Effect.void), asked);
    // A subagent wait only reads, and answers as its quark's agents close:
    // it isn't the installation's work, which a close waits for.
    if (item.kind === "subagent" && item.call.tool === "wait") return reopened;
    return admitted(to.installation, reopened);
  };

  /** Set once Matter's quit has begun, before any quark stops. */
  const quits = yield* Ref.make<false | "quit" | "update">(false);
  const closeQuarkAgents = Effect.fn("Agent.closeQuarkAgents")(function* (
    installation: string,
    reason?: AgentsReleaseReason,
  ) {
    const closing = yield* SynchronizedRef.modify(installations, (now) => {
      const at = now.get(installation);
      if (!at) return [undefined, now] as const;
      return [at, new Map(now).set(installation, { ...at, kind: "closing" as const })] as const;
    });
    // Its process keeps no forks once it stops; the next one says so again.
    yield* Ref.update(
      openAgents,
      (now) => new Map([...now].filter(([, open]) => open.owner.installation !== installation)),
    );
    yield* Effect.gen(function* () {
      // A reopen's opens count among these, so none lands after the close.
      if (closing) yield* FiberSet.awaitEmpty(closing.work);
      const now = yield* runningNow;
      const quitKind = yield* Ref.get(quits);
      const closeInfo: {
        cutOff?: CutOffKind;
        stopReason?: "quit" | "update" | "restart" | "crash";
      } =
        quitKind === "update"
          ? { cutOff: "clean", stopReason: "update" }
          : quitKind === "quit"
            ? { cutOff: "clean", stopReason: "quit" }
            : reason?.kind === "crash"
              ? { cutOff: "crash", stopReason: "crash" }
              : reason?.kind === "stopped" &&
                  (reason.follows === "again" || reason.follows === "quarks")
                ? { cutOff: "clean", stopReason: "restart" }
                : {};
      if (now && (yield* now.connected))
        yield* now
          .ask((id) => ({
            type: "quark-agents-close",
            id,
            installation,
            ...closeInfo,
          }))
          .pipe(
            Effect.catch((error) =>
              ports.log(`A quark's agents didn't close: ${problemOf(error).message}`),
            ),
          );
      // An agent process that ended may be ending its programs too: its quark
      // has stopped once none of them, whoever is ending it, can still write.
      yield* owned.endOwnedBy(installation);
    }).pipe(
      // Its agents are closed either way: nothing of theirs waits for the person.
      Effect.ensuring(
        Effect.gen(function* () {
          yield* kept.forgetQuark(installation);
          yield* SynchronizedRef.update(installations, (now) => withoutKey(now, installation));
          if (closing) yield* Scope.close(closing.scope, Exit.void);
        }),
      ),
    );
  });

  const service = Agent.of({
    view: kept.view,
    events,
    waiting: kept.waiting,
    activity: kept.activity,
    matterNews,
    ownNews,
    helperAccessChanged,
    quarkNews,
    limited,
    linkedNews,
    // The agent process's answer, read as what its request is answered with.
    linked: <R extends LinkedRequest>(request: R) =>
      ask((id) => ({ type: "linked", id, request })).pipe(
        Effect.flatMap((reply) =>
          Schema.decodeUnknownEffect(LINKED_REPLIES[request.kind])(reply).pipe(Effect.orDie),
        ),
        Effect.tap((reply) =>
          request.kind === "apply" || request.kind === "close-device"
            ? Effect.flatMap(kept.forgetHelpers(reply as readonly HelperConversation[]), (moved) =>
                moved ? helperAccessChanged.tell(undefined) : Effect.void,
              )
            : Effect.void,
        ),
      ),
    describes,
    computerAsks,
    copyAsks,
    helpersElsewhere,
    computerHelpers: (computer, act) =>
      Effect.map(
        ask((id) => ({ type: "computer-helpers", id, computer, act })),
        (open) => (typeof open === "number" ? open : 0),
      ),
    accessOf: kept.accessOf,
    modeOf: kept.modeOf,
    helperAccessOf: kept.helperAccessOf,
    request: (request) =>
      Effect.gen(function* () {
        const started = yield* running;
        if (!(yield* started.connected)) return yield* new AgentNotRunning({});
        // Answered once done, so the window can say how it went.
        const done = isAnswered(request)
          ? yield* started.ask((id) => ({ ...request, id }))
          : yield* Effect.as(started.send(request), undefined);
        if (request.type !== "choose") return { ok: true } as const;
        const picked = PICK_OUTCOMES.find((outcome) => outcome === done);
        return picked ? ({ ok: true, picked } as const) : ({ ok: true } as const);
      }).pipe(
        Effect.catch((error) =>
          // Matter's own failures are coded in the person's words; the rest is why it isn't running.
          error instanceof AgentNotStarted || !isCodedFailure(error)
            ? Effect.as(
                ports.log(
                  `A request didn't reach the agent: ${problemOf(error instanceof AgentNotStarted ? error.cause : error).message}`,
                ),
                { ok: false, problem: NOT_RUNNING } as const,
              )
            : Effect.succeed({ ok: false, problem: problemOf(error) } as const),
        ),
      ),
    readConversation: ((conversation: ConversationTarget, read: ConversationReadAsk) => {
      const asked = ask((id) => ({ type: "conversation-read", id, conversation, read }));
      if (conversation.kind !== "quark") return asked;
      return admitted(
        conversation.installation,
        Effect.andThen(reopenLane.withPermit(Effect.void), asked),
      );
    }) as Agent["Service"]["readConversation"],
    fork: (from, turn, summary, into) =>
      ask((id) => ({ type: "fork", id, from, turn, summary, into })) as Effect.Effect<
        QuarkConversation,
        AskFailure
      >,
    openSide: (from) =>
      Effect.gen(function* () {
        const opened = (yield* ask((id) => ({ type: "side-open", id, from }))) as {
          side: SideConversation;
          folder: string;
        };
        yield* kept.sideOpened(opened.side.side, opened.folder);
        return opened.side;
      }),
    closeSide: (side) =>
      Effect.gen(function* () {
        yield* ask((id) => ({ type: "side-close", id, side }));
        yield* kept.sideClosed(side.side);
        yield* kept.forgetOwn(side);
      }),
    sideFolder: kept.sideFolder,
    quarkAgent,
    generate: (installation, title, request) =>
      admitted(
        installation,
        ask((id) => ({ type: "generate", id, installation, title, request })),
      ),
    integrations: (request) => ask((id) => ({ type: "integrations", id, request })),
    engineOptions: (engine, held, chosen) =>
      ask((id) => ({
        type: "engine-options",
        id,
        engine,
        ...(held ? { held } : {}),
        ...(chosen ? { chosen: true as const } : {}),
      })),
    quarkAgentsList: (installation) =>
      admitted(
        installation,
        ask((id) => ({ type: "quark-agents-list", id, installation })),
      ),
    tellQuarkAgent: (owner, report) =>
      Effect.gen(function* () {
        const message = { type: "quark-agent-report" as const, owner, ...report };
        yield* Ref.update(kept.quarkReports, (now) =>
          new Map(now).set(`${ownerName(owner)}/${report.id}`, message),
        );
        yield* (yield* running).send(message);
      }),
    tell: (report) =>
      Effect.gen(function* () {
        const message = { type: "matter" as const, ...report };
        yield* Ref.update(kept.reports, (now) => new Map(now).set(report.id, message));
        yield* (yield* running).send(message);
      }),
    toConversation,
    closeQuarkAgents,
    cutOffQuarkAgents: (installation) =>
      Effect.gen(function* () {
        const hasRecorded = (yield* recordedInstallations(config.home)).includes(installation);
        if (!hasRecorded) return [] as readonly string[];
        const value = yield* ask((id) => ({ type: "quark-agents-cut-off", id, installation }));
        return Array.isArray(value) ? (value as readonly string[]) : [];
      }),
    quitting: Ref.update(quits, (now) => (now === "update" ? now : "quit")),
    updating: Ref.set(quits, "update"),
    clearUpdating: Ref.update(quits, (now) => (now === "update" ? false : now)),
    quarksInstalled: (installations) =>
      Effect.gen(function* () {
        const kept_ = new Set(installations);
        yield* dropReports((report) => !kept_.has(report.owner.installation));
        yield* Ref.update(
          openAgents,
          (now) => new Map([...now].filter(([, open]) => kept_.has(open.owner.installation))),
        );
        const now = yield* runningNow;
        if (now && (yield* now.connected)) {
          yield* now.ask((id) => ({
            type: "quarks-installed",
            id,
            installations: [...installations],
          }));
          return;
        }
        // No agent process writes their files now: they go directly.
        for (const installation of yield* recordedInstallations(config.home))
          if (!kept_.has(installation)) yield* deleteInstallation(config.home, installation);
      }),
    showUnderCall: (to, shown) =>
      Effect.gen(function* () {
        // Only an agent open now made a call: what shows for a process not
        // running has none to go to, and for a conversation gone, nowhere.
        const now = yield* runningNow;
        if (!now || !(yield* now.connected)) return;
        yield* Effect.forkIn(
          Effect.ignore(toConversation(to, { kind: "under-call", shown })),
          scope,
        );
      }),
    personChanged: (person) =>
      Effect.flatMap(runningNow, (now) =>
        now ? now.send({ type: "person", person }) : Effect.void,
      ),
    preferencesChanged: (preferences) =>
      Effect.flatMap(runningNow, (now) =>
        now ? now.send({ type: "agent-preferences", preferences }) : Effect.void,
      ),
    tasksWorking: (conversations) =>
      Effect.gen(function* () {
        const next = [...conversations];
        yield* Ref.set(liveTaskOwners, next);
        const now = yield* runningNow;
        if (now) yield* now.send({ type: "tasks-working", conversations: next });
      }),
    restart: Effect.gen(function* () {
      const was = yield* quit;
      yield* SynchronizedRef.set(phase, { kind: "none" });
      if (was) yield* service.request({ type: "open" });
      // The person restarted it: the opens go again at once, counted afresh.
      yield* FiberHandle.run(
        reopener,
        reopening(reopenPort, deaths, reopenLane.withPermit, 1, true),
      );
    }),
  });

  /** Ends the agent and its engines: asked first, then ended with its group,
   * and what it left running after it. Whether one was running. */
  const quit = Effect.gen(function* () {
    yield* FiberHandle.clear(reopener);
    const was = yield* SynchronizedRef.getAndSet(phase, { kind: "quit" });
    if (was.kind === "running") {
      const quitKind = yield* Ref.get(quits);
      yield* was.process.quit(quitKind === "update" ? "update" : "quit");
      yield* Fiber.await(was.ended);
    }
    yield* owned.settled;
    return was.kind === "running";
  });
  yield* Effect.addFinalizer(() => Effect.asVoid(quit));
  return service;
});

const withoutKey = <V>(map: ReadonlyMap<string, V>, key: string) =>
  new Map([...map].filter(([each]) => each !== key));
