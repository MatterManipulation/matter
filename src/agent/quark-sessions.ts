import { open as openFile, readFile } from "node:fs/promises";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Scope from "effect/Scope";
import { changeSession, loadSession, saveSession } from "../home/agent-sessions.ts";
import { type ConversationFiles, loadEngine } from "../home/conversation-files.ts";
import type { AdvertisedOptions } from "../home/engine-options.ts";
import { inHomeFiles, makeLanes } from "../home/home-files.ts";
import { loadAgentPreferences } from "../home/preferences.ts";
import {
  agentFiles,
  deleteAgent,
  deleteInstallation,
  listAgents,
  loadDescriptor,
  loadRecord,
  newAgentRecordId,
  recordedInstallations,
  saveDescriptor,
  validDescriptor,
} from "../home/quark-agents.ts";
import type { Entry, MatterReport, Sender, Transcript } from "../home/transcript.ts";
import { offers } from "../sdk/agent-choices.ts";
import type { QuestionAnswer } from "../sdk/agent-questions.ts";
import type { AgentStamp } from "../sdk/agent-stamp.ts";
import type {
  AgentDescriptor,
  AgentEngine,
  AgentForkPlace,
  AgentKey,
  AgentOrigin,
} from "../sdk/agents.ts";
import type { Attachment } from "../sdk/attachments.ts";
import type { CodedFailure } from "../sdk/coded-error.ts";
import type { ContextItem } from "../sdk/context-items.ts";
import type { HelperConversation, QuarkConversation } from "../sdk/conversations.ts";
import { type CutOffKind, cutOffTurn } from "../sdk/cut-off.ts";
import type { Problem } from "../sdk/errors.ts";
import type { GluonRef } from "../sdk/gluons.ts";
import { type AgentPreferences, preference, type ResumeMode } from "../sdk/preferences.ts";
import { type Conversation, makeConversation } from "./conversation.ts";
import { type ConversationDelivery, deliver } from "./conversation-delivery.ts";
import {
  AgentExists,
  AgentGone,
  AgentNotFound,
  AgentNotOpen,
  AgentOptionUnavailable,
} from "./conversation-failures.ts";
import type { LimitedTurn } from "./limits.ts";
import { draftOf, fixed, folderOf, startedAs } from "./quark-session-descriptor.ts";

export { deliver } from "./conversation-delivery.ts";

import {
  type ConversationFeed,
  type FeedNews,
  makeConversationFeed,
  retryIn,
  windowRequest,
} from "./conversation-feed.ts";
import type { OptionsReadFailure } from "./engine-options.ts";
import type { EngineSession } from "./engine-session.ts";
import { engineSpec } from "./engines.ts";
import { makeFork } from "./forks.ts";
import type { Parent } from "./own-conversations.ts";
import type { AskedDescriptor, ConversationItem } from "./protocol.ts";
import { answeredOf, publicState, settledOf } from "./public-agent.ts";
import { checkFork } from "./quark-fork-check.ts";

/** One of a quark's agents: the installation that runs it and the key it
 * chose, with the quark's ID and title to say who set it up. */
export interface QuarkAgentOwner {
  installation: string;
  key: AgentKey;
  quark: Sender;
}
const nameOf = (owner: Pick<QuarkAgentOwner, "installation" | "key">) =>
  `${owner.installation}/${owner.key}`;

/** Who a message is from, as a quark may say. Matter stamps tasks' and its own. */
export type QuarkOrigin = AgentOrigin;

/** A message to one of a quark's agents, by its ID. */
interface QuarkMessage {
  id: string;
  text: string;
  from: QuarkOrigin;
  context?: ContextItem[];
  gluons?: GluonRef[];
  attachments?: Attachment[];
}

export type {
  AgentAbout,
  MatterChange,
  MatterSnapshot,
  QuarkAgentChange,
  QuarkAgentSnapshot,
} from "./conversation-news.ts";

import { checked, makeFolder } from "../home/file.ts";
import type { ConversationError } from "./conversation-failures.ts";
import type { QuarkAgentChange, QuarkAgentSnapshot } from "./conversation-news.ts";

/** What one agent runs on: the Matter agent's session service, with hooks for its news. */
export type QuarkSession = Pick<
  EngineSession,
  | "view"
  | "transcript"
  | "load"
  | "continueCutOff"
  | "open"
  | "send"
  | "fromMatter"
  | "carried"
  | "uncarried"
  | "underCall"
  | "turnNow"
  | "scheduled"
  | "note"
  | "limitOf"
  | "lastIs"
  | "letGo"
  | "appDocument"
  | "appCall"
  | "appClosed"
  | "stop"
  | "sendNow"
  | "setOption"
  | "setMode"
  | "plan"
  | "followAccess"
  | "implement"
  | "compact"
  | "continueTurn"
  | "stopSubagent"
  | "stopCommand"
  | "takeBack"
  | "copyBack"
  | "page"
  | "answer"
  | "reply"
  | "answerQuestion"
  | "retryWrites"
  | "signedIn"
  | "reconnect"
  | "rest"
  | "close"
  | "release"
  | "leave"
  | "helperBound"
  | "helperRow"
  | "helperAsks"
  | "helperWait"
  | "subagent"
>;
/** What every session of one agent tells, whichever engine it is on: they
 * reach the agent, never the session that was current when it was made. */
