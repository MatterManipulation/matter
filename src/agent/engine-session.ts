import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { SessionFile } from "../home/agent-sessions.ts";
import type { ConversationFiles } from "../home/conversation-files.ts";
import type { AdvertisedOptions } from "../home/engine-options.ts";
import type { StoredFailure } from "../home/file.ts";
import type { Entry, Transcript } from "../home/transcript.ts";
import type { HelperElsewhere } from "../sdk/agent-entries.ts";
import type { Attachment } from "../sdk/attachments.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { CutOffKind } from "../sdk/cut-off.ts";
import { failureAccount, type Problem } from "../sdk/errors.ts";
import type { ToolImage } from "../sdk/images.ts";
import { MATTER_SERVER, MATTER_TOOLS } from "../sdk/matter-names.ts";
import type { ResumeMode } from "../sdk/preferences.ts";
import { catchUp } from "./catch-up.ts";
import { boundCommands } from "./commands.ts";
import type { EngineDriver, EngineEvent, InputPart, ReportedImage, Use } from "./drivers/engine.ts";
import type { OptionsReadFailure } from "./engine-options.ts";
import { makeSessionApps } from "./engine-session/apps.ts";
import { makeSessionAsks } from "./engine-session/asks.ts";
import {
  type CompactionPrefs,
  DEFAULT_COMPACTION_PREFS,
  makeSessionCompaction,
} from "./engine-session/compaction.ts";
import { type Ending, type Live, makeSessionConnection } from "./engine-session/connection.ts";
import { failure, type SessionError } from "./engine-session/failures.ts";
import { makeMatterTools } from "./engine-session/matter-tools.ts";
import { makeSessionMessages } from "./engine-session/messages.ts";
import { makeSessionOptions } from "./engine-session/options.ts";
import { makeSessionRecords } from "./engine-session/records.ts";
import { makeSessionState } from "./engine-session/state.ts";
import { makeSessionSubagents } from "./engine-session/subagents.ts";
import { turnPort } from "./engine-session/turn-port.ts";
import { type EngineId, engineSpec } from "./engines.ts";
import type { LimitedTurn } from "./limits.ts";
import type { QuarkAgentKey, SubagentCall } from "./protocol.ts";
import type { SessionHooks } from "./quark-sessions.ts";
import { SubagentNoConversation } from "./subagent-failures.ts";
import { failedWith, type SubagentResult } from "./subagents.ts";
import { toolEntryId } from "./tool-calls.ts";
import { type HelperRow, makeTurns, type Turns } from "./turns.ts";
import type { HelperAsksView, SessionView } from "./view.ts";

class ObserverQueueFull extends matterFailure<ObserverQueueFull>()("TRANSCRIPT_WRITE_FAILED", {
  message: "Matter couldn't keep up with the conversation.",
  guidance: "Choose Try again.",
}) {}

type Messages = Effect.Success<ReturnType<typeof makeSessionMessages>>;
type Options = Effect.Success<ReturnType<typeof makeSessionOptions>>;
type Connection = Effect.Success<ReturnType<typeof makeSessionConnection>>;
type Background = Effect.Success<ReturnType<typeof makeSessionSubagents>>;
type Apps = Effect.Success<ReturnType<typeof makeSessionApps>>;
type Asks = Effect.Success<ReturnType<typeof makeSessionAsks>>;
/** What the session's parts call on those built after them: the one knot in
 * their direction. A message opens the connection (`open`), and an open
 * connection starts what waits (`drain`); a turn's end, which records write,
 * answers what it asked as cancelled (`cancelAsks`); a message taken for a
 * turn applies the person's pending choices first (`applyPending`), which
 * answer through the connection (`answered`); a card's option that chooses
 * a mode the conversation offers chooses it as the person's (`chooseOffered`);
 * a turn restarts its engine
 * (`restart`) and saves its session to resume (`resumable`). */
type Above = Pick<Messages, "drain" | "fromMatter" | "discardExpired" | "letGo"> &
  Pick<Asks, "cancelAsks"> &
  Pick<Options, "applyPending" | "chooseOffered"> &
  Pick<
    Connection,
    "open" | "openSilent" | "use" | "restart" | "resumable" | "answered" | "end" | "goOn"
  >;

/** The tools of Matter's endpoint the mode asks nothing of: those that only
 * read, in every mode, and those that ask the person themselves, on Matter's
 * own card on every call that acts (`MatterTool.asksThePerson`), outside the
 * read-only mode, where nothing changes. */
export interface UnaskedTools {
  readonly read: ReadonlySet<string>;
  readonly asking: ReadonlySet<string>;
}

/** How long an engine has to start its session: resume or new, its mode,
 * the saved choices. */
export const SETUP_MS = 60_000;
/** How long an engine has to answer a choice, a mode or an option: one it
 * never answers would hold the choice, and its quark's stop, for good. */
export const CHOICE_MS = 60_000;
/** Streaming text is written at least this often while it grows. */
export const CHECKPOINT_MS = 2_000;

