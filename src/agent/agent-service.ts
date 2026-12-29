import { homedir } from "node:os";
import { join } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as RcMap from "effect/RcMap";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { AgentConversation, OwnConnectors } from "../contract/integrations.ts";
import { changeSession, saveSession } from "../home/agent-sessions.ts";
import {
  type AgentSettings,
  loadAgentSettings,
  saveAgentSettings,
} from "../home/agent-settings.ts";
import {
  loadEngine,
  matterConversation,
  saveEngine,
  workshopOf,
} from "../home/conversation-files.ts";
import { checked, makeFolder } from "../home/file.ts";
import { helperFiles, loadHelper, saveHelper } from "../home/helpers.ts";
import { loadFollowed, saveFollowed } from "../home/helpers-elsewhere.ts";
import { inHomeFiles } from "../home/home-files.ts";
import { loadAgentPreferences } from "../home/preferences.ts";
import { keepToolImages } from "../home/tool-images.ts";
import { type Entry, readEntries } from "../home/transcript.ts";
import { isCodedFailure, matterFailureOf } from "../sdk/coded-error.ts";
import {
  type ConversationAddress,
  type HelperConversation,
  sameConversation,
  targetKey,
} from "../sdk/conversations.ts";
import { FIRST_OPEN_GREETING_ID, firstOpenGreeting } from "../sdk/first-open-greeting.ts";
import { personLine } from "../sdk/person.ts";
import { type AgentPreferences, autoCompactTarget, preference } from "../sdk/preferences.ts";
import type { ConnectorEngine } from "../sdk/schedules.ts";
import { EMIT_MS, engineEnv, env, platform, REST_MS } from "./agent-config.ts";
import { ANNOUNCED, instructionsOf, keptAttachments, stackOf } from "./agent-context.ts";
import { log, send } from "./agent-wire.ts";
import { makeClaudeSdk, type SdkReadiness } from "./claude-sdk-fetch.ts";
import { type Conversation, makeConversation } from "./conversation.ts";
import type { ConversationError } from "./conversation-failures.ts";
import {
  AgentGone,
  AgentNotReady,
  ConversationNeedsEngine,
  OwnConversationGone,
} from "./conversation-failures.ts";
import { makeConversationFeed, windowRequest } from "./conversation-feed.ts";
import { makeCallDescriptions } from "./described-calls.ts";
import { connectorEngine, onOwnEngine } from "./drivers/connector-calls.ts";
import { type EngineDriver, EngineRefused, usedFor } from "./drivers/engine.ts";
import { type Engine, makeEngine, type SignInWay } from "./engine.ts";
import { commandToEnd, runEngineCommand } from "./engine-command.ts";
import { engineProblem } from "./engine-failures.ts";
import {
  type EngineOptions,
  engineOptions,
  FirstUseFailed,
  heldFirst,
  type OptionsReader,
} from "./engine-options.ts";
import { EngineOwner } from "./engine-owner.ts";
import { EnginePorts } from "./engine-ports.ts";
import { engineLauncherLayer, recordedLedger } from "./engine-process.ts";
import { makeReleases } from "./engine-releases.ts";
import { makeEngineRuntime } from "./engine-runtime.ts";
import {
  type EngineSession,
  makeEngineSession,
  type SessionOf,
  type UnaskedTools,
} from "./engine-session.ts";
import { type EngineUpdates, makeUpdates } from "./engine-update.ts";
import {
  type AgentAccess,
  ENGINE_IDS,
  ENGINES,
  type EngineId,
  engineSpec,
  startMode,
} from "./engines.ts";
import { type Helpers, makeHelpers } from "./helpers.ts";
import { earlierPage, entriesById, windowOrMissed } from "./journal-window.ts";
import { afterLimit, type LimitedTurn } from "./limits.ts";
import { type LinkedTrees, makeLinkedTrees } from "./linked-trees.ts";
import { makeMainAsk } from "./main-asks.ts";
import { probeOptions } from "./options-probe.ts";
import {
  makeOwnConversations,
  type OwnConversations,
  type Parent,
  SIDE_PLAN,
  SIDE_TOLD,
} from "./own-conversations.ts";
import type { ProcessIdentity } from "./process-tree.ts";
import type {
  ComputerAsk,
  ComputerReply,
  CopiesAsk,
  CopyReply,
  QuarkAgentKey,
  ToAgent,
} from "./protocol.ts";
import { answeredOf, publicOptions, settledOf } from "./public-agent.ts";
import {
  deliver,
  type MatterSnapshot,
  makeQuarkSessions,
  type QuarkSession,
  type QuarkSessions,
  type SessionHooks,
  startingChoices,
} from "./quark-sessions.ts";
import { makeQuickAnswers } from "./quick-answers.ts";
import { commandRunning } from "./sign-in-command.ts";
import { HELPER_PLAN } from "./subagents.ts";
import {
  type AgentView,
  type FirstUseView,
  type ProgramView,
  type SessionView,
  sessionShown,
} from "./view.ts";

/** One scoped agent service; only agent-process.ts executes its Effects. */
/** The one ask of which devices are paired, at the start. */
const PAIRED_ASKED = "linked-paired";