export interface SessionHooks {
  entries(entries: Entry[]): void;
  changed(): void;
  kept(id: string, problem?: Problem): void;
  reported(id: string): void;
  /** Before each turn of its session on `engine`: a move waiting for the
   * running turn's end applies, and false says that session takes no more turns. */
  beforeTurn(engine: AgentEngine): Effect.Effect<boolean>;
  /** Its plan's usage limit ended turn `turn` (`afterLimit`). None for a
   * side question, which stays on its engine and has no schedules. */
  limited?(limit: LimitedTurn): Effect.Effect<void>;
}

/** The choices a new agent on `engine` starts with: `given`, its quark's
 * (what the person picked in the quark's own box, or what the quark means it
 * to run on, as each of several started together); where the quark gives
 * none, the person's last model and effort for that engine, picked in any
 * conversation, so it never falls to an engine's own default they left. */
export const startingChoices = (
  preferences: AgentPreferences,
  engine: AgentEngine,
  given: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> =>
  given && Object.keys(given).length > 0
    ? given
    : (preference(preferences, "agentChoices").find((entry) => entry.engine === engine)?.choices ??
      {});

interface Deps {
  home: string;
  /** A session for `owner` on `engine`, writing the agent's one `journal`,
   * with its session file there among its `files`, its news through `hooks`.
   * `descriptor` is read anew each time, so a reopen that changes its
   * instructions reaches the agent before its next prompt. */
  make(
    owner: QuarkAgentOwner,
    descriptor: () => AgentDescriptor,
    token: string,
    hooks: SessionHooks,
    on: {
      engine: AgentEngine;
      journal: Transcript;
      files: ConversationFiles;
      scope: Scope.Scope;
      /** Its life's address: the parent of the helpers it starts. */
      parent: QuarkConversation;
    },
  ): Effect.Effect<QuarkSession, ConversationError>;
  /** The engine Matter's own agent is on, which a new agent naming none
   * starts on: `AGENT_NO_ENGINE` while none is chosen. */
  matterEngine: Effect.Effect<AgentEngine, ConversationError>;
  /** News of an agent, for main to pass to its quark. */
  changed(change: QuarkAgentChange): void;
  /** Matter's message `id` is written in the agent's journal: main can let it go. */
  reported(owner: Pick<QuarkAgentOwner, "installation" | "key">, id: string): void;
  /** What `engine` offers, for a choice made while its agent isn't open. */
  offered(engine: AgentEngine): Effect.Effect<AdvertisedOptions, OptionsReadFailure>;
  /** A line for the agent process's log. */
  log(text: string): void;
  /** Its plan's usage limit ended turn `turn` of the agent at `address`. */
  limited(
    address: QuarkConversation,
    conversation: Conversation<QuarkSession>,
    limit: LimitedTurn,
  ): Effect.Effect<void>;
  /** Pushed at most this often, as the Matter agent's conversation is. */
  emitMs: number;
  /** An agent settled this long with nothing to do ends its engine's
   * connection; its next work connects again. */
  restMs: number;
  /** A question of one of its agents' helpers, answered in that helper. */
  answerHelper(
    helper: HelperConversation,
    question: string,
    answers: QuestionAnswer,
    by: AgentStamp,
  ): Effect.Effect<void, ConversationError | CodedFailure>;
  /** An agent's life opened: its helpers still at work carry on. */
  opened(address: QuarkConversation, session: QuarkSession): Effect.Effect<void>;
  /** An agent's life closes: its helpers close first, as it does (`cutOff`). */
  closing(address: QuarkConversation, reason: string, cutOff?: CutOffKind): Effect.Effect<void>;
}

interface Running {
  owner: QuarkAgentOwner;
  /** Its record's ID, the same for as long as the record lasts. */
  record: string;
  conversation: Conversation<QuarkSession>;
  /** What the agent is now: its name, instructions and place may change. */
  current: Ref.Ref<AgentDescriptor>;
  scope: Scope.Closeable;
  feed: ConversationFeed;
  /** Until its connection ends for having nothing to do. */
  resting: FiberHandle.FiberHandle;
  restRequested: Queue.Queue<void>;
}
/** A quark's agent is on an engine from its start: its session now. */
function sessionOf({ conversation }: Running): QuarkSession {
  const { session } = conversation;
  if (!session) throw new Error("A quark's agent has no session.");
  return session;
}

/**
 * Every agent quarks run, in the agent process beside the Matter agent: one
 * session each, on the engine it runs on now, named by installation and key,
 * with its descriptor, sessions and journal kept in the home
 * (`src/home/quark-agents.ts`). A quark reaches its own agents only: main
 * names the installation, never the quark. What makes, moves, closes or
 * deletes an installation's agents runs one at a time, so none undoes
 * another's files.
 */
export const makeQuarkSessions = Effect.fn("QuarkSessions.make")(function* (deps: Deps) {
  const inHome = yield* inHomeFiles;
  const scope = yield* Effect.scope;
  const agents = yield* Ref.make(new Map<string, Running>());
  const { inLane: lane } = yield* makeLanes;
  const spawn = <A, E>(work: Effect.Effect<A, E>, owner = scope) =>
    work.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Quark agent background work failed", cause)),
      Effect.forkIn(owner, { startImmediately: true }),
      Effect.asVoid,
    );
  /** Acts on every open agent on `engine` that has work or a connection, as
   * the engine becomes ready: installed, updated, or signed in again. One at
   * rest, opened only to be read, stays at rest. */
  const onEngine = Effect.fn("QuarkSessions.onEngine")(function* (
    engine: AgentEngine,
    act: (session: QuarkSession) => Effect.Effect<void, ConversationError>,
  ) {
    yield* Effect.forEach(
      [...(yield* Ref.get(agents)).values()],
      (running) =>
        Effect.gen(function* () {
          const session = sessionOf(running);
          const view = yield* session.view;
          if (
            view.engine === engine &&
            (view.queued.length > 0 || view.connection.state !== "stopped")
          )
            yield* act(session);
        }),
      { concurrency: 8, discard: true },
    );
  });
  const runningOf = Effect.fn("QuarkSessions.runningOf")(function* (
    owner: Pick<QuarkAgentOwner, "installation" | "key">,
  ) {
    const running = (yield* Ref.get(agents)).get(nameOf(owner));
    if (!running) return yield* Effect.fail(new AgentNotOpen({ key: owner.key }));
    return running;
  });
  /** The life `to` names, while its quark hasn't made another under its key. */
  const lifeOf = Effect.fn("QuarkSessions.lifeOf")(function* (to: QuarkConversation) {
    const running = yield* runningOf(to);
    if (running.record !== to.record) return yield* Effect.fail(new AgentGone({}));
    return running;
  });
  /** The life `to` names as its helpers reach it: its session now, and its
   * agent as Matter stamps it on the work it gives them. */
  const heldOf = Effect.fn("QuarkSessions.heldOf")(function* (to: QuarkConversation) {
    const running = yield* lifeOf(to);
    const descriptor = yield* Ref.get(running.current);
    return {
      session: sessionOf(running),
      stamp: { kind: "quark", quark: running.owner.quark.title, name: descriptor.name } as const,
      folder: descriptor.folder,
      ...(descriptor.access === "read" ? { untrustedFolder: true as const } : {}),
    };
  });
  /** The engine the life `to` names runs on now: its open session's, which a
   * pick waiting for a turn's end hasn't moved, else the one kept for it. None
   * for a life that ended. */
  const runsOn = Effect.fn("QuarkSessions.runsOn")(function* (to: QuarkConversation) {
    const open = Effect.gen(function* () {
      const running = (yield* Ref.get(agents)).get(nameOf(to));
      if (!running) return undefined;
      const { engine } = yield* sessionOf(running).view;
      return { engine: running.record === to.record ? engine : undefined };
    });
    const now = yield* open;
    if (now) return now.engine;
    // In the lane: one closing has left the open ones, and its turn may not have ended.
    return yield* lane(
      to.installation,
      Effect.gen(function* () {
        const reopened = yield* open;
        if (reopened) return reopened.engine;
        const record = yield* inHome(loadRecord(deps.home, to.installation, to.key));
        if (record?.id !== to.record) return undefined;
        const files = agentFiles(deps.home, to.installation, to.key);
        return (yield* inHome(loadEngine(files))) ?? record.descriptor.engine;
      }),
    );
  });
  /** Its news, with the state of the session it runs on now. */
  const emit = Effect.fn("QuarkSessions.emit")(function* (running: Running, news: FeedNews) {
    const { owner, record, conversation } = running;
    const descriptor = yield* Ref.get(running.current);
    const session = sessionOf(running);
    const view = yield* session.view;
    const entries = yield* session.transcript();
    const settled = settledOf(view, entries);
    const { choice } = conversation.selection;
    deps.changed({
      owner: { kind: "quark", installation: owner.installation, key: owner.key, record },
      ...news,
      view: structuredClone(view),
      settled,
      answered: answeredOf(view, entries),
      ...(choice ? { engineChoice: structuredClone(choice) } : {}),
      about: {
        quark: owner.quark,
        name: descriptor.name,
        ...(descriptor.place ? { place: descriptor.place } : {}),
      },
    });
    Queue.offerUnsafe(running.restRequested, undefined);
  });
  /** Rest work can await a connection's cleanup, outside atomic publication.
   * One coalesced request follows each batch, so a slow cleanup never fans out. */
  const rest = Effect.fn("QuarkSessions.rest")(function* (running: Running) {
    yield* FiberHandle.clear(running.resting);
    const session = sessionOf(running);
    const view = yield* session.view;
    const settled = settledOf(view, yield* session.transcript());
    // Settled and connected, it rests after a while; any news before then is work.
    if (settled && view.connection.state === "ready")
      yield* FiberHandle.run(
        running.resting,
        Effect.sleep(deps.restMs).pipe(
          Effect.andThen(() => sessionOf(running).rest()),
          Effect.catchCause((cause) => Effect.logWarning("Resting the quark agent failed", cause)),
        ),
      );
  });
  /** The agent's state and journal as written now. News not yet pushed is
   * numbered after it, so it adds to the snapshot and never skips it. */
  const snapshot = Effect.fn("QuarkSessions.snapshot")(
    function* (running: Running) {
      const session = sessionOf(running);
      const view = yield* session.view;
      const entries = yield* session.transcript();
      const { choice } = running.conversation.selection;
      return {
        ...(yield* running.feed.at(entries)),
        view: structuredClone(view),
        entries,
        settled: settledOf(view, entries),
        answered: answeredOf(view, entries),
        record: running.record,
        ...(choice ? { engineChoice: structuredClone(choice) } : {}),
      } satisfies QuarkAgentSnapshot;
    },
    Effect.provideService(References.PreventSchedulerYield, true),
  );
  /** Where the agent stands, numbered as its snapshot is, without its journal. */
  const standing = Effect.fn("QuarkSessions.standing")(
    function* (running: Running) {
      const session = sessionOf(running);
      const view = yield* session.view;
      const settled = settledOf(view, yield* session.transcript());
      const { choice } = running.conversation.selection;
      return {
        seq: yield* running.feed.seq,
        state: structuredClone(publicState(view, settled, choice)),
      };
    },
    Effect.provideService(References.PreventSchedulerYield, true),
  );
  /** The same agent asked for again: its folder is fixed; name,
   * instructions and place take the latest, the instructions before its next prompt. */
  const reopened = Effect.fn("QuarkSessions.reopened")(function* (
    running: Running,
    asked: AgentDescriptor,
  ) {
    const recorded = yield* Ref.get(running.current);
    const descriptor = startedAs(asked, recorded);
    yield* checked(() => fixed(recorded, descriptor));
    if (
      recorded.name !== descriptor.name ||
      recorded.instructions !== descriptor.instructions ||
      recorded.place !== descriptor.place
    ) {
      yield* inHome(
        saveDescriptor(
          deps.home,
          running.owner.installation,
          running.owner.key,
          descriptor,
          running.record,
        ),
      );
      yield* Ref.set(running.current, descriptor);
      running.feed.changed();
    }
    return running;
  });
  /** A pick applied: the agent moved, and connects to the engine it was
   * moved to, which shows that engine's own switches for the person to set
   * before its first turn there. */
  const moved = Effect.fn("QuarkSessions.moved")(function* (running: Running, engine: AgentEngine) {
    yield* running.conversation.move(engine);
    yield* spawn(sessionOf(running).open(), running.scope);
    running.feed.changed();
  });
  /** What its quark asked for, whole: one naming no engine is on the engine
   * it was recorded with, and only a new one on Matter's own agent's. */
  const whole = Effect.fn("QuarkSessions.whole")(function* (
    asked: AskedDescriptor,
    recorded: AgentDescriptor | undefined,
  ) {
    const engine = asked.engine ?? recorded?.engine ?? (yield* deps.matterEngine);
    return yield* checked(() => validDescriptor({ ...asked, engine }));
  });
  const start = Effect.fn("QuarkSessions.start")(function* (
    owner: QuarkAgentOwner,
    asked: AskedDescriptor | undefined,
    token: string,
  ) {
    const recorded = yield* inHome(loadRecord(deps.home, owner.installation, owner.key));
    if (!recorded && !asked) return yield* Effect.fail(new AgentNotFound({ key: owner.key }));
    const given = asked && (yield* whole(asked, recorded?.descriptor));
    let descriptor = recorded?.descriptor ?? given;
    if (!descriptor) return yield* Effect.die(new Error("An agent has no descriptor"));
    if (recorded && given) {
      yield* checked(() => fixed(recorded.descriptor, given));
      descriptor = startedAs(given, recorded.descriptor);
    }
    const record = recorded?.id ?? newAgentRecordId();
    const files = agentFiles(deps.home, owner.installation, owner.key);
    // A new folder must exist. A recorded one is the engine's to find when it
    // works, so a person who removed it can still read or delete its agent.
    if (!recorded) yield* folderOf(descriptor.folder);
    if (!recorded) {
      yield* makeFolder(files.folder);
      // Without choices of its quark's it starts on the person's last pick
      // for its engine; preferences that can't be read leave it the engine's own.
      const preferences = yield* Effect.orElseSucceed(
        inHome(loadAgentPreferences(deps.home)),
        () => ({}),
      );
      // Read-only is saved as the person's mode would be: theirs to change.
      yield* inHome(
        saveSession(files.session(descriptor.engine), {
          origin: { kind: "fresh" },
          choices: startingChoices(preferences, descriptor.engine, descriptor.choices),
          ...(descriptor.access === "read"
            ? { mode: engineSpec(descriptor.engine).readOnlyMode }
            : {}),
        }),
      );
    }
    // A get without a descriptor changes nothing the record holds.
    if (given)
      yield* inHome(saveDescriptor(deps.home, owner.installation, owner.key, descriptor, record));
    const engine = (recorded && (yield* inHome(loadEngine(files)))) || descriptor.engine;
    const ownerScope = yield* Scope.fork(scope);
    return yield* Effect.gen(function* () {
      const current = yield* Ref.make(descriptor);
      const ready = yield* Ref.make<Running | undefined>(undefined);
      const feed = yield* makeConversationFeed({
        emitMs: deps.emitMs,
        session: () => ready.ref.current && sessionOf(ready.ref.current),
        emit: (news) =>
          Effect.suspend(() => (ready.ref.current ? emit(ready.ref.current, news) : Effect.void)),
      });
      const hooks: SessionHooks = {
        entries: feed.entries,
        changed: feed.changed,
        kept: feed.settle,
        reported: (id) => {
          feed.settle(id);
          deps.reported(owner, id);
        },
        beforeTurn: (on) => conversation.selection.beforeTurn(on),
        limited: (limit) =>
          deps.limited(
            { kind: "quark", installation: owner.installation, key: owner.key, record },
            conversation,
            limit,
          ),
      };
      const conversation: Conversation<QuarkSession> = yield* inHome(
        makeConversation({
          files,
          make: (on, journal, scope) =>
            deps.make(owner, () => current.ref.current, token, hooks, {
              engine: on,
              scope,
              journal,
              files,
              parent: { kind: "quark", installation: owner.installation, key: owner.key, record },
            }),
          changed: hooks.changed,
          // In the lane, so no make, close or delete runs meanwhile.
          apply: (to) => lane(owner.installation, moved(agent, to)),
        }),
      );
      yield* conversation.move(engine);
      const resting = yield* FiberHandle.make();
      const restRequested = yield* Effect.acquireRelease(Queue.dropping<void>(1), Queue.shutdown);
      const agent: Running = {
        owner,
        record,
        conversation,
        current,
        feed,
        resting,
        restRequested,
        scope: ownerScope,
      };
      yield* Effect.forever(Queue.take(restRequested).pipe(Effect.andThen(() => rest(agent)))).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Rest scheduling failed", cause)),
        Effect.forkScoped,
      );
      yield* Ref.set(ready, agent);
      yield* Ref.update(agents, (all) => new Map(all).set(nameOf(owner), agent));
      yield* feed.resume();
      yield* spawn(
        deps.opened(
          { kind: "quark", installation: owner.installation, key: owner.key, record },
          sessionOf(agent),
        ),
        ownerScope,
      );
      // Queued work goes now, unless held behind a cut-off turn waiting for the person.
      const openingView = yield* sessionOf(agent).view;
      if (openingView.queued.length > 0 && !openingView.cutOffHeld)
        yield* spawn(sessionOf(agent).open(), ownerScope);
      return agent;
    }).pipe(
      Scope.provide(ownerScope),
      Effect.onError(() => Scope.close(ownerScope, Exit.void)),
    );
  });
  /** The agent under the owner's key, its records made from `asked` when
   * new (on Matter's own agent's engine when it names none), and where it stands. Without a descriptor it must be recorded,
   * and nothing about it is checked again, its folder included: a person who
   * removed the folder can still delete it. No engine starts but for work or
   * a move to it. `answer` reads it in the lane, before anything closes it. */
  const opening = <A>(name: string, answer: (agent: Running) => Effect.Effect<A>) =>
    Effect.fn(name)(function* (
      owner: QuarkAgentOwner,
      asked: AskedDescriptor | undefined,
      token: string,
    ) {
      return yield* lane(
        owner.installation,
        Effect.gen(function* () {
          const found = (yield* Ref.get(agents)).get(nameOf(owner));
          const agent = found
            ? asked
              ? yield* reopened(found, yield* whole(asked, yield* Ref.get(found.current)))
              : found
            : yield* start(owner, asked, token);
          return yield* answer(agent);
        }),
      );
    });
  const get = opening("QuarkSessions.get", snapshot);
  const open = opening("QuarkSessions.open", standing);
  /** The open agent's state and journal now. */
  const snapshotOf = (owner: Pick<QuarkAgentOwner, "installation" | "key">) =>
    runningOf(owner).pipe(Effect.flatMap(snapshot));
  /** Every agent the installation has recorded, running or not. */
  const list = (installation: string) => inHome(listAgents(deps.home, installation));
  /** Resolves once the message is written in the agent's journal
   * (`ConversationFeed.keep`). */
  const send = Effect.fn("QuarkSessions.send")(function* (
    owner: Pick<QuarkAgentOwner, "installation" | "key">,
    message: QuarkMessage,
  ) {
    const running = yield* runningOf(owner);
    if (message.from.kind === "person") return yield* running.feed.person(message);
    // Quarks and other agents speak in the words Matter drafts.
    const draft = draftOf(running.owner, { ...message, from: message.from });
    yield* running.feed.keep(message.id, () => sessionOf(running).fromMatter(draft));
  });
  /** Tries again what failed (`retryIn`). */
  const retry = (owner: Pick<QuarkAgentOwner, "installation" | "key">) =>
    runningOf(owner).pipe(Effect.flatMap((running) => retryIn(sessionOf(running))));
  /** The channel fixes the installation and the lookup its agent; `by` is
   * the agent behind the quark's call, as main stamped it. */
  const answerQuestion = Effect.fn("QuarkSessions.answerQuestion")(function* (
    owner: Pick<QuarkAgentOwner, "installation" | "key">,
    question: string,
    answers: QuestionAnswer,
    by: AgentStamp,
  ) {
    const running = yield* runningOf(owner);
    const session = sessionOf(running);
    // One its helper asks is answered in that helper's conversation.
    const helper = ((yield* session.view).helpers ?? []).find((each) =>
      each.questions.some((asked) => asked.id === question),
    );
    if (helper) return yield* deps.answerHelper(helper.address, question, answers, by);
    yield* session.answerQuestion(question, answers, by);
  });
  /** Matter's own message to one of a quark's agents (a task of its ended),
   * or a quark's through Matter (`tellAgent`), named as that quark's. */
  const report = Effect.fn("QuarkSessions.report")(function* (
    owner: Pick<QuarkAgentOwner, "installation" | "key">,
    report: MatterReport & { record?: string },
  ) {
    const { record, ...message } = report;
    const running = yield* runningOf(owner);
    if (record !== undefined && running.record !== record) {
      deps.log(`A quark's message for an agent made again under its key was dropped: ${report.id}`);
      deps.reported(owner, report.id);
      return;
    }
    yield* sessionOf(running).fromMatter({ kind: "matter", ...message });
    yield* spawn(sessionOf(running).open(), running.scope);
  });
  /** The quark stops its agent, as the person's Stop does. */
  const stop = (owner: Pick<QuarkAgentOwner, "installation" | "key">) =>
    runningOf(owner).pipe(Effect.flatMap((running) => sessionOf(running).stop()));
  /** Choices belong to the session, including one whose engine is at rest,
   * and one its quark hasn't opened: that one's choice is saved for its next
   * connection, checked against what it last advertised, or else what its
   * engine offers. In the installation's lane, so no agent being made or
   * deleted misses it or comes back for it; a key never recorded is refused. */
  const setOption = Effect.fn("QuarkSessions.setOption")(function* (
    owner: Pick<QuarkAgentOwner, "installation" | "key">,
    id: string,
    value: string,
  ) {
    const open = yield* lane(
      owner.installation,
      Effect.gen(function* () {
        const running = (yield* Ref.get(agents)).get(nameOf(owner));
        if (running) return running;
        const recorded = yield* inHome(loadDescriptor(deps.home, owner.installation, owner.key));
        if (!recorded)
          return yield* Effect.fail(new AgentNotFound({ key: owner.key, choosing: true }));
        const files = agentFiles(deps.home, owner.installation, owner.key);
        const engine = (yield* inHome(loadEngine(files))) ?? recorded.engine;
        const path = files.session(engine);
        const saved = yield* inHome(loadSession(path));
        const advertised = saved.advertised ?? (yield* deps.offered(engine));
        const option = advertised.options.find((each) => each.id === id);
        if (!(option && offers(option.values, value)))
          return yield* Effect.fail(new AgentOptionUnavailable({}));
        yield* inHome(
          changeSession(path, (now) => ({ ...now, choices: { ...now.choices, [id]: value } })),
        );
        return undefined;
      }),
    );
    if (open) yield* sessionOf(open).setOption(id, value);
  });
  /** Moves the agent to `engine`, with `model` there when given, as the
   * person's picker does (`windowRequest`): now, or once its running turn
   * ends, its journal and queue with it. Its own engine drops a move still
   * waiting. Asked in the installation's lane, after the agent's opening,
   * and applied there. */
  const switchEngine = Effect.fn("QuarkSessions.switchEngine")(function* (
    owner: Pick<QuarkAgentOwner, "installation" | "key">,
    engine: AgentEngine,
    model?: string,
  ) {
    const running = yield* lane(owner.installation, runningOf(owner));
    // The scope waits for an atomic save before removal can delete its files;
    // closing the selection interrupts an apply waiting for this lane.
    const choosing = yield* windowRequest(
      { op: "switch-engine", engine, ...(model === undefined ? {} : { model }) },
      running,
    ).pipe(Effect.forkIn(running.scope));
    yield* Fiber.join(choosing);
  });
  /** What main addresses to the conversation of one life of an agent: that
   * life alone takes it, and one made again under its key is refused
   * (`AGENT_GONE`), whatever the item. */
  const deliverTo = Effect.fn("QuarkSessions.deliver")(function* (
    to: QuarkConversation,
    item: ConversationItem,
  ): Effect.fn.Return<ConversationDelivery, ConversationError> {
    if (item.kind !== "window") return yield* deliver(sessionOf(yield* lifeOf(to)), item);
    const { request } = item;
    const running =
      request.op === "set-option" || request.op === "switch-engine"
        ? yield* lane(to.installation, lifeOf(to))
        : yield* lifeOf(to);
    // An engine's pick says where it went (`switch-engine`); nothing else answers.
    const done = yield* windowRequest(request, running);
    return typeof done === "string" ? done : undefined;
  });
  /** What a fork or side question is made from, for the life `of` names:
   * its journal now, the folder it works in and its name. */
  const parentOf = Effect.fn("QuarkSessions.parentOf")(function* (
    of: QuarkConversation,
  ): Effect.fn.Return<Parent, ConversationError> {
    const running = yield* lifeOf(of);
    const descriptor = yield* Ref.get(running.current);
    return {
      conversation: of,
      title: descriptor.name,
      files: running.conversation.files,
      entries: yield* sessionOf(running).transcript(),
      folder: descriptor.folder,
      ...(descriptor.access === "read" ? { untrustedFolder: true as const } : {}),
    };
  });
  /** New chat from here on one of the installation's agents: a new agent of
   * its under the key its quark chose (`into`), made from the parent's
   * descriptor with the name and place the quark gave, its conversation the
   * parent's up to `turn`. The quark gets it next, as its own. */
  const fork = Effect.fn("QuarkSessions.fork")(function* (
    from: QuarkConversation,
    parent: Parent,
    turn: string,
    into: AgentForkPlace & { folder?: string },
    summary: boolean,
  ) {
    return yield* lane(
      from.installation,
      Effect.gen(function* () {
        const { home } = deps;
        if (yield* inHome(loadRecord(home, from.installation, into.key)))
          return yield* Effect.fail(new AgentExists({ key: into.key }));
        const recorded = yield* Ref.get((yield* lifeOf(from)).current);
        const folder = yield* checkFork(parent, turn, recorded.engine, into.folder);
        const descriptor = yield* checked(() =>
          validDescriptor({
            ...recorded,
            folder,
            name: into.name ?? recorded.name,
            ...(into.place ? { place: into.place } : {}),
          }),
        );
        const files = agentFiles(home, from.installation, into.key);
        const record = newAgentRecordId();
        yield* Effect.gen(function* () {
          const { engine } = yield* inHome(makeFork({ parent, turn, child: files, summary }));
          yield* inHome(
            saveDescriptor(home, from.installation, into.key, { ...descriptor, engine }, record),
          );
        }).pipe(
          Effect.onError(() => deleteAgent(home, from.installation, into.key).pipe(Effect.ignore)),
        );
        return {
          kind: "quark",
          installation: from.installation,
          key: into.key,
          record,
        } satisfies QuarkConversation;
      }),
    );
  });
  const close = Effect.fn("QuarkSessions.close")(function* (
    running: Running,
    reason: string,
    cutOff?: CutOffKind,
  ) {
    yield* Ref.update(agents, (all) => {
      const next = new Map(all);
      next.delete(nameOf(running.owner));
      return next;
    });
    const { installation, key } = running.owner;
    yield* deps.closing(
      { kind: "quark", installation, key, record: running.record },
      reason,
      cutOff,
    );
    yield* running.feed.close(reason);
    yield* FiberHandle.clear(running.resting);
    yield* running.conversation
      .close(reason, cutOff)
      .pipe(Effect.ensuring(Scope.close(running.scope, Exit.void)));
    yield* running.feed.flush();
  });
  /** Closes the agent and deletes its records. */
  const deleteAgentOf = (owner: Pick<QuarkAgentOwner, "installation" | "key">) =>
    lane(
      owner.installation,
      Effect.gen(function* () {
        const running = (yield* Ref.get(agents)).get(nameOf(owner));
        if (running) yield* close(running, `${running.owner.quark.title} deleted it`);
        yield* deleteAgent(deps.home, owner.installation, owner.key);
      }),
    );
  /** Closes the installation's agents, each saying its quark `what`, by the quark's title. */
  const closeAllOf = (installation: string, what: "stopped" | "was removed") =>
    Effect.forEach(
      [...agents.ref.current.values()].filter(
        (running) => running.owner.installation === installation,
      ),
      (running) => close(running, `${running.owner.quark.title} ${what}`),
      { concurrency: 8, discard: true },
    );
  /** The quark stopped: each of its agents closes, its turn interrupted and
   * its engine ended. Its records stay for the quark's next start. When
   * `cutOff` is set (Matter quit/updated, or quark restarted/crashed), a turn
   * it runs carries on once it starts again (`cut-off.ts`). */
  const closeInstallation = (
    installation: string,
    stop?: {
      readonly cutOff?: CutOffKind;
      readonly stopReason?: "quit" | "update" | "restart" | "crash";
    },
  ) =>
    lane(
      installation,
      Effect.suspend(() => {
        if (!stop?.cutOff) return closeAllOf(installation, "stopped");
        const { cutOff, stopReason } = stop;
        return Effect.forEach(
          [...agents.ref.current.values()].filter(
            (running) => running.owner.installation === installation,
          ),
          (running) => {
            const title = running.owner.quark.title;
            const why =
              stopReason === "update"
                ? "Matter updated"
                : stopReason === "quit"
                  ? "Matter quit"
                  : stopReason === "crash"
                    ? `${title} crashed`
                    : `${title} restarted`;
            return close(running, why, cutOff);
          },
          { concurrency: 8, discard: true },
        );
      }),
    );
  /** Matter quits or updates: a turn each agent runs carries on once Matter starts again. */
  const closeAll = (reason: string, cutOff: CutOffKind = "clean") =>
    Effect.suspend(() =>
      Effect.forEach(
        [...agents.ref.current.values()],
        (running) => close(running, reason, cutOff),
        {
          concurrency: 8,
          discard: true,
        },
      ),
    );
  /** Recorded agents of `installation` not open yet that have a cut-off turn
   * ready to carry on under `mode` (or a running helper to resume). */
  const cutOffKeys = Effect.fn("QuarkSessions.cutOffKeys")(function* (
    installation: string,
    mode: ResumeMode,
  ) {
    if (mode === "ask") return [] as readonly string[];
    const recorded = yield* inHome(listAgents(deps.home, installation)).pipe(
      Effect.orElseSucceed(() => []),
    );
    const open = yield* Ref.get(agents);
    const now = yield* Clock.currentTimeMillis;
    const found: string[] = [];
    for (const each of recorded) {
      if (open.has(nameOf({ installation, key: each.key }))) continue;
      const transcriptPath = agentFiles(deps.home, installation, each.key).journal;
      if (yield* Effect.promise(() => needsResumeCheck(transcriptPath, mode, now)))
        found.push(each.key);
    }
    return found;
  });
  /** Deletes the records of installations no longer installed. */
  const collect = Effect.fn("QuarkSessions.collect")(function* (
    installed: (installation: string) => boolean,
  ) {
    for (const installation of yield* recordedInstallations(deps.home)) {
      if (installed(installation)) continue;
      yield* lane(
        installation,
        Effect.gen(function* () {
          yield* closeAllOf(installation, "was removed");
          yield* deleteInstallation(deps.home, installation);
        }),
      );
    }
  });
  return {
    onEngine,
    get,
    open,
    snapshotOf,
    list,
    send,
    retry,
    answerQuestion,
    report,
    stop,
    setOption,
    switchEngine,
    deliver: deliverTo,
    parentOf,
    heldOf,
    runsOn,
    fork,
    delete: deleteAgentOf,
    closeInstallation,
    closeAll,
    cutOffKeys,
    collect,
  };
});
export type QuarkSessions = Effect.Success<ReturnType<typeof makeQuarkSessions>>;