export type { SessionFile };
/** Everything an engine session reaches outside itself, so tests can give fakes. */
export interface SessionDeps {
  engine: EngineId;
  transcript: Transcript;
  /** The session file as `change` makes it, read and written in one turn of
   * the file's lane, and answered (`changeSession`): a change that answers
   * the file it was given writes nothing. */
  changeSession(
    change: (now: SessionFile) => SessionFile,
  ): Effect.Effect<SessionFile, StoredFailure>;
  /** Whether the engine is installed: the session connects only once it is. */
  installed(): boolean;
  /** The mode a session with none saved starts in at each connect, read
   * then: the one for how the person chose agents work, or none before they
   * choose, when such a session waits (`needsAccess`). */
  startMode(): string | undefined;
  /** The engine's driver, which starts and resumes its sessions. */
  driver: EngineDriver;
  /** What the conversation says of the program its driver runs, once, as it
   * first starts it: the person's own is older than this Matter was tried with. */
  notice?: string;
  /** Matter's MCP endpoint, with every quark's tools and Matter's own;
   * none for a side question. */
  endpoint?: { url: string; token: string };
  /** How many times the endpoint's quark tools have moved: a session notes
   * it as its engine opens, and before a prompt once it has moved, a driver
   * that keeps its tools lists them again (`DriverSession.relist`). */
  toolsMoved?: Effect.Effect<number>;
  /** A message's attachments as input, images and text files inline only for an engine that takes them. */
  attach(
    attachments: readonly Attachment[],
    images: boolean,
    files: boolean,
  ): Effect.Effect<InputPart[], StoredFailure>;
  /** Keeps copies of the pictures a call reported with the conversation
   * (`tool-images.ts`): the records of those it kept. */
  keepImages(images: readonly ReportedImage[]): Effect.Effect<ToolImage[]>;
  cwd: string;
  /** The view changed. */
  changed(): void;
  /** These entries are new or changed. */
  entries(entries: Entry[]): void;
  log(text: string): void;
  /** Matter's message `id` is written in the conversation: main can let it go. */
  reported(id: string): void;
  /** The person's message `id` is written in the conversation, so the window
   * can let it go; or, with why, it never will be, and the window keeps it. */
  kept(id: string, problem?: Problem): void;
  /** The engine's identity stays with it after this conversation leaves. */
  identified(identity: Effect.Success<EngineDriver["identity"]>): Effect.Effect<void>;
  /** Its plan's usage limit ended turn `turn`: its owner goes on with the
   * person's fallback, or has Matter continue it at the reset. */
  limited?(limit: LimitedTurn): Effect.Effect<void>;
  /** Who it is and where it works, for an agent a quark set up: told before
   * its next prompt whenever they differ from what the session was last told. */
  instructions?: () => string | undefined;
  /** What the engine hears from Matter's endpoint as it connects: a new
   * session has heard it, and one taken up again, which may have heard
   * another, is told it with the instructions when they differ from what it
   * was last told. */
  announced?: string;
  /** A quark made it read-only: its plan's Implement asks the person first. */
  readOnly?: boolean;
  /** How the names of its own quark's tools start, for a quark's read-only agent. */
  ownTools?: string;
  /** Its engine starts without its folder's setup (`SessionStart.untrustedFolder`). */
  untrustedFolder?: true;
  /** A side question's or a helper's: a plan it proposes is declined with
   * these words (`SessionStart.declinePlans`). */
  declinePlans?: string;
  /** Matter may move its conversation to another engine between turns. */
  beforeTurn?(): Effect.Effect<boolean, SessionError>;
  /** How a turn cut off by Matter or its quark carries on (Settings → Providers),
   * read when the conversation first opens; none for a conversation that never does. */
  continues?(): Effect.Effect<ResumeMode, SessionError>;
  /** Waits for running helpers of this conversation to resume on open and
   * returns the names of those that are resuming, so the parent's carry-on
   * note tells it not to duplicate their work. */
  resumingHelpers?(): Effect.Effect<readonly string[]>;
  /** Resumes any held cut-off helpers of this conversation when the person
   * clicks Continue on the parent, returning their names. */
  continueHelpers?(): Effect.Effect<readonly string[]>;
  /** Its agent's helpers, each a conversation of its own (`Helpers`): none for a side
   * question, which reaches no tools of Matter's. */
  helpers?: SessionHelpers;
  /** A helper's own: the most its engine may run in, its parent's mode
   * carried there, read where its parent stands now (`Helpers.bound`). Its
   * asks are judged by it at once, and a prompt never goes past it. */
  bound?(): Effect.Effect<string>;
  /** A helper's that works in a copy: makes it ready, asked before each of its
   * messages, and answers what it is told of it. One that fails refuses the message. */
  copy?: Effect.Effect<string, CodedFailure>;
  /** The quarks' skills for a session about to start, its own or a
   * subagent's (`SessionStart.skills`), as main chooses them then: a side
   * question gets none. One that can't be given fails the start. */
  skills(): Effect.Effect<readonly string[], SessionError>;
  /** The tools of Matter's endpoint the mode asks nothing of, as main lists
   * them: each that only reads (`readOnlyHint`, a quark's `read: true`), and
   * each that asks the person itself (`asksThePerson`). None for a side
   * question, which reaches none of Matter's tools. */
  reads?(): Effect.Effect<UnaskedTools>;
  /** A quark tool's line for a call of Matter's endpoint, as main answers
   * it (`describeCall`), which an approval of the call shows once it comes.
   * None for a side question, as `reads`. */
  describe?(tool: string, input: string | undefined): Effect.Effect<string | undefined>;
  advertised?(options: AdvertisedOptions): Effect.Effect<void, SessionError>;
  /** The engine's catalogue as Matter last read it, which a session never
   * connected offers while it rests; none where nothing reads it. */
  catalogue?(): Effect.Effect<AdvertisedOptions, OptionsReadFailure | CodedFailure>;
  /** Whether Matter runs a task this conversation's agent started: stays true
   * while any such task runs or waits, across turns and connections, and clears
   * once none does. None for sessions that cannot call Matter's tools. */
  tasksWorking?: {
    readonly current: Effect.Effect<boolean>;
    readonly changes: Stream.Stream<boolean>;
  };
  /** Live compaction preferences for this engine (`idleCompaction` + per-engine
   * `autoCompactTarget`); defaults to `{ idle: "auto", target: undefined }`. */
  compactionPrefs?: {
    readonly current: Effect.Effect<CompactionPrefs>;
    readonly changes: Stream.Stream<CompactionPrefs>;
  };
  /** Whether background idle compaction may run on this conversation (false
   * for ephemeral/side questions and helper subagents). */
  allowIdleCompaction?: boolean;
}