export const makeAgent = Effect.fn("Agent.make")(function* (
  start: Extract<ToAgent, { type: "start" }>,
  failedStart: (error: unknown) => Effect.Effect<void>,
) {
  const inHome = yield* inHomeFiles;
  const scope = yield* Effect.scope;
  // Different programs can report their versions together. Rebuilding the
  // same engine still closes its previous catalogue before opening another.
  const building = Record.map(ENGINES, () => Semaphore.makeUnsafe(1));
  /** What each engine was last built from (`ensureEngine`). */
  const built = new Map<EngineId, string>();
  const notices = new Map<EngineId, string | undefined>();
  const engines = yield* Ref.make(new Map<EngineId, Engine>());
  const catalogues = yield* Ref.make(new Map<EngineId, EngineOptions>());
  const engineOf = (id: EngineId) => {
    const value = engines.ref.current.get(id);
    if (!value) throw new Error(`Engine ${id} was not built`);
    return value;
  };
  const catalogueOf = (id: EngineId) => {
    const value = catalogues.ref.current.get(id);
    if (!value) throw new Error(`Catalogue ${id} was not built`);
    return value;
  };
  const settings = yield* Ref.make<AgentSettings>({});
  const person = yield* Ref.make(start.person);
  /** How many times Matter's endpoint said the quarks' tools moved. */
  const toolsMoved = yield* Ref.make(0);
  const settingsWrites = yield* Semaphore.make(1);
  const skillsAsked = yield* makeMainAsk<string[]>();
  const helperTokensAsked = yield* makeMainAsk<string>();
  const computersAsked = yield* makeMainAsk<ComputerReply>();
  /** Which devices are paired here, as main says once at the start. */
  const paired = yield* Deferred.make<readonly string[] | null>();
  const copiesAsked = yield* makeMainAsk<CopyReply>();
  const readsAsked = yield* makeMainAsk<{ tools: string[]; asking: string[] }>();
  const descriptions = yield* makeCallDescriptions;
  const tasksWorking = yield* SubscriptionRef.make<readonly ConversationAddress[]>([]);
  const initialPreferences = yield* inHome(loadAgentPreferences(start.home)).pipe(
    Effect.orElseSucceed((): AgentPreferences => ({})),
  );
  const agentPreferences = yield* SubscriptionRef.make<AgentPreferences>(initialPreferences);
  const viewDue = yield* Ref.make(false);
  const changes = yield* Effect.acquireRelease(Queue.dropping<void>(1), Queue.shutdown);
  const due = () => {
    viewDue.ref.current = true;
    Queue.offerUnsafe(changes, undefined);
  };
  const spawn = <A, E>(work: Effect.Effect<A, E>) =>
    work.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Agent background work failed", cause)),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
  const records = {
    owned: (identity: ProcessIdentity, group: boolean, owner?: QuarkAgentKey) =>
      send({ type: "owned", identity, group, ...(owner ? { owner } : {}) }),
    released: (identities: ProcessIdentity[]) => send({ type: "released", identities }),
  };
  const launcher = engineLauncherLayer(records);
  /** A server an engine runs listens at `port` here, for its scope: main holds it as Matter's own. */
  const listening = (port: number) =>
    Effect.acquireRelease(
      Effect.sync(() => send({ type: "listening", port, open: true })),
      () => Effect.sync(() => send({ type: "listening", port, open: false })),
    ).pipe(Effect.asVoid);
  /** How what each engine needs before its first use stands, as its
   * loader says it: the one state its view, its catalogue, its
   * conversations, the box and Settings read (`EngineView.firstUse`). */
  const readiness = new Map<EngineId, SdkReadiness>();
  const claudeSdk = yield* makeClaudeSdk({
    home: start.home,
    fetch,
    log: (text) => log.write(text),
    stood: (now) =>
      Effect.sync(() => {
        readiness.set("claude", now);
        due();
      }),
  });
  const implementations = yield* makeEngineRuntime({
    home: start.home,
    userHome: homedir(),
    platform,
    env: engineEnv,
    pathUnread: start.pathUnread === true,
    fetch,
    claudeSdk,
    launch: {
      env,
      owned: (identity) => send({ type: "owned", identity, group: true }),
      released: (identities) => send({ type: "released", identities }),
    },
    ledger: recordedLedger(records),
    log: (text) => log.write(text),
  });
  /** Each engine's connectors, held open a little after their last call: a
   * script makes several, and each start takes seconds. */
  const connectors = yield* RcMap.make({
    lookup: (engine: ConnectorEngine) =>
      implementations.connectors(engine).pipe(Effect.provide(launcher)),
    idleTimeToLive: "20 seconds",
  });
  /** Drivers share the launcher; each launch retains its conversation's owner. */
  const driver = Effect.fn("Agent.driver")(function* (engine: EngineId, owner?: QuarkAgentKey) {
    const scoped = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(EngineOwner, owner),
        Effect.provideService(EnginePorts, listening),
        Effect.annotateLogs("engine", engineSpec(engine).title),
      );
    // Building one starts nothing; the launcher is provided in the process's graph.
    const implementation: EngineDriver = yield* implementations
      .driver(engine)
      .pipe(Effect.provide(launcher), Scope.provide(scope));
    return {
      ...implementation,
      identity: scoped(implementation.identity),
      generate: (run) => scoped(implementation.generate(run)),
      catalogue: (start) => scoped(implementation.catalogue(start)),
      open: (start, host) => scoped(implementation.open(start, host)),
      fork: (start, host) => scoped(implementation.fork(start, host)),
    } satisfies EngineDriver;
  });
  /** Main alone selects skills from the registry; interruption removes its waiter. */
  const skills = Effect.fn("Agent.skills")(() =>
    skillsAsked.ask((id) => send({ type: "quark-skills", id })),
  );
  /** A helper's own token for Matter's endpoint, which main issues: its tool
   * calls, cards, pages and tasks are its own. Interruption removes its waiter. */
  const helperToken = Effect.fn("Agent.helperToken")(function* (helper: HelperConversation) {
    const from =
      helper.parent.kind === "computer" ? yield* linked.nameOf(helper.parent) : undefined;
    return yield* helperTokensAsked.ask((id) =>
      send({ type: "helper-token", id, helper, ...(from === undefined ? {} : { from }) }),
    );
  });
  /** How long a cancelled ask of another computer waits for main to end it. */
  const CANCEL_WAIT = Duration.seconds(5);
  /** One ask of another computer, which main makes as this one's device and
   * answers; interrupted, main ends it too, unanswered. */
  const computerAsk = Effect.fn("Agent.computerAsk")((computer: string, ask: ComputerAsk) =>
    computersAsked.ask(
      (id) => send({ type: "computer-ask", id, computer, ask }),
      // Given up: answered only once main ended it there, so no follow
      // still under way overtakes what comes next.
      (id, answered) =>
        Effect.sync(() => send({ type: "computer-ask-cancel", id })).pipe(
          Effect.andThen(answered),
          Effect.timeoutOption(CANCEL_WAIT),
        ),
    ),
  );
  /** One ask of the worktrees of the quark of `installation`, which main
   * makes; interrupted, main ends it too, unanswered. */
  const copiesAsk = Effect.fn("Agent.copiesAsk")(function* (installation: string, ask: CopiesAsk) {
    const reply = yield* copiesAsked.ask(
      (id) => send({ type: "copy-ask", id, installation, ask }),
      (id) => Effect.sync(() => send({ type: "copy-ask-cancel", id })),
    );
    return reply.ok ? reply.answer : yield* Effect.fail(matterFailureOf(reply.problem));
  });
  /** A helper's copy, made ready: what its quark says of it. */
  const openCopy = (installation: string, copy: string) =>
    Effect.flatMap(copiesAsk(installation, { op: "open", copy }), (answer) =>
      "instructions" in answer
        ? Effect.succeed(answer.instructions)
        : Effect.die(new Error("Main answered an open with something else")),
    );
  /** Main alone lists Matter's tools, and says which only read and which ask
   * the person themselves; interruption removes its waiter. */
  const reads = Effect.fn("Agent.reads")(function* () {
    const { tools, asking } = yield* readsAsked.ask((id) => send({ type: "tool-reads", id }));
    return { read: new Set(tools), asking: new Set(asking) } satisfies UnaskedTools;
  });
  /** The engine the person chose for Matter's own agent, if any. */
  const matterEngine = Effect.suspend(() => inHome(loadEngine(matter.files)));
  /** The engine an agent runs on now, a helper's its own, whose account's
   * connectors alone it reads. None where Matter can't tell. */
  const runsOn = (agent: AgentConversation) =>
    Effect.gen(function* () {
      if (agent.kind === "quark") return yield* quarks.runsOn(agent);
      // A helper stays on the engine it was made on (`HelperFixed`).
      if (agent.kind === "helper")
        return yield* inHome(loadEngine(yield* checked(() => helperFiles(start.home, agent))));
      const session = yield* matter.live();
      return session ? (yield* session.view).engine : yield* matterEngine;
    }).pipe(Effect.orElseSucceed(() => undefined));
  const generate = makeQuickAnswers({
    preferences: inHome(loadAgentPreferences(start.home)),
    defaultEngine: matterEngine,
    driver: (engine, installation) => driver(engine, { installation, key: "quick-answers" }),
    log: (text, report) => log.write(text, report),
  });
  const continues = () =>
    inHome(loadAgentPreferences(start.home)).pipe(
      Effect.map((prefs) => preference(prefs, "resume")),
      Effect.catch((error) =>
        Effect.sync(() => {
          log.write(
            "Cut-off work didn't carry on: Matter's preferences can't be read",
            stackOf(error),
          );
          return "ask" as const;
        }),
      ),
    );
  const fallback = () =>
    inHome(loadAgentPreferences(start.home)).pipe(
      Effect.map((prefs) => {
        const chosen = preference(prefs, "fallback");
        return chosen === "wait" ? undefined : chosen;
      }),
      Effect.catch((error) =>
        Effect.sync(() => {
          log.write("No fallback took over: Matter's preferences can't be read", stackOf(error));
          return undefined;
        }),
      ),
    );
  /** The conversation's scope owns the automatic continuation, which a durable turn end starts once. */
  const limited = <S extends QuarkSession | EngineSession>(
    owner: ConversationAddress,
    conversation: Conversation<S>,
    limit: LimitedTurn,
  ) =>
    inHome(
      afterLimit(conversation, limit, {
        fallback,
        continueAt: (reset) => send({ type: "limited", owner, reset }),
        log: (text) => log.write(`${targetKey(owner)}: ${text}`),
      }),
    );
  const sessionOn = Effect.fn("Agent.sessionOn")(function* (engine: EngineId, of: SessionOf) {
    const { home, mcp } = start;
    yield* ensureEngine(engine);
    const spec = engineSpec(engine);
    const path = of.files.session(engine);
    const said = (text: string) =>
      log.write(of.named ? `${of.named()} (${spec.title}): ${text}` : `${spec.title}: ${text}`);
    const starter = of.starter;
    const hasTasks = starter
      ? (list: readonly ConversationAddress[]) =>
          list.some((each) => sameConversation(each, starter))
      : undefined;
    return yield* makeEngineSession({
      engine,
      transcript: of.journal,
      attach: keptAttachments(home),
      keepImages: (images) => keepToolImages(of.files.folder, images, said),
      changeSession: (change) => inHome(changeSession(path, change)),
      installed: () => engineOf(engine).installed,
      // A read-only agent saved its mode when made, so it stays read-only.
      startMode: () => startMode(engine, settings.ref.current.access),
      driver: yield* driver(engine, of.owner),
      ...(notices.get(engine) ? { notice: notices.get(engine) } : {}),
      ...(of.token
        ? {
            endpoint: { url: mcp.url, token: of.token },
            toolsMoved: Ref.get(toolsMoved),
            // A helper's first prompt is its task alone.
            ...(of.helper ? {} : { announced: ANNOUNCED }),
            continues,
            ...(starter
              ? {
                  helpers: helpers.forStarter(starter, engine),
                  resumingHelpers: () => helpers.resume(starter, of.journal.list()),
                  continueHelpers: () => helpers.continueHeld(starter, of.journal.list()),
                }
              : {}),
            ...(hasTasks
              ? {
                  tasksWorking: {
                    current: Effect.map(SubscriptionRef.get(tasksWorking), hasTasks),
                    changes: Stream.map(SubscriptionRef.changes(tasksWorking), hasTasks),
                  },
                }
              : {}),
          }
        : {}),
      compactionPrefs: {
        current: Effect.map(SubscriptionRef.get(agentPreferences), (prefs) => ({
          idle: preference(prefs, "idleCompaction"),
          target: autoCompactTarget(prefs, engine),
        })),
        changes: Stream.map(SubscriptionRef.changes(agentPreferences), (prefs) => ({
          idle: preference(prefs, "idleCompaction"),
          target: autoCompactTarget(prefs, engine),
        })),
      },
      allowIdleCompaction: Boolean(of.token && !of.helper),
      ...(of.helper ? { bound: of.helper.bound } : {}),
      ...(of.copy ? { copy: of.copy } : {}),
      advertised: (options) => catalogueOf(engine).observe(options),
      // Offered as it rests, which isn't a use: its start's use reads it.
      catalogue: () => catalogueOf(engine).read("listing"),
      cwd: of.cwd,
      ...(of.readOnly ? { readOnly: true } : {}),
      ...(of.untrustedFolder ? { untrustedFolder: true as const } : {}),
      ...(of.declinePlans ? { declinePlans: of.declinePlans } : {}),
      skills,
      ...(of.token ? { reads, describe: descriptions.forSession(of.token, send) } : {}),
      // The person is told here once; some engines repeat endpoint instructions with every tool.
      ...(of.helper
        ? {}
        : {
            instructions: () =>
              [of.instructions?.(), personLine(person.ref.current)].filter(Boolean).join("\n\n") ||
              undefined,
          }),
      beforeTurn: () => of.hooks.beforeTurn(engine),
      changed: of.hooks.changed,
      entries: of.hooks.entries,
      log: said,
      reported: of.hooks.reported,
      kept: of.hooks.kept,
      ...(of.hooks.limited ? { limited: of.hooks.limited } : {}),
      identified: (identity) => engineOf(engine).identified(identity),
    }).pipe(Scope.provide(of.scope));
  });
  const files = matterConversation(start.home);
  const workshop = workshopOf(start.home);
  const matterReady = yield* Ref.make<Conversation<EngineSession> | undefined>(undefined);
  const feed = yield* makeConversationFeed({
    emitMs: EMIT_MS,
    session: () => matterReady.ref.current?.session,
    emit: (news) =>
      matterState().pipe(
        Effect.tap((state) =>
          Effect.sync(() => send({ type: "matter-change", change: { ...news, ...state } })),
        ),
        Effect.asVoid,
      ),
  });
  const changed = () => {
    due();
    feed.changed();
  };
  const hooks: SessionHooks = {
    entries: feed.entries,
    changed,
    kept: feed.settle,
    reported: (id) => send({ type: "reported", id }),
    beforeTurn: (engine) => matter.selection.beforeTurn(engine),
    limited: (limit) => limited({ kind: "matter" }, matter, limit),
  };
  const matter: Conversation<EngineSession> = yield* makeConversation({
    files,
    make: (engine, journal, scope) =>
      makeFolder(workshop).pipe(
        Effect.andThen(
          sessionOn(engine, {
            scope,
            journal,
            files,
            cwd: workshop,
            token: start.mcp.token,
            starter: { kind: "matter" },
            hooks,
          }),
        ),
      ),
    changed,
    apply: (engine) => changeEngine(engine),
  });
  yield* Ref.set(matterReady, matter);
  const own: OwnConversations = yield* makeOwnConversations({
    home: start.home,
    emitMs: EMIT_MS,
    restMs: REST_MS,
    make: (
      conversation,
      engine,
      { journal, files, hooks, folder, copy, untrustedFolder, scope },
    ) =>
      conversation.kind === "helper"
        ? // A tree another computer started acts only while it is open and its
          // device paired: nothing opens it, or issues it a token, after.
          linked.opening(
            conversation,
            Effect.gen(function* () {
              const token = yield* helperToken(conversation);
              const { parent } = conversation;
              return yield* sessionOn(engine, {
                scope,
                journal,
                files,
                cwd: folder,
                token,
                // It starts helpers of its own, beside it in its tree.
                starter: conversation,
                helper: { bound: () => helpers.bound(conversation) },
                // Its plan is its answer: the agent that started it reads it and decides.
                declinePlans: HELPER_PLAN,
                ...(untrustedFolder ? { untrustedFolder } : {}),
                // A quark's agent's helpers' processes are its quark's to end.
                ...(parent.kind === "quark"
                  ? { owner: { installation: parent.installation, key: parent.key } }
                  : {}),
                ...(parent.kind === "quark" && copy !== undefined
                  ? { copy: openCopy(parent.installation, copy) }
                  : {}),
                named: () => "A helper",
                hooks: {
                  ...hooks,
                  beforeTurn: (on) =>
                    helpers.beforeTurn(conversation).pipe(Effect.andThen(hooks.beforeTurn(on))),
                },
              });
            }),
          )
        : makeFolder(folder).pipe(
            Effect.andThen(
              sessionOn(engine, {
                scope,
                journal,
                files,
                cwd: folder,
                starter: undefined,
                readOnly: true,
                ...(untrustedFolder ? { untrustedFolder } : {}),
                declinePlans: SIDE_PLAN,
                instructions: () => SIDE_TOLD,
                named: () => "A side question",
                hooks,
              }),
            ),
          ),
    changed: (conversation, change) => send({ type: "own-change", conversation, change }),
    helperPlace: (helper) =>
      Effect.gen(function* () {
        const { parent } = helper;
        const copy = (yield* inHome(loadHelper(start.home, helper)))?.copy;
        // Its parent's life is asked of either way: one gone has no helpers.
        const held =
          parent.kind === "matter"
            ? { folder: workshop }
            : parent.kind === "computer"
              ? { folder: yield* linked.folderOf(parent, workshop) }
              : yield* quarks.heldOf(parent);
        // A read-only quark agent's tree works where it does, its copies
        // included: none of its helpers runs what that folder brings either.
        const untrusted =
          "untrustedFolder" in held && held.untrustedFolder
            ? { untrustedFolder: true as const }
            : {};
        return copy
          ? { folder: copy.folder, copy: copy.id, ...untrusted }
          : { folder: held.folder, ...untrusted };
      }),
    reading: (helper) => linked.reading(helper),
    helperChanged: (helper) => helpers.heard(helper),
    helperMode: (helper, mode) => helpers.chosenMode(helper, mode),
    log: (text) => log.write(text),
  });
  const helpers: Helpers = yield* makeHelpers({
    // One Matter never built (a mistyped ID) reads as not set up, which the
    // start refuses in words.
    engine: (engine) => ({
      installed: () => engines.ref.current.get(engine)?.installed ?? false,
      options: (model) =>
        model === undefined
          ? Effect.succeed(catalogues.ref.current.get(engine)?.held?.options)
          : Effect.map(
              catalogueOf(engine).read(usedFor("helper"), model),
              (value) => value.options,
            ),
    }),
    parent: (parent) =>
      parent.kind === "matter"
        ? Effect.map(matter.chosen(), (session) => ({
            session,
            stamp: { kind: "matter" } as const,
          }))
        : parent.kind === "computer"
          ? linked.parentOf(parent).pipe(Effect.mapError(() => new OwnConversationGone({})))
          : quarks.heldOf(parent),
    plan: (tree, ask) =>
      Effect.flatMap(
        copiesAsk(tree.installation, { op: "plan", ask: { agent: tree.key, ...ask } }),
        (answer) =>
          "folder" in answer
            ? Effect.succeed(answer)
            : Effect.die(new Error("Main answered a plan with something else")),
      ),
    starting: (engine, given) =>
      inHome(loadAgentPreferences(start.home)).pipe(
        Effect.map((preferences) => startingChoices(preferences, engine, given)),
        Effect.orElseSucceed(() => given),
      ),
    create: (helper, record, engine, { mode, choices }) =>
      inHome(
        Effect.gen(function* () {
          const files = yield* checked(() => helperFiles(start.home, helper));
          yield* makeFolder(files.folder);
          yield* saveSession(files.session(engine), {
            origin: { kind: "fresh" },
            choices: { ...choices },
            mode,
          });
          yield* saveEngine(files, engine);
          yield* saveHelper(start.home, helper, record);
        }),
      ),
    keep: (helper, record) => inHome(saveHelper(start.home, helper, record)),
    journal: (helper) =>
      Effect.flatMap(
        checked(() => helperFiles(start.home, helper)),
        (files) => readEntries(files.journal),
      ).pipe(Effect.orElseSucceed((): readonly Entry[] => [])),
    open: (helper) =>
      Effect.gen(function* () {
        const record = yield* inHome(loadHelper(start.home, helper));
        if (!record) return undefined;
        return { session: yield* own.sessionOf(helper), record };
      }),
    // Other computers are asked by main, as this computer's device.
    elsewhere: {
      ask: (computer, ask) =>
        Effect.flatMap(computerAsk(computer, ask), (reply) =>
          reply.ok ? Effect.succeed(reply.answer) : Effect.fail(matterFailureOf(reply.problem)),
        ),
      load: inHome(loadFollowed(start.home)),
      save: (records) => inHome(saveFollowed(start.home, records)),
      open: (counts) => send({ type: "helpers-elsewhere", open: Object.fromEntries(counts) }),
    },
    log: (text) => log.write(text),
  });
  // The helpers on other computers are followed again, reconciled first.
  yield* Effect.forkScoped(helpers.beginElsewhere());
  const linked: LinkedTrees = yield* makeLinkedTrees({
    home: start.home,
    inHome,
    helpers: () => helpers,
    kept: (helper) =>
      Effect.gen(function* () {
        const record = yield* inHome(loadHelper(start.home, helper));
        if (!record) return undefined;
        const files = yield* checked(() => helperFiles(start.home, helper));
        const engine = yield* inHome(loadEngine(files));
        return {
          entries: yield* readEntries(files.journal),
          description: record.description,
          ...(engine ? { engine } : {}),
        };
      }).pipe(Effect.orElseSucceed(() => undefined)),
    close: (tree, reason) =>
      Effect.andThen(helpers.endWaits(tree, reason), own.closeHelpersOf(tree, reason)).pipe(
        Effect.tap((closed) =>
          Effect.sync(() => {
            for (const helper of closed) helpers.released(helper);
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.as(Effect.logWarning("Closing a linked tree failed", cause), []),
        ),
      ),
    changed: (device) => send({ type: "linked-changed", device }),
    shown: () => due(),
    log: (text) => log.write(text),
  });
  const quarks: QuarkSessions = yield* makeQuarkSessions({
    home: start.home,
    emitMs: EMIT_MS,
    restMs: REST_MS,
    matterEngine: Effect.flatMap(matterEngine, (engine) =>
      engine ? Effect.succeed(engine) : Effect.fail(new ConversationNeedsEngine({})),
    ),
    make: (owner, current, token, hooks, { engine, journal, files, scope, parent }) => {
      // Folder is fixed for its life; name and instructions are read as needed.
      const descriptor = current();
      return sessionOn(engine, {
        scope,
        journal,
        files,
        cwd: descriptor.folder,
        token,
        owner: { installation: owner.installation, key: owner.key },
        starter: parent,
        // Its recorded access, not its mode: its engine starts without the
        // setup of a folder nobody may have reviewed (a pull request's
        // checkout) in any mode the person moves it to.
        ...(descriptor.access === "read" ? { readOnly: true, untrustedFolder: true as const } : {}),
        instructions: () => instructionsOf(owner, current()),
        named: () => `${owner.quark.title} · ${current().name}`,
        hooks,
      });
    },
    offered: (engine) => catalogueOf(engine).read("listing"),
    changed: (change) => send({ type: "quark-agent-change", change }),
    reported: (owner, id) => send({ type: "quark-agent-reported", owner, id }),
    limited,
    answerHelper: (helper, question, answers, by) =>
      Effect.flatMap(own.sessionOf(helper), (session) =>
        session.answerQuestion(question, answers, by),
      ),
    opened: (address, session) =>
      Effect.flatMap(session.transcript(), (entries) =>
        Effect.asVoid(helpers.resume(address, entries)),
      ),
    closing: (address, reason, cutOff) =>
      Effect.flatMap(
        // Its waits answer first: none holds the close.
        Effect.andThen(
          Effect.andThen(helpers.endWaits(address, reason), helpers.treeClosed(address, cutOff)),
          own.closeHelpersOf(address, reason, cutOff),
        ),
        (closed) =>
          Effect.sync(() => {
            for (const helper of closed) helpers.released(helper);
          }),
      ).pipe(Effect.catchCause((cause) => Effect.logWarning("Closing helpers failed", cause))),
    log: (text) => log.write(text),
  });
  const open = Effect.fn("Agent.open")(function* (engine: EngineId) {
    yield* spawn(quarks.onEngine(engine, (session) => session.open()));
    const session = matter.session;
    if (session && (yield* session.view).engine === engine) yield* session.open();
  });
  const choose = Effect.fn("Agent.choose")(function* (engine: EngineId) {
    yield* ensureEngine(engine);
    yield* matter.move(engine);
    yield* feed.resume();
  });
  const changeEngine = Effect.fn("Agent.changeEngine")(function* (engine: EngineId) {
    // The first conversation that can't be opened is the agent's start
    // failing: said so, and still this pick's failure, which it answers.
    yield* choose(engine).pipe(
      Effect.catch((error) =>
        matter.session
          ? Effect.fail(error)
          : Effect.andThen(failedStart(error), Effect.fail(error)),
      ),
    );
    due();
    yield* spawn(open(engine));
  });
  const saveSettings = (change: Partial<AgentSettings>) =>
    settingsWrites
      .withPermit(
        Effect.gen(function* () {
          const next = { ...(yield* Ref.get(settings)), ...change };
          yield* inHome(saveAgentSettings(start.home, next));
          yield* Ref.set(settings, next);
        }),
      )
      .pipe(Effect.uninterruptible);
  const setAccess = Effect.fn("Agent.setAccess")(function* (access: AgentAccess) {
    yield* saveSettings({ access });
    due();
    const follow = (session: QuarkSession) =>
      session.view.pipe(
        Effect.flatMap((view) =>
          view.connection.state === "needsAccess" ? session.open() : session.followAccess(),
        ),
      );
    for (const engine of engines.ref.current.keys()) yield* spawn(quarks.onEngine(engine, follow));
    yield* spawn(own.each(follow));
    const session = yield* matter.live();
    if (!session) return;
    const view = yield* session.view;
    if (view.connection.state === "needsAccess") return yield* session.open();
    // Never-connected sessions have no modes yet: they start on this choice,
    // and one that failed to open in a way its engine can't work in opens in
    // this one, its outcome on the conversation as quarks' agents' are.
    if (!view.mode) return yield* spawn(session.followAccess());
    yield* session
      .setMode(engineSpec(view.engine).modes[access])
      .pipe(
        Effect.catch((error) =>
          isCodedFailure(error) &&
          (error.code === "AGENT_MODE_UNAVAILABLE" || error.code === "MODE_REFUSED")
            ? Effect.void
            : Effect.fail(error),
        ),
      );
  });
  const greet = Effect.fn("Agent.greet")(function* () {
    const live = yield* matter.live();
    if (!live) return yield* Effect.fail(new AgentNotReady({}));
    yield* live.firstWords({
      kind: "matter",
      id: FIRST_OPEN_GREETING_ID,
      text: firstOpenGreeting(yield* Ref.get(person)),
    });
  });
  const view = Effect.fn("Agent.view")(function* () {
    const available = {} as AgentView["engines"];
    for (const engine of engines.ref.current.keys()) {
      const update = updates.view(engine);
      const release = releases.view(engine);
      available[engine] = {
        ...engineOf(engine).view,
        optionsDiscovery: catalogueOf(engine).view,
        ...firstUseView(readiness.get(engine)),
        ...(update ? { update } : {}),
        ...(release ? { release } : {}),
      };
    }
    const { access } = yield* Ref.get(settings);
    const current = matter.session ? yield* matter.session.view : null;
    return {
      engines: available,
      session: sessionShown(current, matter.selection.switching),
      engineChoice: matter.selection.choice,
      ...(access ? { access } : {}),
      linked: structuredClone(linked.shown()),
    };
  });
  const emit = Effect.fn("Agent.emit")(
    function* () {
      if (yield* Ref.getAndSet(viewDue, false))
        send({ type: "view", view: structuredClone(yield* view()) });
    },
    Effect.provideService(References.PreventSchedulerYield, true),
  );
  const matterState = Effect.fn("Agent.matterState")(function* () {
    const session = matter.session;
    if (!session) return yield* Effect.die(new Error("Matter has no session"));
    const view = sessionShown(yield* session.view, matter.selection.switching) as SessionView;
    const entries = yield* session.transcript();
    const choice = matter.selection.choice;
    return {
      view: structuredClone(view),
      settled: settledOf(view, entries),
      answered: answeredOf(view, entries),
      ...(choice ? { engineChoice: structuredClone(choice) } : {}),
    };
  });
  const matterSnapshot = Effect.fn("Agent.matterSnapshot")(function* () {
    yield* matter.chosen();
    return yield* Effect.gen(function* () {
      const session = matter.session;
      if (!session) return yield* Effect.die(new Error("Matter has no session"));
      const entries = yield* session.transcript();
      return {
        ...(yield* feed.at(entries)),
        ...(yield* matterState()),
        entries,
      } satisfies MatterSnapshot;
    }).pipe(Effect.provideService(References.PreventSchedulerYield, true));
  });
  const parentOf = Effect.fn("Agent.parentOf")(function* (
    from: Parent["conversation"],
  ): Effect.fn.Return<Parent, ConversationError> {
    if (from.kind === "quark") return yield* quarks.parentOf(from);
    const session = yield* matter.chosen();
    return {
      conversation: from,
      title: "Matter",
      files: matter.files,
      entries: yield* session.transcript(),
      folder: workshop,
    };
  });
  const quit = Effect.fn("Agent.quit")(function* (reason: "quit" | "update" = "quit") {
    const why = reason === "update" ? "Matter updated" : "Matter quit";
    yield* matter.selection.close();
    yield* matter.selection.drain();
    for (const engine of engines.ref.current.keys()) yield* engineOf(engine).dispose;
    for (const engine of engines.ref.current.keys()) yield* catalogueOf(engine).close();
    yield* quarks.closeAll(why, "clean");
    yield* own.closeAll(why, "clean");
    yield* matter.live();
    yield* feed.close(why);
    yield* matter.close(why, "clean");
    yield* feed.flush();
    yield* emit();
  });
  const handle = Effect.fn("Agent.handle")(function* (message: ToAgent) {
    switch (message.type) {
      case "start":
        return;
      case "open": {
        const session = yield* matter.live();
        due();
        if (session) yield* session.open();
        return;
      }
      case "choose": {
        const picked = yield* matter.selection.choose(message.engine);
        // The view that says where the pick went goes before its answer, so a
        // window that hears the answer already sees the conversation there.
        yield* emit();
        // The person's choice is their use of it: once the conversation is on
        // it, it readies, downloading what it needs first. A saved choice
        // restored at startup isn't.
        const session = matter.session;
        if (picked === "applied" && session && (yield* session.view).engine === message.engine)
          yield* spawn(session.use(usedFor("choose")));
        return picked;
      }
      case "try-again": {
        const session = yield* matter.live();
        due();
        if (session) yield* session.reconnect();
        return;
      }
      case "ready-engine": {
        const implementation = yield* driver(message.engine);
        // A download's failure is the loader's, which the engine's view says;
        // nobody signed in is the engine's identity's.
        yield* (
          implementation.firstUse?.prepare(usedFor("try-again")) ?? Effect.succeed(true)
        ).pipe(
          Effect.catch((error) =>
            error._tag === "ENGINE_SIGNED_OUT"
              ? engineOf(message.engine).identified({ signedIn: false })
              : Effect.void,
          ),
        );
        yield* spawn(catalogueOf(message.engine).refresh());
        return yield* open(message.engine);
      }
      case "install":
        yield* ensureEngine(message.engine);
        // The engine's one setup step, as its sign-in and update are.
        yield* updates.admitted(message.engine, engineOf(message.engine).installEngine());
        // Looked at again outside the install, which ends with the engine it
        // rebuilds; that one's choices are read for the program it found.
        yield* ensureEngine(message.engine);
        if (engineOf(message.engine).installed)
          yield* spawn(catalogueOf(message.engine).installed());
        return yield* open(message.engine);
      case "look-again":
        yield* updates.forget(message.engine);
        yield* ensureEngine(message.engine, true);
        if (engineOf(message.engine).installed) {
          yield* engineOf(message.engine).identify;
          yield* catalogueOf(message.engine).refresh();
        }
        return yield* open(message.engine);
      case "discover-options":
        if (engineOf(message.engine).installed) yield* engineOf(message.engine).identify;
        // Settings and an engine's Check again list it: they don't use it.
        yield* catalogueOf(message.engine).refresh();
        return;
      case "cancel-install":
        return yield* engineOf(message.engine).cancelInstall();
      case "sign-in":
        // It runs the program a conversation would: looked at again first.
        yield* ensureEngine(message.engine);
        return yield* updates.admitted(message.engine, engineOf(message.engine).signIn());
      case "sign-in-code":
        return yield* engineOf(message.engine).submitCode(message.code);
      case "cancel-sign-in":
        return yield* engineOf(message.engine).cancelSignIn();
      case "check-updates":
        // Check again also sees programs upgraded outside Matter.
        // Unchanged files use their cached version. Skip any engine whose
        // setup step is already running, without blocking a new update press.
        yield* Effect.forEach(
          ENGINE_IDS.filter((id) => engineOf(id).installed && !updates.busy(id)),
          (engine) => ensureEngine(engine),
          { concurrency: 3, discard: true },
        );
        yield* releases.check;
        return yield* emit();
      case "update-engine":
        return yield* updates.update(message.engine, message.program).pipe(Effect.ensuring(emit()));
      case "cancel-update":
        return yield* updates.cancel(message.engine);
      // A task of Matter's agent ended: main replays it across an agent process restart.
      case "matter": {
        const { type: _type, ...report } = message;
        const session = yield* matter.live();
        if (session) yield* session.fromMatter({ kind: "matter", ...report });
        return;
      }
      case "conversation-read": {
        const { conversation, read } = message;
        const held =
          conversation.kind === "matter"
            ? yield* matterSnapshot()
            : conversation.kind === "quark"
              ? yield* quarks.snapshotOf(conversation)
              : yield* own.snapshot(conversation);
        const record = "record" in held ? held.record : undefined;
        if (read.kind === "window") {
          return {
            ...windowOrMissed(held, read.since),
            ...(record !== undefined ? { record } : {}),
          };
        }
        if (conversation.kind === "quark" && read.record !== undefined && record !== read.record) {
          return yield* new AgentGone({});
        }
        if (read.kind === "earlier") return { page: earlierPage(held, read.before) };
        return { entries: entriesById(held, read.ids) };
      }
      case "set-access":
        yield* setAccess(message.access);
        // As a pick's: the view that says it is kept goes before the answer.
        return yield* emit();
      case "greet":
        return yield* greet();
      case "quark-agent": {
        const { owner, request } = message;
        return yield* Effect.gen(function* () {
          switch (request.op) {
            case "get":
              return yield* quarks.get(owner, request.descriptor, request.token);
            case "open":
              return yield* quarks.open(owner, request.descriptor, request.token);
            case "fork": {
              const { record } = yield* quarks.snapshotOf(owner);
              const from = {
                kind: "quark" as const,
                installation: owner.installation,
                key: owner.key,
                record,
              };
              const parent = yield* quarks.parentOf(from);
              yield* quarks.fork(from, parent, request.turn, request.into, false);
              return;
            }
            case "send":
              return yield* quarks.send(owner, request.message);
            case "snapshot":
              return yield* quarks.snapshotOf(owner);
            case "stop":
              return yield* quarks.stop(owner);
            case "retry":
              return yield* quarks.retry(owner);
            case "answer-question":
              return yield* quarks.answerQuestion(
                owner,
                request.question,
                request.answers,
                request.by,
              );
            case "set-option":
              return yield* quarks.setOption(owner, request.option, request.value);
            case "switch-engine":
              return yield* quarks.switchEngine(owner, request.engine, request.model);
            case "delete":
              return yield* quarks.delete(owner);
            default:
              return request satisfies never;
          }
        });
      }
      case "generate":
        return yield* generate(message.installation, message.title, message.request);
      case "cancel":
        return; // The process edge interrupts the matching request fiber.
      case "computer-helpers":
        return yield* helpers.computerAct(message.computer, message.act);
      case "integrations": {
        const { request } = message;
        if (request.kind === "tools" || request.kind === "call") {
          const runs = runsOn(request.agent);
          if (request.kind === "tools" && !connectorEngine(yield* runs))
            return { tools: [] } satisfies OwnConnectors;
          return yield* onOwnEngine(runs, request.kind === "call" && request.engine, (engine) =>
            RcMap.get(connectors, engine).pipe(
              Effect.flatMap((open) =>
                request.kind === "tools"
                  ? Effect.map(open.list, (tools): OwnConnectors => ({ engine, tools }))
                  : open.call(request.connector, request.tool, request.input),
              ),
              Effect.scoped,
              Effect.timeoutOrElse({
                duration: "45 seconds",
                orElse: () =>
                  Effect.fail(
                    new EngineRefused({
                      message: `${engineSpec(engine).title} took too long to answer.`,
                    }),
                  ),
              }),
              // What failed, or was given up on, may be the engine itself: the
              // next call starts it anew.
              Effect.onError(() => RcMap.invalidate(connectors, engine)),
            ),
          );
        }
        const run = implementations.integrations(request).pipe(
          Effect.provide(launcher),
          Effect.timeoutOrElse({
            // Codex can take over 45s to list a directory. Installs verify their source first.
            duration:
              request.kind === "install" || (request.kind === "list" && request.directory)
                ? "2 minutes"
                : "45 seconds",
            orElse: () =>
              Effect.fail(
                new EngineRefused({
                  message: `${engineSpec(request.engine).title} took too long to answer. Refresh to see what changed.`,
                }),
              ),
          }),
          Effect.scoped,
        );
        if (request.kind === "list" || request.kind === "logos") return yield* run;
        // A plugin can change in only one window at a time.
        const done = yield* updates.admitted(request.engine, Effect.as(run, true));
        if (!done)
          return yield* new EngineRefused({
            message: `${engineSpec(request.engine).title} is already being set up. Try again when it's finished.`,
          });
        return;
      }
      case "engine-options": {
        const offered = message.held
          ? catalogueOf(message.engine).held
          : yield* readOptions(message.engine, message.chosen ? usedFor("choose") : "listing");
        return offered === undefined ? null : publicOptions(offered, message.engine);
      }
      case "quark-agents-list":
        return yield* quarks.list(message.installation);
      case "quark-agent-report": {
        const { type: _type, owner, ...report } = message;
        // An agent not open now keeps none: main sends it again once it is.
        return yield* quarks
          .report(owner, report)
          .pipe(
            Effect.catch((error) => Effect.logWarning("A quark report waits for its agent", error)),
          );
      }
      case "linked": {
        const { request } = message;
        switch (request.kind) {
          case "start":
            return yield* linked.start(request);
          case "call":
            return yield* linked.call(request);
          case "apply":
            return yield* linked.apply(request);
          case "changes":
            return yield* linked.changes(request);
        }
        return yield* linked.closeDevice(request.device);
      }
      // Everything main addresses to one conversation: that conversation alone takes it.
      case "conversation": {
        const { to, item } = message;
        return yield* Effect.gen(function* () {
          if (to.kind === "quark") return yield* quarks.deliver(to, item);
          if (to.kind === "side" || to.kind === "helper") return yield* own.deliver(to, item);
          const session = yield* matter.chosen();
          return item.kind === "window"
            ? yield* windowRequest(item.request, { conversation: matter, feed: feed })
            : yield* deliver(session, item);
        });
      }
      case "quark-skills":
        return yield* skillsAsked.answer(message.id, message.folders);
      case "tool-reads":
        return yield* readsAsked.answer(message.id, {
          tools: message.tools,
          asking: message.asking,
        });
      case "describe-call":
        return yield* descriptions.answered(message);
      case "quark-agents-close":
        return yield* quarks.closeInstallation(
          message.installation,
          message.cutOff
            ? {
                cutOff: message.cutOff,
                ...(message.stopReason ? { stopReason: message.stopReason } : {}),
              }
            : undefined,
        );
      case "quark-agents-cut-off":
        return yield* Effect.flatMap(continues(), (mode) =>
          quarks.cutOffKeys(message.installation, mode),
        );
      case "quarks-installed": {
        const installed = new Set(message.installations);
        return yield* quarks.collect((installation) => installed.has(installation));
      }
      case "person":
        yield* Ref.set(person, message.person);
        return;
      case "agent-preferences":
        return yield* SubscriptionRef.set(agentPreferences, message.preferences);
      case "tasks-working":
        return yield* SubscriptionRef.set(tasksWorking, message.conversations);
      case "tools-moved":
        return yield* Ref.update(toolsMoved, (moves) => moves + 1);
      case "quit":
        yield* quit(message.reason);
        send({ type: "quit-done" });
        return;
      case "fork":
        return yield* Effect.gen(function* () {
          const parent = yield* parentOf(message.from);
          return yield* quarks.fork(
            message.from,
            parent,
            message.turn,
            message.into,
            message.summary,
          );
        });
      // With the folder it works in, as its parent's was then.
      case "side-open":
        return yield* Effect.gen(function* () {
          const parent = yield* parentOf(message.from);
          return { side: yield* own.side(parent), folder: parent.folder };
        });
      case "side-close":
        return yield* own.closeSide(message.side);
      case "helper-token":
        return yield* helperTokensAsked.answer(message.id, message.token);
      case "copy-asked":
        return yield* copiesAsked.answer(message.id, message.reply);
      case "computer-asked":
        return yield* computersAsked.answer(message.id, message.reply);
      case "linked-paired":
        if (message.id === PAIRED_ASKED) yield* Deferred.succeed(paired, message.devices);
        return;
      default:
        // Every message has a case: one added without one doesn't compile.
        message satisfies never;
    }
  });
  /** Someone signed in to `engine`: its choices are read again and every
   * conversation on it not at work connects again, as whoever signed in
   * (`signedIn`). The sign-in is done whatever becomes of this: a
   * conversation that can't connect shows that itself. */
  const reconnected = (engine: EngineId): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (engine === "claude" || engine === "codex") yield* RcMap.invalidate(connectors, engine);
      // Signing in isn't using it: its choices are listed.
      yield* spawn(catalogueOf(engine).refresh());
      yield* spawn(quarks.onEngine(engine, (session) => session.signedIn()));
      const session = matter.session;
      if (session && (yield* session.view).engine === engine) yield* session.signedIn();
    }).pipe(
      Effect.catch((error) => Effect.logWarning("Reconnecting after a sign-in failed", error)),
    );
  /** An engine's options, the held catalogue first (`heldFirst`). */
  /** An engine's choices as main asks for them: for Matter's window, its
   * pickers and Settings, a quark's agents and `matter_engines`, each of
   * which lists engines, so none makes one download what it needs to be
   * used, but a new conversation's box open on it (`chosen`), which uses
   * it, as `catalogue`, `offered` and a helper's start do. */
  const readOptions = (engine: EngineId, reader: OptionsReader) => {
    const service = engineOf(engine);
    return heldFirst(
      catalogueOf(engine),
      {
        installed: service.installed,
        identify: service.identify,
        behind: spawn(service.checkBehind),
      },
      reader,
    );
  };
  // An install and a sign-in remain independently cancellable; neither holds the request lane.
  /** `fresh`: the person's Check again, which reads the program's version anew. */
  const buildEngine = Effect.fn("Agent.ensureEngine")(function* (engine: EngineId, fresh = false) {
    const installation = yield* implementations.installation(engine, fresh);
    const { program, shown } = installation;
    // Built again when what runs it, or what its row says of it, changed:
    // another version, another program, or none.
    const builtFrom = builtKey(shown, program.by === "none" ? "" : program.path);
    // What a conversation says as it starts, as last looked at (`olderNotice`).
    notices.set(engine, installation.notice);
    if (built.get(engine) === builtFrom) return program;
    yield* updates.forget(engine);
    const previous = engines.ref.current.get(engine);
    if (previous) yield* previous.dispose;
    const oldCatalogue = catalogues.ref.current.get(engine);
    if (oldCatalogue) yield* oldCatalogue.close();
    const spec = engineSpec(engine);
    // By its full path: one found where its installer puts it may be on no PATH.
    const openCommand = program.by === "none" ? undefined : commandRunning(program.path, platform);
    const way = spec.signIn;
    const signIn: SignInWay | undefined =
      way.kind === "command" && program.by !== "none"
        ? {
            acceptsCode: way.acceptsCode,
            ...(way.checks ? { checks: way.checks } : {}),
            start: Effect.flatMap(implementations.signInEnv(engine), (signInEnv) =>
              runEngineCommand({
                binary: program.path,
                args: way.args,
                env: signInEnv,
                owned: (identity) => send({ type: "owned", identity, group: true }),
                released: (identities) => send({ type: "released", identities }),
              }),
            ),
          }
        : undefined;
    const runInstall: Parameters<typeof makeEngine>[0]["install"] = installation.install;
    // Publish the start before reaching the network: an immediate refusal
    // must not hide a person's retry inside the ordinary progress batch.
    const install: typeof runInstall = runInstall
      ? (progress) => emit().pipe(Effect.andThen(runInstall(progress)))
      : undefined;
    const service = yield* makeEngine({
      engine,
      ...installation,
      ...(install ? { install } : {}),
      ...(signIn ? { signIn } : {}),
      ...(openCommand ? { openCommand } : {}),
      identity: driver(engine).pipe(Effect.flatMap((implementation) => implementation.identity)),
      changed: due,
      reconnect: reconnected(engine),
      log: (text) => log.write(`${spec.title}: ${text}`),
    }).pipe(Scope.provide(scope));
    yield* Ref.update(engines, (all) => new Map(all).set(engine, service));
    const catalogue = yield* inHome(
      engineOptions(start.home, engine, installation.version ?? "", {
        // One built while it had no program never reads: the engine built
        // once it has one reads for that program's version.
        installed: () => installation.version !== undefined && service.installed,
        needsSignIn: () => service.view.identity?.signedIn === false,
        signedOut: service.identified({ signedIn: false }),
        ready: Effect.flatMap(
          driver(engine),
          ({ firstUse }) => firstUse?.ready ?? Effect.succeed(true),
        ),
        // A use readies what the engine needs first, unclocked: the read's
        // own deadline starts after.
        prepare: (use) =>
          Effect.flatMap(driver(engine), ({ firstUse }) =>
            (firstUse?.prepare(use) ?? Effect.succeed(true)).pipe(
              Effect.asVoid,
              Effect.mapError((cause) => new FirstUseFailed({ cause })),
            ),
          ),
        probe: () =>
          Effect.gen(function* () {
            const cwd = join(start.home, "agent", engine, "catalogue");
            yield* makeFolder(cwd);
            return yield* probeOptions(yield* driver(engine), {
              folder: cwd,
              mode: spec.readOnlyMode,
            });
          }),
        changed: due,
        log: (text) => log.write(`${spec.title}: ${text}`),
      }),
    ).pipe(Scope.provide(scope));
    yield* Ref.update(catalogues, (all) => new Map(all).set(engine, catalogue));
    due();
    yield* catalogue.load();
    // What it needs before its first use, looked for once it is built, so
    // its one state says whether it is here whatever its catalogue holds.
    if (service.installed)
      yield* spawn(
        Effect.flatMap(driver(engine), ({ firstUse }) => firstUse?.ready ?? Effect.void),
      );
    built.set(engine, builtFrom);
    return program;
  });
  const ensureEngine = (engine: EngineId, fresh = false) =>
    building[engine].withPermit(buildEngine(engine, fresh));
  const releases = yield* makeReleases({
    platform,
    program: (engine) => engineOf(engine).view.program,
    get: fetch,
    changed: due,
  });
  const updates: EngineUpdates = yield* makeUpdates({
    release: (engine) => releases.view(engine),
    program: (engine) =>
      implementations.installation(engine, true).pipe(Effect.map(({ program }) => program)),
    // The row it was pressed in is in view: who is signed in is asked again,
    // as at the end of a sign-in.
    lookAgain: (engine) =>
      ensureEngine(engine, true).pipe(
        Effect.tap((program) => {
          if (program.by !== "person") return Effect.void;
          const catalogue = catalogueOf(engine);
          return spawn(
            engineOf(engine).identify.pipe(
              Effect.andThen(catalogue.refresh()),
              Effect.catch(() => Effect.void),
            ),
          );
        }),
      ),
    run: (path, args, heard, extraEnv) =>
      commandToEnd(
        {
          binary: path,
          args,
          env: extraEnv ? { ...env, ...extraEnv } : env,
          input: "",
          owned: (identity) => send({ type: "owned", identity, group: true }),
          released: (identities) => send({ type: "released", identities }),
        },
        heard,
      ),
    changed: due,
    log: (text) => log.write(text),
  });
  yield* Effect.forEach(ENGINE_IDS, (engine) => ensureEngine(engine), {
    concurrency: 3,
    discard: true,
  });
  yield* releases.start;
  const chosen = yield* inHome(loadEngine(matter.files));
  yield* own.start();
  yield* Ref.set(settings, yield* inHome(loadAgentSettings(start.home)));
  if (chosen) {
    yield* choose(chosen);
    // Matter's agent's helpers still at work carry on, as it does.
    yield* spawn(
      matter.chosen().pipe(
        Effect.flatMap((session) => session.transcript()),
        Effect.flatMap((entries) => helpers.resume({ kind: "matter" }, entries)),
      ),
    );
  }
  // Trees other computers' agents started here carry on, as helpers do,
  // once main has said which of their devices are paired: no other resumes.
  send({ type: "linked-paired", id: PAIRED_ASKED });
  yield* spawn(Effect.flatMap(Deferred.await(paired), linked.resume));
  // Every installed engine's choices, read ahead of a picker: a listing.
  for (const engine of engines.ref.current.keys())
    if (engineOf(engine).installed)
      yield* spawn(
        catalogueOf(engine)
          .read("listing")
          .pipe(Effect.catch(() => Effect.void)),
      );
  yield* Effect.forever(
    Queue.take(changes).pipe(
      Effect.andThen(Effect.sleep(EMIT_MS)),
      Effect.andThen(emit),
      Effect.catchCause((cause) => Effect.logWarning("Publishing agent state failed", cause)),
    ),
  ).pipe(Effect.forkScoped);
  return { handle, quit };
});
export type Agent = Effect.Success<ReturnType<typeof makeAgent>>;

/** The view of what an engine needs before its first use, from its loader:
 * nothing once it is at hand, or before anything asked. */
function firstUseView(now: SdkReadiness | undefined): { firstUse?: FirstUseView } {
  if (now === undefined || now.kind === "ready") return {};
  if (now.kind === "needed") return { firstUse: { state: "needed" } };
  if (now.kind === "downloading") return { firstUse: { state: "downloading", doing: now.doing } };
  return { firstUse: { state: "failed", problem: engineProblem(now.failure) } };
}

/** What an engine was built from: what its row says of its program, and the
 * file that runs it. */
const builtKey = (shown: ProgramView, path: string): string => `${JSON.stringify(shown)}\n${path}`;