const TAIL_BYTES = 32_768;

/** Fast read-only check whether a recorded agent's `transcript.jsonl` has a
 * cut-off turn ready to resume under `mode`, an unrepaired open turn from a
 * crash (when `mode === "always"`), or a running local helper to resume. */
async function needsResumeCheck(
  transcriptPath: string,
  mode: ResumeMode,
  now: number,
): Promise<boolean> {
  if (mode === "ask") return false;
  try {
    const handle = await openFile(transcriptPath, "r");
    let text: string;
    let partial = false;
    try {
      const info = await handle.stat();
      if (info.size === 0) return false;
      if (info.size <= TAIL_BYTES) {
        text = await readFile(handle, "utf8");
      } else {
        partial = true;
        const buf = Buffer.allocUnsafe(TAIL_BYTES);
        const { bytesRead } = await handle.read(buf, 0, TAIL_BYTES, info.size - TAIL_BYTES);
        text = buf.subarray(0, bytesRead).toString("utf8");
      }
    } finally {
      await handle.close();
    }
    const rawLines = text.split("\n");
    const lines = (partial ? rawLines.slice(1) : rawLines).filter((line) => line.trim().length > 0);
    if (!partial && lines.length === 0) return false;
    // Fast-skip conversations ending on a normal settled turn with no running helper in the tail.
    const lastParsed = lines.length > 0 ? parseLine(lines.at(-1)) : undefined;
    if (
      lastParsed?.kind === "turn" &&
      !(lastParsed.outcome === "interrupted" && lastParsed.cutOff) &&
      !text.includes('"state":"running"')
    )
      return false;
    const fullText = partial ? await readFile(transcriptPath, "utf8") : text;
    const entries = new Map<string, ParsedTranscriptLine>();
    const openTurns = new Set<string>();
    for (const line of fullText.split("\n")) {
      const entry = parseLine(line);
      if (!entry) continue;
      entries.set(entry.id, entry);
      if (entry.kind === "start" && entry.turn) openTurns.add(entry.turn);
      else if (entry.kind === "turn") openTurns.delete(entry.id);
    }
    // An unrepaired open turn is a crash cut-off (continues under "always" only).
    if (openTurns.size > 0) return mode === "always";
    const list = [...entries.values()];
    if (
      list.some(
        (entry) =>
          entry.kind === "tool" &&
          typeof entry.subagent?.helper === "string" &&
          entry.subagent.state === "running",
      )
    )
      return true;
    const queued = list.filter(
      (entry) =>
        (entry.kind === "user" || entry.kind === "matter") && entry.delivery?.state === "queued",
    ).length;
    return cutOffTurn(list, queued, now, mode)?.kind === "now";
  } catch {
    return false;
  }
}