/** What a conversation's agent reaches of its helpers, on any engine,
 * through Matter's subagent tools and the rows they draw. */
export interface SessionHelpers {
  /** A call of the start tool, whose row is the record `record` finds,
   * asked once the start is admitted. */
  /** `helper`: the ID it starts under, given by another computer that started
   * it (`LinkedTrees`); else one is made. */
  start(request: {
    input: unknown;
    record: Effect.Effect<string>;
    helper?: string;
    /** The other computer its `on` named. */
    on?: { readonly id: string; readonly name: string; readonly device: string };
  }): Effect.Effect<SubagentResult>;
  /** A call of the tool that sends one a message. */
  send(input: unknown): Effect.Effect<SubagentResult>;
  /** A call of the tool that stops one. */
  stop(input: unknown): Effect.Effect<SubagentResult>;
  /** A call of the tool that reads one. */
  read(input: unknown): Effect.Effect<SubagentResult>;
  /** A call of the tool that answers one's question. */
  answer(input: unknown): Effect.Effect<SubagentResult>;
  /** A call of the tool that waits for them. */
  wait(input: unknown): Effect.Effect<SubagentResult>;
  /** The engine has a message of the person's for the turn that runs: its
   * waits are answered, so its agent reads it next. */
  personWrote(): Effect.Effect<void>;
  /** Its mode, or one it waits to take, changed: its helpers' modes follow
   * at once (`Helpers.narrow`), forked, so nothing here waits on them. */
  boundMoved(): Effect.Effect<void>;
  /** The person's × on the row of the helper `helper`. */
  stopRow(helper: string | HelperElsewhere, record: string): Effect.Effect<void, SessionError>;
  /** What its helpers ask the person now: a session just made (a switch of
   * engine) shows them from its start. */
  shown(): readonly HelperAsksView[];
}

/**
 * The conversation, on the engine chosen: its connection, and the one turn
 * executor that owns its turns. It is the only thing that starts, reattaches
 * or ends the engine's connection. Choosing another engine closes it for good.
 *
 * A start readies what its engine needs before its first use (Claude's SDK,
 * downloaded) only for work that carries the person's use: their message
 * waiting, which holds the use its Send made in memory beside it, or the
 * request the start is for (`use`, a Reconnect); a readying that fails spends
 * the uses of what waits, an interrupted or signed-out one leaves them as they
 * were, and a start for work carrying none connects only if it is here.
 */
export interface EngineSession
  extends Pick<
      Messages,
      | "send"
      | "fromMatter"
      | "carried"
      | "uncarried"
      | "firstWords"
      | "continueCutOff"
      | "continueTurn"
      | "scheduled"
      | "limitOf"
      | "release"
      | "letGo"
      | "stop"
      | "sendNow"
      | "takeBack"
      | "copyBack"
      | "rest"
      | "signedIn"
      | "page"
    >,
    Pick<Options, "setMode" | "plan" | "followAccess" | "setOption" | "implement">,
    Pick<Apps, "underCall" | "appDocument" | "appCall" | "appClosed">,
    Pick<Asks, "answer" | "reply" | "answerQuestion">,
    Pick<Background, "stopSubagent" | "stopCommand" | "helperBound">,
    Pick<Turns, "lastIs"> {
  readonly view: Effect.Effect<SessionView>;
  /** The turn running now, by Matter's ID for it; `null` between turns. */
  turnNow(): Effect.Effect<string | null>;
  /** The whole conversation, as written. */
  transcript(): Effect.Effect<Entry[]>;
  load(): Effect.Effect<void, SessionError>;
  open(): Effect.Effect<void, SessionError>;
  /** Connects for the request that is the person's use of its engine now
   * (`Use`), which this start carries: a choice of it, a helper's work. */
  use(use: Use): Effect.Effect<void, SessionError>;
  reconnect(): Effect.Effect<void, SessionError>;
  close(reason: string, cutOff?: CutOffKind): Effect.Effect<void, SessionError>;
  leave(): Effect.Effect<void, SessionError>;
  retryWrites(): Effect.Effect<void, SessionError>;
  compact(): Effect.Effect<void, SessionError>;
  note(tone: "info" | "problem", text: string): Effect.Effect<void, SessionError>;
  /** A helper's row, written by its one writer (`Helpers`): false when this
   * conversation holds no such record. */
  helperRow(record: string, row: HelperRow): Effect.Effect<boolean>;
  /** What the helper `helper` asks the person now, shown over this
   * conversation's box too; none once nothing waits. */
  helperAsks(helper: string, asks: HelperAsksView | undefined): Effect.Effect<void>;
  /** This turn is in Matter's wait for its helpers, or no longer. */
  helperWait(turn: string | null, waits: boolean): Effect.Effect<void>;
  /** A call of Matter's subagent tools by its agent, which its helpers
   * answer: none for a conversation that starts none. */
  subagent(call: SubagentCall): Effect.Effect<SubagentResult>;
}

export const makeEngineSession = Effect.fn("EngineSession.make")(function* (
  deps: SessionDeps,
): Effect.fn.Return<EngineSession, never, Scope.Scope> {
  const shared = yield* makeSessionState(deps);
  const {
    scope,
    live,
    closed,
    view,
    set,
    lane,
    spawn,
    unread,
    told,
    heardAnnounced,
    heardTools,
    toolsLost,
    title,
    updateSession,
    chosenMode,
    personsMode,
  } = shared;
  // The parts are built in one direction, each from those before it: state,
  // records (with the queue), turns, asks, messages, subagents, options,
  // compaction, connection, apps. What a part calls on one built after it
  // comes through `above`, filled once as the last of those is built.
  const above = yield* Deferred.make<Above>();
  const up = <A, E>(use: (parts: Above) => Effect.Effect<A, E>) =>
    Deferred.await(above).pipe(Effect.flatMap(use));
  const drain = () => up((parts) => parts.drain());
  /** What a usage limit holds goes once its continuation can no longer go
   * (`heldUntil`), as nothing else may wake the session then: one the person
   * cancelled, or whose run was missed. One sleep in the session's scope,
   * which its close ends; the hold reads the clock too (`limitHolding`), so a
   * drain after then goes however late this wakes. */
  const letGoAtReset = (turn: string) =>
    Effect.gen(function* () {
      const at = yield* shared.heldUntil(turn);
      if (at === undefined) return;
      yield* Effect.sleep(Math.max(0, at - (yield* Clock.currentTimeMillis)));
      yield* up((parts) => parts.letGo(turn));
    });
  const cancelAsks = (all = true) =>
    up((parts) => parts.cancelAsks(all).pipe(Effect.andThen(parts.discardExpired())));
  const open = () => up((parts) => parts.open);
  const openSilent = () => up((parts) => parts.openSilent);
  const restart = (reason: string, fresh?: boolean) => up((parts) => parts.restart(reason, fresh));
  const end = (live: Live, ending: Ending) => up((parts) => parts.end(live, ending));
  const records = yield* makeSessionRecords({
    deps,
    scope,
    unread,
    lane,
    spawn,
    set,
    updateSession,
    live,
    view,
    title,
    cancelAsks,
    drain,
    open,
  });
  const { journal, latest, record, note, hold } = records;
  /** The engine didn't start, as the person reads it: what it said is the
   * report, for agents. */
  const didntStart = (error: unknown) =>
    failure("ENGINE_START_FAILED", `${title} didn't start`, {
      detail: { report: failureAccount(error) },
    });
  /** A change the engine took that couldn't be saved: the next connect
   * applies what was saved before, so the conversation says so, and the log
   * why. */
  const unsaved = Effect.fn("EngineSession.unsaved")(function* (what: string, error: unknown) {
    deps.log(`${what} wasn't saved: ${failureAccount(error)}`);
    yield* note(
      "problem",
      `Matter couldn't save ${title}'s ${what}, so the next connect goes back to what was saved before`,
    );
  });
  const port = (live: Live) =>
    turnPort(
      {
        deps,
        scope,
        view,
        unread,
        told,
        heardAnnounced,
        heardTools,
        toolsLost,
        cutOffNote: shared.cutOffNote,
        lane,
        set,
        updateSession,
        resumable: (live) => up((parts) => parts.resumable(live)),
        restart,
      },
      live,
    );
  const turns = makeTurns(
    {
      record: (entry, durable) => record(withEngine(entry, deps.engine), durable),
      // The latest record: one that waits to be written is newer than the file's.
      recorded: latest,
      openPlans: () =>
        Effect.gen(function* () {
          const pending = yield* journal.pending;
          return deps.transcript.list().flatMap((entry) => {
            const latest = pending.get(entry.id) ?? deps.transcript.get(entry.id);
            return latest?.kind === "proposal" && latest.state === "open" ? [latest] : [];
          });
        }),
      place: records.place,
      moved: shared.turned,
      // It leaves out what it can't keep, saying so in the log: it never fails.
      keepImages: deps.keepImages,
      log: deps.log,
      // Its recovery holds what waits until it decides, in this lane task,
      // before any drain can take it; with no recovery, nothing is held.
      limited: (turn) => {
        const recover = deps.limited;
        return recover
          ? shared
              .holdForLimit(turn)
              .pipe(
                Effect.andThen(spawn(recover({ turn, engine: deps.engine }))),
                Effect.andThen(spawn(letGoAtReset(turn))),
              )
          : Effect.void;
      },
      front: records.front,
      settled: () => spawn(drain()),
      personSteered: () => deps.helpers?.personWrote() ?? Effect.void,
      lastEnded: () =>
        Effect.sync(() => {
          const ended = deps.transcript.list().findLast((entry) => entry.kind === "turn");
          return ended?.kind === "turn" ? ended : undefined;
        }),
      checkpoint: (at) =>
        Effect.gen(function* () {
          // The engine's session now, which /clear may have changed.
          const session = (yield* live)?.id;
          const used = (yield* view).usage?.used;
          return session
            ? { engine: deps.engine, session, at, ...(used === undefined ? {} : { context: used }) }
            : undefined;
        }),
    },
    shared.standing,
    live.pipe(Effect.map((live) => live?.session.id ?? "none")),
    deps.engine,
    scope,
    lane,
  );
  /** What Matter answers for the person from the session's mode alone, or
   * nothing when it is theirs to decide. Full access allows once, never
   * "always", which would write rules into the person's own setup, the
   * engine's own safety checks (`defaultToNo`) included, and
   * only while it is both the mode the session is in and the person's latest
   * choice, so a stricter one waiting for the turn's end holds already. A
   * read-only agent's plan, while it is in it or it is the person's latest
   * choice, runs Matter's own tools, whatever there acts as the person gated
   * by its allowed actions, and refuses everything else (`server`: the MCP
   * server asking, when one does). The mode it is in is Matter's: an engine
   * moving itself past the person's stops (`SessionOptions.reported`). */
  /** Whether the conversation says the person's permissions couldn't be
   * read, since they last could be: said once each time. */
  const unreadSaid = yield* Ref.make(false);
  /** The person's mode (`personsMode`); none while their session file can't
   * be read, which the conversation says once, until it can be again. */
  const personsModeSaid = Effect.gen(function* () {
    const now = yield* personsMode;
    if (now !== "unread") {
      yield* Ref.set(unreadSaid, false);
      return now.mode;
    }
    if (!(yield* Ref.getAndSet(unreadSaid, true)))
      yield* spawn(
        note(
          "problem",
          `Matter couldn't read the permissions you chose for this conversation, so ${title} asks you before each change until it can.`,
        ),
      );
    return undefined;
  });
  const policy = Effect.fn("EngineSession.policy")(function* (
    server: string | undefined,
    named?: string,
    there = false,
  ) {
    const current = yield* live;
    if (!current) return undefined;
    const { modes, readOnlyMode } = engineSpec(deps.engine);
    // A helper's ask holds to the narrower of its own mode and its bound
    // now, its parent's mode carried to its engine.
    const bound = deps.bound ? yield* deps.bound() : undefined;
    const its = bound === undefined ? undefined : { ...engineSpec(deps.engine), mode: bound };
    const mode = yield* Ref.get(current.mode);
    // The person's latest choice, else their mode, never the engine's own:
    // one that landed wider is answered by the person's. None that can be
    // read allows nothing for them.
    const chosen = (yield* view).mode?.choice?.value ?? (yield* personsModeSaid);
    // Matter's own server is Matter's only through its endpoint: a side
    // question has none, and a server of the person's under that name is refused.
    if (server === MATTER_SERVER && !deps.endpoint) return "deny" as const;
    const planning =
      mode === readOnlyMode ||
      chosen === readOnlyMode ||
      (its !== undefined && its.mode === its.readOnlyMode);
    // A helper's or a quark's agent's, never the person's own Plan mode.
    const held = planning && (deps.bound !== undefined || deps.readOnly === true);
    // Read-only, a call on another computer is no tool of this one's.
    const tool = held && there ? MATTER_TOOLS.quarkCall : named;
    // A page it shows stands in its own reply, and changes nothing else.
    if (held && server === MATTER_SERVER && tool === MATTER_TOOLS.htmlRender)
      return "allow" as const;
    if (server === MATTER_SERVER && tool !== undefined && deps.reads) {
      const unasked = yield* deps.reads();
      // A tool of Matter's that only reads, as its quark declares it: every
      // mode reads on its own, so none asks for it.
      if (unasked.read.has(tool)) return "allow" as const;
      // One that asks the person itself, on Matter's own card with the exact
      // content: the mode asks nothing more, but in the read-only mode,
      // which changes nothing whoever would confirm.
      if (unasked.asking.has(tool) && !planning) return "allow" as const;
    }
    if (mode === modes.own && chosen === modes.own && (!its || its.mode === its.modes.own))
      return "allow" as const;
    // For a read-only helper, a server's tool that changes something is
    // refused, never put to the person. What its engine asks itself is theirs:
    // it may only read, as `git diff` on OpenCode, or a page on Claude where
    // its auto mode is off.
    if (planning && deps.bound && server !== undefined) return "deny" as const;
    // Read only where Matter holds it: the session's, or a helper's on an
    // engine whose read-only mode is Matter's (Pi).
    const heldByMatter =
      deps.readOnly ||
      engineSpec(deps.engine).readOnlyBy === "matter" ||
      its?.readOnlyBy === "matter";
    // Of Matter's tools that change something, a quark's read-only agent runs
    // its own quark's alone: it answers its quark through them.
    if (planning && heldByMatter)
      return server === MATTER_SERVER && (!deps.ownTools || tool?.startsWith(deps.ownTools))
        ? ("allow" as const)
        : ("deny" as const);
    return undefined;
  });
  const asks = yield* makeSessionAsks({
    live,
    spawn,
    turns,
    deps,
    policy,
    chooseMode: (mode) => up((parts) => parts.chooseOffered(mode)),
    latest,
    goneAhead: records.goneAhead,
    openSteps: (turn, parent) =>
      Effect.gen(function* () {
        const pending = yield* journal.pending;
        const ids = new Set([
          ...deps.transcript.list().map((entry) => entry.id),
          ...pending.keys(),
        ]);
        return new Set(
          [...ids].filter((id) => {
            const entry = pending.get(id) ?? deps.transcript.get(id);
            return (
              entry?.kind === "tool" &&
              entry.turn === turn &&
              entry.parent === parent &&
              (entry.status === "pending" || entry.status === "in_progress")
            );
          }),
        );
      }),
    record,
    hold: (draft) => lane(hold(draft)),
    tell: (draft) => up((parts) => parts.fromMatter(draft)),
    drain,
    set,
  });
  const messages = yield* makeSessionMessages({
    deps,
    view,
    live,
    ready: shared.ready,
    closed,
    title,
    journal,
    turns,
    lane,
    spawn,
    set,
    latest,
    record,
    open,
    restart,
    end,
    applyPending: (live) => up((parts) => parts.applyPending(live)),
    port,
    cancelAsks,
    waiting: records.waiting,
    showQueue: records.showQueue,
    hold,
    limitHolding: shared.limitHolding,
    letGoLimit: shared.letGoLimit,
    cutOffHolding: shared.cutOffHolding,
    holdForCutOff: shared.holdForCutOff,
    letGoCutOff: shared.letGoCutOff,
    cutOffNote: shared.cutOffNote,
  });
  /** The skills each start is given: none for a side question, which
   * reaches no tools of Matter's that they use. */
  const skills = deps.endpoint ? deps.skills() : Effect.succeed([]);
  const background = yield* makeSessionSubagents({
    deps,
    live,
    view,
    set,
    lane,
    spawn,
    turns,
    journal,
    latest,
    record,
    place: records.place,
    fromMatter: messages.fromMatter,
    personsMode: personsModeSaid,
  });
  const options = yield* makeSessionOptions({
    deps,
    live,
    gate: shared.gate,
    closed,
    title,
    view,
    turns,
    lane,
    spawn,
    answered: (live, effect) => up((parts) => parts.answered(live, effect)),
    set,
    updateSession,
    chosenMode,
    note,
    open,
    drain,
    goOn: () => up((parts) => parts.goOn),
    didntStart,
    end,
    unsaved,
    latest,
    hold,
    record,
  });
  /** What the session offers now: its modes, options and commands. */
  const catalogued = Effect.fn("EngineSession.catalogued")(function* (live: Live) {
    const catalogue = live.catalogue;
    yield* options.showMode(live);
    yield* options.setOptions(catalogue.options);
    yield* set({ commands: boundCommands(catalogue.commands) });
  });
  const identified = Effect.fn("EngineSession.identified")(function* (
    event: Extract<EngineEvent, { kind: "identity" }>,
  ) {
    yield* set({
      auth: event.signedIn
        ? { state: "signedIn", ...(event.label ? { label: event.label } : {}) }
        : { state: "signedOut" },
    });
    yield* deps.identified({
      signedIn: event.signedIn,
      ...(event.label ? { label: event.label } : {}),
    });
  });
  const matterTools = makeMatterTools({
    toolsLost,
    current: live,
    changed: deps.changed,
    log: deps.log,
  });
  const compaction = yield* Scope.provide(
    makeSessionCompaction({
      engine: deps.engine,
      transcript: deps.transcript,
      live,
      view,
      set,
      closed,
      gate: shared.gate,
      busy: turns.busy,
      prefs: deps.compactionPrefs?.current ?? Effect.succeed(DEFAULT_COMPACTION_PREFS),
      installed: deps.installed,
      allowIdle: deps.allowIdleCompaction ?? false,
      title,
      lane,
      spawn,
      updateSession,
      drain,
      takeUp: messages.takeUp,
      log: deps.log,
      open: open(),
      openSilent: openSilent(),
    }),
    scope,
  );
  const update = Effect.fn("EngineSession.update")(function* (live: Live, event: EngineEvent) {
    switch (event.kind) {
      // The saved mode is still the person's, applied at the next connect.
      case "mode":
        return yield* options.reported(live, event.mode);
      case "catalogue":
        live.catalogue = yield* live.session.catalogue;
        yield* catalogued(live);
        yield* options.advertised(live.catalogue.options);
        if ((yield* view).connection.state === "ready") yield* options.follow();
        yield* options.cacheAdvertised().pipe(Effect.catch((error) => unsaved("choices", error)));
        return;
      case "usage":
        yield* set({
          usage: {
            used: event.used,
            size: event.size,
            ...(event.autoCompactThreshold !== undefined
              ? { autoCompactThreshold: event.autoCompactThreshold }
              : {}),
          },
          ...(event.cacheExpiresAt !== undefined
            ? { cacheExpiresAt: event.cacheExpiresAt, forkCachedUntil: event.cacheExpiresAt }
            : {}),
        });
        return yield* compaction.sync();
      case "quota":
        return yield* set({ quota: event.reading });
      case "background":
        live.background = event.running;
        yield* background.showBackground();
        return yield* compaction.sync();
      case "commands":
        return yield* background.showCommands(live.session.id, event.commands);
      case "identity":
        return yield* identified(event);
      // A notice is a live advisory, not history: kept as a note, so what the
      // engine turned off, and why, stays where the person reads.
      case "notice":
        return yield* note(event.severity === "info" ? "info" : "problem", event.text);
      // The engine began another session of its own: it is the one to take up
      // again, and it has heard none of what the last one was told.
      case "session": {
        live.id = event.id;
        live.resumable = false;
        yield* Ref.set(told, undefined);
        // Its connection is the same, so it hears Matter's endpoint as it is.
        yield* Ref.set(heardAnnounced, true);
        yield* updateSession(({ told: _told, ...file }) => file).pipe(
          Effect.catch((error) =>
            Effect.sync(() =>
              deps.log(`which instructions it heard wasn't saved: ${failureAccount(error)}`),
            ),
          ),
        );
        return yield* up((parts) => parts.resumable(live));
      }
      case "retrying":
        return yield* turns.retrying(event.unreachable ? "unreachable" : "problem");
      case "matter-tools":
        return yield* matterTools.poke(live);
      default:
        // The turn's next step says the engine got through.
        yield* turns.retrying(undefined);
        if (event.kind === "tool" && event.report.waitsForSubagents && event.parent === undefined)
          yield* turns.waits(
            event.turn,
            toolEntryId(live.session.id, event.call),
            event.report.status === "pending" || event.report.status === "in_progress",
          );
        if (event.kind === "compaction") {
          const shown = yield* compaction.filterEvent(event);
          if (!shown) return;
          yield* turns.update(shown, port(live));
          return yield* compaction.sync();
        }
        // A tool may start processes of its own as it is announced or starts
        // to run: they are looked for then, and again as the turn ends.
        yield* turns.update(event, port(live));
        if (event.kind === "turn-started" || event.kind === "turn-ended") yield* compaction.sync();
        if (
          event.kind === "turn-ended" &&
          event.end.outcome === "failed" &&
          event.end.sessionBroken
        ) {
          const reason = "The engine's saved conversation can no longer be resumed";
          // Save fresh origin and detach the broken live session before releasing
          // the lane so neither a queued drain nor a competing Reconnect reuses it.
          yield* updateSession(({ seen: _seen, told: _told, ...file }) => ({
            ...file,
            origin: { kind: "fresh" },
          })).pipe(
            Effect.catch((error) =>
              Effect.sync(() =>
                deps.log(`resetting a broken session failed: ${failureAccount(error)}`),
              ),
            ),
          );
          yield* up((parts) => parts.end(live, { how: "replaced", reason }));
          // Open (or join any competing Reconnect already opening) a fresh session.
          yield* spawn(up((parts) => parts.open));
        }
    }
  });
  const events = yield* Scope.provide(
    Effect.acquireRelease(Queue.bounded<Entry>(256), Queue.shutdown),
    scope,
  );
  const unheard = yield* Effect.acquireRelease(
    Effect.sync(() =>
      deps.transcript.subscribe((entry) => {
        // A full observer queue fails the journal operation visibly rather
        // than silently dropping a change to the conversation.
        if (!Queue.offerUnsafe(events, entry)) throw new ObserverQueueFull();
      }),
    ),
    (unsubscribe) => Effect.sync(unsubscribe),
  );
  const connection = yield* Scope.provide(
    makeSessionConnection({
      deps,
      scope,
      connectionNow: shared.connectionNow,
      moveConnection: shared.moveConnection,
      move: shared.move,
      live,
      closed,
      rest: shared.rest,
      view,
      title,
      lane,
      spawn,
      set,
      unread,
      told,
      heardAnnounced,
      updateSession,
      chosenMode,
      turns,
      pending: journal.pending,
      skills,
      cachedFrom: messages.cachedFrom,
      /** What came after `seen`, the last of the conversation a session has,
       * as one catch-up: all of it for none (`null`); nothing without a session. */
      missedSince: (seen) => {
        if (seen === undefined) return undefined;
        const entries = deps.transcript.list();
        const from = seen ? entries.findIndex((entry) => entry.id === seen) + 1 : 0;
        const slice = entries.slice(from);
        const joining = seen === null;
        return catchUp(slice, joining) ? { entries: slice, joining } : undefined;
      },
      setChoice: options.setChoice,
      showQueue: records.showQueue,
      identified,
      didntStart,
      summarizeFirst: compaction.summarizeFirst,
      drain,
      update,
      note,
      catalogued,
      advertised: options.advertised,
      applyChoices: options.applyChoices,
      cacheAdvertised: options.cacheAdvertised,
      cancelAsks,
      subagentRecords: background.subagentRecords,
      endSubagents: background.endSubagents,
      permission: asks.permission,
      question: asks.question,
      questionAsync: asks.questionAsync,
      unheard: () => Effect.sync(unheard),
      flush: () => journal.flush,
      cancelCheckpoint: records.cancelCheckpoint,
      carried: records.carried,
      spend: records.spend,
    }),
    scope,
  );
  yield* Deferred.succeed(above, {
    fromMatter: messages.fromMatter,
    discardExpired: messages.discardExpired,
    drain: messages.drain,
    letGo: messages.letGo,
    cancelAsks: asks.cancelAsks,
    applyPending: options.applyPending,
    chooseOffered: options.chooseOffered,
    open: connection.open,
    openSilent: connection.openSilent,
    use: connection.use,
    restart: connection.restart,
    resumable: connection.resumable,
    answered: connection.answered,
    end: connection.end,
    goOn: connection.goOn,
  });
  const apps = yield* makeSessionApps({
    engine: deps.engine,
    scope,
    live,
    closed,
    asks,
    open: connection.open,
    lane,
    latest,
    showAgain: turns.showAgain,
    showAsRow: turns.showAsRow,
  });
  // What waits shows, and goes, whichever session wrote it: one closing
  // as this one opened may write its last after.
  yield* Stream.runForEach(Stream.fromQueue(events), (entry) =>
    Effect.gen(function* () {
      if (yield* closed) return;
      if (entry.kind === "turn") {
        yield* messages.cachedFrom(entry.at);
        yield* compaction.sync("turn");
      } else if (entry.kind === "compaction") {
        yield* compaction.sync();
      }
      if (entry.kind !== "user" && entry.kind !== "matter") return;
      yield* records.showQueue();
      yield* compaction.sync();
      if (entry.delivery.state === "queued") yield* spawn(drain());
    }),
  ).pipe(Effect.forkIn(scope));
  if (deps.tasksWorking) {
    yield* Stream.runForEach(deps.tasksWorking.changes, () => compaction.sync()).pipe(
      Effect.forkIn(scope),
    );
  }
  if (deps.compactionPrefs) {
    let lastTarget = (yield* deps.compactionPrefs.current).target;
    yield* Stream.runForEach(
      deps.compactionPrefs.changes.pipe(
        Stream.changesWith(
          (left, right) => left.idle === right.idle && left.target === right.target,
        ),
      ),
      (next) =>
        Effect.gen(function* () {
          if (yield* closed) return;
          const targetChanged = next.target !== lastTarget;
          lastTarget = next.target;
          const current = yield* live;
          if (targetChanged && current?.session.setAutoCompactTarget)
            yield* current.session.setAutoCompactTarget(next.target);
          yield* compaction.sync();
        }),
    ).pipe(Effect.forkIn(scope));
  }
  const helperAsksLock = yield* Semaphore.make(1);
  // Its helpers' cards wait over its box from its start, a switch of engine's too.
  const waiting = deps.helpers?.shown() ?? [];
  if (waiting.length) yield* set({ helpers: [...waiting] });
  /** Whether a helper's row of its, as written now, says it works. */
  const showHelpersWorking = Effect.suspend(() =>
    set({
      helpersWorking: deps.transcript
        .list()
        .some(
          (entry) =>
            entry.kind === "tool" && entry.subagent?.helper && entry.subagent.state === "running",
        )
        ? true
        : undefined,
    }).pipe(Effect.andThen(compaction.sync())),
  );
  yield* showHelpersWorking;
  const session: EngineSession = {
    view,
    transcript: () => Effect.sync(() => deps.transcript.list()),
    load: () => connection.load.pipe(Effect.andThen(messages.initCutOffHold())),
    open: () => connection.open,
    use: connection.use,
    // The person's Reconnect: a turn under way stops first, as Stop stops
    // it, so it ends stopped, not cut off by the engine's restart.
    reconnect: () =>
      Effect.gen(function* () {
        if (yield* turns.running) yield* turns.stop();
        yield* connection.reconnect;
      }),
    close: connection.close,
    leave: () => connection.leave,
    send: messages.send,
    fromMatter: messages.fromMatter,
    carried: messages.carried,
    uncarried: messages.uncarried,
    firstWords: messages.firstWords,
    continueCutOff: messages.continueCutOff,
    continueTurn: messages.continueTurn,
    scheduled: messages.scheduled,
    limitOf: messages.limitOf,
    lastIs: turns.lastIs,
    release: messages.release,
    letGo: messages.letGo,
    stop: () => compaction.cancelAuto.pipe(Effect.andThen(messages.stop())),
    sendNow: messages.sendNow,
    takeBack: messages.takeBack,
    copyBack: messages.copyBack,
    rest: messages.rest,
    signedIn: messages.signedIn,
    page: messages.page,
    setMode: options.setMode,
    plan: options.plan,
    followAccess: options.followAccess,
    setOption: options.setOption,
    implement: options.implement,
    answer: asks.answer,
    reply: asks.reply,
    answerQuestion: asks.answerQuestion,
    underCall: apps.underCall,
    turnNow: () => Effect.map(turns.turn, (turn) => turn ?? null),
    appDocument: apps.appDocument,
    appCall: apps.appCall,
    appClosed: apps.appClosed,
    stopSubagent: background.stopSubagent,
    stopCommand: background.stopCommand,
    helperBound: background.helperBound,
    helperRow: (record, row) =>
      lane(turns.helperRow(record, row)).pipe(Effect.tap(() => showHelpersWorking)),
    subagent: (call) =>
      Effect.gen(function* () {
        const helpers = deps.helpers;
        if (!helpers) return failedWith(new SubagentNoConversation());
        switch (call.tool) {
          case "send":
            return yield* helpers.send(call.input);
          case "stop":
            return yield* helpers.stop(call.input);
          case "read":
            return yield* helpers.read(call.input);
          case "answer":
            return yield* helpers.answer(call.input);
          case "wait":
            return yield* helpers.wait(call.input);
          case "start": {
            // Its row is the engine's own call, where the engine named it,
            // else a row of its own in the turn that runs.
            const session = (yield* live)?.session;
            const named =
              call.call && session && call.call.engine === deps.engine
                ? toolEntryId(session.id, call.call.call)
                : undefined;
            return yield* helpers.start({
              input: call.input,
              record: lane(turns.helperCall(named)),
              ...(call.on ? { on: call.on } : {}),
            });
          }
        }
      }),
    // One helper's at a time, so two never write over each other's.
    helperAsks: (helper, asks) =>
      helperAsksLock.withPermit(
        Effect.gen(function* () {
          const others = ((yield* view).helpers ?? []).filter((each) => each.helper !== helper);
          const helpers = asks ? [...others, asks] : others;
          yield* set({ helpers: helpers.length ? helpers : undefined });
          yield* compaction.sync();
        }),
      ),
    helperWait: (turn, waits) => turns.helperWait(turn, waits),
    retryWrites: records.retryWrites,
    compact: compaction.compact,
    note,
  };
  yield* Effect.addFinalizer(() =>
    session
      .close("The conversation ended")
      .pipe(
        Effect.catchCause((cause) => Effect.logWarning("Closing the engine session failed", cause)),
      ),
  );
  return session;
});