interface ParsedTranscriptLine {
  kind: string;
  id: string;
  at: number;
  turn?: string;
  outcome?: string;
  reason?: string;
  cutOff?: boolean;
  cutOffKind?: CutOffKind;
  delivery?: { state?: string };
  subagent?: { helper?: unknown; state?: string };
}

function parseLine(line: string | undefined): ParsedTranscriptLine | undefined {
  if (!line) return undefined;
  try {
    const parsed = JSON.parse(line) as Partial<ParsedTranscriptLine>;
    return typeof parsed?.kind === "string" && typeof parsed?.id === "string"
      ? {
          kind: parsed.kind,
          id: parsed.id,
          at: typeof parsed.at === "number" ? parsed.at : 0,
          ...(typeof parsed.turn === "string" ? { turn: parsed.turn } : {}),
          ...(typeof parsed.outcome === "string" ? { outcome: parsed.outcome } : {}),
          ...(typeof parsed.reason === "string" ? { reason: parsed.reason } : {}),
          ...(parsed.cutOff === true ? { cutOff: true } : {}),
          ...(parsed.cutOffKind === "clean" || parsed.cutOffKind === "crash"
            ? { cutOffKind: parsed.cutOffKind }
            : {}),
          ...(parsed.delivery && typeof parsed.delivery === "object"
            ? { delivery: parsed.delivery }
            : {}),
          ...(parsed.subagent && typeof parsed.subagent === "object"
            ? { subagent: parsed.subagent }
            : {}),
        }
      : undefined;
  } catch {
    return undefined;
  }
}