/** Matter's message as it goes to an engine, with that engine: the
 * conversation reads it under it, whichever runs now. What an engine says and
 * does carries its engine from the start. */
function withEngine(entry: Entry, engine: EngineId): Entry {
  return entry.kind === "matter" ? { ...entry, engine } : entry;
}

/** Whose conversation a session is of, for `sessionOn`. */
export interface SessionOf {
  scope: Scope.Scope;
  journal: Transcript;
  files: ConversationFiles;
  /** The folder it works in. */
  cwd: string;
  /** Its own token for Matter's endpoint; none for a side question, which
   * reaches no tools of Matter's and starts no subagents. */
  token?: string;
  /** The conversation it is, whose agent may start helpers: Matter's agent's,
   * a life of a quark's agent's, or a helper's. None for a side question.
   * Every session says which, so none loses its helpers by leaving it out. */
  starter:
    | import("../sdk/conversations.ts").ParentConversation
    | import("../sdk/conversations.ts").HelperConversation
    | undefined;
  /** A helper's own: the bound its engine runs under. Its first prompt is
   * its task alone: it hears no instructions of Matter's. */
  helper?: { bound(): Effect.Effect<string> };
  /** A helper's that works in a copy (`SessionDeps.copy`). */
  copy?: SessionDeps["copy"];
  /** A quark's agent, under which main records its processes; none for Matter's own. */
  owner?: QuarkAgentKey;
  readOnly?: boolean;
  ownTools?: SessionDeps["ownTools"];
  /** An agent a quark opened with access "read", or a helper or side
   * question of one: its engine starts without its folder's setup. */
  untrustedFolder?: true;
  /** A side question's or a helper's: a plan it proposes is declined with
   * these words, as nothing there implements it. */
  declinePlans?: string;
  instructions?: () => string;
  /** Who it is in the log, beside its engine; none for Matter's own. */
  named?: () => string;
  hooks: SessionHooks;
}
