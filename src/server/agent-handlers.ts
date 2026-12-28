class ConversationClosed extends matterFailure<ConversationClosed>()("AGENT_GONE", {
  message: "That conversation was closed.",
  guidance: "Send it to another conversation.",
}) {}
/** `file`: the attachment's name, as the person sees it. */
class AttachmentNotFound extends matterFailure<AttachmentNotFound>()("ATTACHMENT_NOT_FOUND", {
  fields: { file: Schema.String },
  unsent: ["file"],
  message: ({ file }) => `${file} is no longer available.`,
}) {}
class AttachmentNotOpened extends matterFailure<AttachmentNotOpened>()("ATTACHMENT_NOT_OPENED", {
  fields: { file: Schema.String, report: Schema.String },
  unsent: ["file"],
  message: ({ file }) => `${file} couldn't be opened.`,
}) {}
// The window's requests of Matter's agent and the conversations it holds.

/** Where a draft goes: Matter's own conversation, or the exact life of a
 * quark's agent it was written for. */
const drafted = (to: Parameters<typeof reachableAt>[0] | undefined) =>
  Effect.gen(function* () {
    const reached = to === undefined ? { kind: "matter" as const } : reachableAt(to);
    if (reached.kind === "matter") return reached;
    const { path: home } = yield* Home;
    const record = yield* loadRecord(home, reached.installation, reached.key);
    if (record?.id !== reached.record) return yield* Effect.fail(new ConversationClosed());
    return reached;
  });

import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { type AppCallAnswer, type AppDocument, PICK_OUTCOMES } from "../agent/protocol.ts";
import {
  type ConnectorList,
  connectorList,
  connectorLogos,
  type IntegrationSource,
} from "../contract/integrations.ts";
import type { Answers } from "../door/dispatch.ts";
import { AppServers } from "../home/app-servers.ts";
import { Home } from "../home/home.ts";
import type { HomeFiles } from "../home/home-files.ts";
import { loadRecord } from "../home/quark-agents.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { reachableAt } from "../quark-host/agent-address.ts";
import { connectorNamed } from "../quark-host/connectors.ts";
import type { Router } from "../quark-host/router.ts";
import type { Tasks } from "../quark-host/tasks.ts";
import type { TakenBack } from "../sdk/agent-controls.ts";
import { agentEngineOptionsSchema } from "../sdk/agent-state.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import {
  type ConversationAddress,
  type ConversationTarget,
  sameConversation,
} from "../sdk/conversations.ts";
import { problemOf } from "../sdk/errors.ts";
import type { ConnectorEngine, ResetRule } from "../sdk/schedules.ts";
import { isThrown } from "../unmoved.ts";
import type { Agent } from "./agent.ts";
import { Attachments } from "./attachments.ts";
import { codexDirectory } from "./codex-directory.ts";
import { connectorIcons } from "./connector-icons.ts";
import { OpenDesk, WindowDesk } from "./desks.ts";
import type { ForksInProgress } from "./forks-in-progress.ts";
import { turnNow } from "./main-requests.ts";
import { AppDocuments, appPage } from "./mcp-apps.ts";
import type { Scheduler } from "./scheduler.ts";
import type { ToldStates } from "./told-states.ts";

class ConnectorsUnreadable extends matterFailure<ConnectorsUnreadable>()("CONNECTORS_UNREADABLE", {
  message: "Matter couldn't read these connectors. Refresh to try again.",
}) {}
class QuarkNotInstalled extends matterFailure<QuarkNotInstalled>()("QUARK_NOT_INSTALLED", {
  message: "This quark isn't installed.",
  guidance: "Open its window again once it is.",
}) {}
class AgentGone extends matterFailure<AgentGone>()("AGENT_GONE", {
  message: "That agent isn't there any more.",
}) {}
class EntryNotFound extends matterFailure<EntryNotFound>()("ENTRY_NOT_FOUND", {
  message: "That step is no longer available.",
}) {}
class ForkUnsupported extends matterFailure<ForkUnsupported>()("FORK_UNSUPPORTED", {
  message: "This quark can't start a new chat from here.",
}) {}

/** A failure as the window reads it: what code not yet an Effect threw, whole. */
const failed = (error: unknown) => ({
  ok: false as const,
  problem: problemOf(isThrown(error) ? error.error : error),
});
/** Done, or why not, as the window reads it: the request never fails. */
const done = <E, R>(work: Effect.Effect<unknown, E, R>) =>
  work.pipe(
    Effect.as({ ok: true as const }),
    Effect.catch((error) => Effect.succeed(failed(error))),
  );
const replied = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  work.pipe(
    Effect.map((value) => ({ ok: true as const, value })),
    Effect.catch((error) => Effect.succeed(failed(error))),
  );

const LOGOS_KEPT_MS = 60 * 60_000;
/** One engine's connectors or plugins, as it answers now. */
const connectorsOf = (agent: Agent["Service"], source: IntegrationSource) =>
  agent
    .integrations({
      kind: "list",
      engine: source.startsWith("codex")
        ? "codex"
        : source.startsWith("claude")
          ? "claude"
          : "antigravity",
      ...(source.includes("-plugins") ? { plugins: true } : {}),
      ...(source.endsWith("-directory") || source.endsWith("-plugins") ? { directory: true } : {}),
    })
    .pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(connectorList)),
      Effect.catchTag("SchemaError", () => Effect.fail(new ConnectorsUnreadable())),
    );

/** Codex's directory as this computer keeps it, for the scope it is made in. */
export const makeCodexDirectory = (agent: Agent["Service"], home: string) =>
  codexDirectory(home, connectorsOf(agent, "codex-directory"));
type CodexDirectory = Effect.Success<ReturnType<typeof makeCodexDirectory>>;

export interface AgentIpc {
  readonly agent: Agent["Service"];
  readonly directory: CodexDirectory;
  readonly forks: ForksInProgress["Service"];
  readonly home: string;
  /** The quarks installed now, as the host's states hold them. */
  readonly quarks: () => readonly InstalledQuark[];
  /** Where a quark's hook keeps a fork, once it names the key (`Router.askFork`). */
  readonly askFork: Router["Service"]["askFork"];
  readonly schedules: Scheduler["Service"];
  /** What every page was told of each conversation's state. */
  readonly toldStates: ToldStates["Service"];
  /** Agents' calls that went on as tasks, which a stopped turn's end. */
  readonly tasks: Tasks["Service"];
}

export function registerAgentIpc(
  answer: Answers<
    AppServers | AppDocuments | HomeFiles | Attachments | OpenDesk | WindowDesk | Home
  >["answer"],
  { agent, directory, forks, home, quarks, askFork, schedules, toldStates, tasks }: AgentIpc,
) {
  /** `stop`, the person's stop of the turn `to` runs now: what that turn
   * put to the person and still waits on them ends with it, as cancelling
   * its task does, writing and running nothing of it. */
  const stopping = <A, E, R>(to: ConversationAddress, stop: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const turn = yield* turnNow(agent, to);
      const stopped = yield* stop;
      if (turn)
        yield* tasks.cancelWaiting(
          (caller, raised) =>
            raised === turn && caller.kind === "agent" && sameConversation(caller.conversation, to),
        );
      return stopped;
    });
  /** `restart`, the person's restart of `to`'s engine: the session that put
   * anything to the person and still waits on them ends, so all of it ends
   * first, as cancelling its tasks does, whatever turn raised it. */
  const restarting = <A, E, R>(to: ConversationAddress, restart: Effect.Effect<A, E, R>) =>
    Effect.andThen(
      tasks.cancelWaiting(
        (caller) => caller.kind === "agent" && sameConversation(caller.conversation, to),
      ),
      restart,
    );
  const icons = connectorIcons((ids) =>
    agent
      .integrations({ kind: "logos", engine: "codex", ids })
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(connectorLogos))),
  );
  /** Each engine's connectors for the logos checks show, read once for all
   * of them and again an hour on: each read starts the engine. */
  const logoLists = new Map<ConnectorEngine, { at: number; list: ConnectorList }>();
  const listing = { claude: Semaphore.makeUnsafe(1), codex: Semaphore.makeUnsafe(1) };
  const logoList = (engine: ConnectorEngine) =>
    listing[engine].withPermit(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const kept = logoLists.get(engine);
        if (kept && now - kept.at < LOGOS_KEPT_MS) return kept.list;
        const list = yield* connectorsOf(agent, engine).pipe(
          Effect.map((read) => icons.list(engine, read)),
          Effect.orElseSucceed((): ConnectorList => ({ items: [] })),
        );
        logoLists.set(engine, { at: now, list });
        return list;
      }),
    );
  answer("matter.integrations.icon", (key) =>
    Effect.gen(function* () {
      const source = connectorNamed(`${key}/any`);
      if (!source) return yield* icons.read(key);
      const { items } = yield* logoList(source.engine);
      const icon = items.find(({ name }) => name === source.connector)?.icon;
      return icon ? yield* icons.read(icon) : null;
    }),
  );
  answer("matter.integrations.list", (source) =>
    Effect.gen(function* () {
      if (source === "codex-directory" || source === "codex-directory-again") {
        const list = yield* directory.list(source === "codex-directory-again");
        return list.signedOut || list.missing ? list : icons.codexDirectory(list);
      }
      const list = yield* connectorsOf(agent, source);
      if (source === "codex") yield* directory.seen(list);
      if (source.startsWith("claude-plugins")) return list;
      const engine = source.startsWith("claude") ? "claude" : "antigravity";
      return icons.list(
        source === "codex" ? "codex" : source.startsWith("codex") ? "codex-plugins" : engine,
        list,
      );
    }),
  );
  answer("matter.integrations.change", (action) => Effect.asVoid(agent.integrations(action)));
  answer("matterAgent.request", (request) => agent.request(request));
  answer("matterAgent.options", (engine, read) =>
    agent.engineOptions(engine, undefined, read?.chosen === true).pipe(
      Effect.flatMap((read) => Schema.decodeUnknownEffect(agentEngineOptionsSchema)(read)),
      Effect.map((options) => ({ ok: true as const, options })),
      Effect.catch((error) => Effect.succeed(failed(error))),
    ),
  );
  answer("matterAgent.view", () => SubscriptionRef.get(agent.view));
  answer("matterAgent.quarkAgents.snapshot", () => SubscriptionRef.get(agent.waiting));
  answer("matterAgent.quarkActivity.snapshot", () => SubscriptionRef.get(agent.activity));
  /** Verifies that a quark conversation's installation is currently installed. */
  const checkQuark = (conversation: ConversationTarget) =>
    conversation.kind === "quark" &&
    !quarks().some((each) => each.installation === conversation.installation)
      ? Effect.fail(new QuarkNotInstalled({}))
      : Effect.void;
  /** The life of `conversation` that a read with `record` is of. */
  const addressOf = (
    conversation: ConversationTarget,
    record: string | undefined,
  ): ConversationAddress =>
    conversation.kind === "quark" ? { ...conversation, record: record ?? "" } : conversation;
  // Reading a quark's agent names its key: whichever life it has, as the window then shows.
  // Trimming and diffing run inside the agent process so window reads don't copy full journals across IPC.
  answer("matterAgent.conversation.snapshot", (conversation, since) =>
    Effect.gen(function* () {
      yield* checkQuark(conversation);
      const readWindow = () =>
        agent.readConversation(conversation, {
          kind: "window",
          ...(since ? { since } : {}),
        });
      const first = yield* readWindow();
      const firstAddress = addressOf(conversation, first.record);
      // Once more when news after it was told while it was on its way.
      const current = toldStates.read(firstAddress, first.seq, first.state);
      const read = current ? first : yield* readWindow();
      const address = current ? firstAddress : addressOf(conversation, read.record);
      if (!current) toldStates.read(address, read.seq, read.state);
      return {
        ok: true as const,
        address,
        asks: read.asks,
        ...(read.change ? { change: read.change } : { snapshot: read.snapshot }),
      };
    }).pipe(Effect.catch((error) => Effect.succeed(failed(error)))),
  );
  // An earlier part names the life the window shows: another's journal is none of it.
  answer("matterAgent.conversation.earlier", (of, before) =>
    Effect.gen(function* () {
      yield* checkQuark(of);
      const { page } = yield* agent.readConversation(of, {
        kind: "earlier",
        before,
        ...(of.kind === "quark" ? { record: of.record } : {}),
      });
      return { ok: true as const, page };
    }).pipe(Effect.catch((error) => Effect.succeed(failed(error)))),
  );
  // Full entries of that life's journal, fetched on demand when trimmed rows expand or Find runs.
  answer("matterAgent.conversation.entries", (of, ids) =>
    Effect.gen(function* () {
      yield* checkQuark(of);
      const { entries } = yield* agent.readConversation(of, {
        kind: "entries",
        ids,
        ...(of.kind === "quark" ? { record: of.record } : {}),
      });
      if (entries.length === 0) return yield* new EntryNotFound({});
      return { ok: true as const, entries };
    }).pipe(Effect.catch((error) => Effect.succeed(failed(error)))),
  );
  // What changes a conversation names the life the window shows, and only that one takes it.
  // An engine's pick says where it went, as Matter's own `choose` does.
  answer("matterAgent.conversation.request", (to, request) =>
    request.op === "stop" || request.op === "send-now"
      ? done(stopping(to, agent.toConversation(to, { kind: "window", request })))
      : request.op === "reconnect"
        ? done(restarting(to, agent.toConversation(to, { kind: "window", request })))
        : request.op === "switch-engine"
          ? agent.toConversation(to, { kind: "window", request }).pipe(
              Effect.map((done) => {
                const picked = PICK_OUTCOMES.find((outcome) => outcome === done);
                return picked ? { ok: true as const, picked } : { ok: true as const };
              }),
              Effect.catch((error) => Effect.succeed(failed(error))),
            )
          : done(agent.toConversation(to, { kind: "window", request })),
  );
  // New chat from here: a quark's agent's fork is kept where its quark's hook says.
  answer("matterAgent.fork", (owner, request) =>
    Effect.gen(function* () {
      // That life of the agent alone, by its record, which names it.
      const recorded = yield* loadRecord(home, owner.installation, owner.key);
      if (recorded?.id !== owner.record) return yield* new AgentGone({});
      const quark = quarks().find((each) => each.installation === owner.installation);
      if (!quark?.manifest.forks) return yield* new ForkUnsupported({});
      // A get of the fork's key waits from the hook's answer to the fork's
      // end: held in the host's callback, in its turn, as the hook names it.
      const held = yield* Deferred.make<(made: boolean) => Effect.Effect<void>>();
      const inTurn = yield* FiberSet.makeRuntime<never>();
      const conversation = yield* Effect.gen(function* () {
        const into = yield* askFork(
          owner.installation,
          { from: owner.key, name: recorded.descriptor.name, summary: request.summary === true },
          (place) =>
            void inTurn(
              Effect.flatMap(forks.hold(owner.installation, place.key), (release) =>
                Deferred.succeed(held, release),
              ),
            ),
        );
        return yield* agent.fork(owner, request.turn, request.summary === true, into);
      }).pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            if (!(yield* Deferred.isDone(held))) return;
            yield* (yield* Deferred.await(held))(exit._tag === "Success");
          }),
        ),
      );
      return { ok: true as const, conversation };
    }).pipe(
      Effect.scoped,
      Effect.catch((error) => Effect.succeed(failed(error))),
    ),
  );
  answer("matterAgent.side.open", (owner) =>
    agent.openSide(owner).pipe(
      Effect.map((side) => ({ ok: true as const, conversation: side })),
      Effect.catch((error) => Effect.succeed(failed(error))),
    ),
  );
  answer("matterAgent.side.close", (side) => done(agent.closeSide(side)));
  // An app opens with its document served for its frame. Its failures reach
  // its frame, and Settings, coded, as the person reads them.
  answer("matterAgent.apps.open", (owner, call) =>
    replied(
      Effect.gen(function* () {
        // The agent process answers an app's document with it.
        const opened = (yield* agent.toConversation(owner, {
          kind: "app",
          request: { op: "document", call },
        })) as AppDocument;
        const page = appPage(opened.resource);
        const document = yield* AppDocuments.use((documents) =>
          documents.add({ owner, app: opened.app }, page),
        );
        return { document, prefersBorder: page.prefersBorder };
      }),
    ),
  );
  // A document's calls go to the server it was bound to, as the
  // conversation's mode lets them; the agent's side refuses them once the
  // engine, its session or the server changed.
  answer("matterAgent.apps.call", (document, name, args) =>
    replied(
      Effect.gen(function* () {
        const { owner, app } = yield* AppDocuments.use((documents) => documents.get(document));
        const servers = yield* AppServers;
        const since = yield* servers.revision;
        // The agent process answers an app's call with what it answered.
        const answered = (yield* agent.toConversation(owner, {
          kind: "app",
          request: {
            op: "call",
            document,
            app,
            name,
            arguments: args,
            unasked: yield* servers.allows(app),
          },
        })) as AppCallAnswer;
        // Always allowed on its card: kept before the app hears back. The
        // call ran, so a failure to keep it is Matter's log's, and the
        // server's next changing call asks again.
        if (answered.unasked)
          yield* servers
            .allow(app, since)
            .pipe(
              Effect.catch((error) =>
                Effect.logError(
                  `Always allow for ${app.server}'s app wasn't kept: ${problemOf(error).message}`,
                ),
              ),
            );
        return answered.result;
      }),
    ),
  );
  answer("matterAgent.act", (owner, act) =>
    done(agent.toConversation(owner, { kind: "act", act })),
  );
  // What the agent process answers a take-back or copy-back with: the words.
  answer("matterAgent.takeBack", (owner, message) =>
    agent.toConversation(owner, { kind: "take-back", message }).pipe(
      Effect.map((taken) => ({ ok: true as const, message: taken as TakenBack })),
      Effect.catch((error) => Effect.succeed(failed(error))),
    ),
  );
  answer("matterAgent.copyBack", (owner, message) =>
    agent.toConversation(owner, { kind: "copy-back", message }).pipe(
      Effect.map((copied) => ({ ok: true as const, message: copied as TakenBack })),
      Effect.catch((error) => Effect.succeed(failed(error))),
    ),
  );
  answer("matterAgent.schedules.snapshot", () => schedules.book);
  answer("matterAgent.schedules.add", (owner, draft) => done(schedules.add(owner, draft)));
  answer("matterAgent.schedules.update", (id, draft) => done(schedules.update(id, draft)));
  answer("matterAgent.schedules.remove", (id) => done(schedules.remove(id)));
  answer("matterAgent.schedules.runNow", (id) => done(schedules.runNow(id)));
  // Continue at reset: the reset time and engine are the conversation's own
  // record of its failed turn, never the window's word.
  answer("matterAgent.schedules.continueAt", (owner, turn) =>
    done(
      Effect.gen(function* () {
        const reset = (yield* agent.toConversation(owner, { kind: "limit", turn })) as Omit<
          ResetRule,
          "kind"
        >;
        yield* schedules.continueAt(owner, reset);
      }),
    ),
  );
  // Where a draft goes: Matter's own conversation, or the life of a quark's
  // agent it was written for, refused once that one is gone.
  answer("matterAgent.draftTarget", drafted);
  // Matter's page keeps its drafts in its own storage, in the default session.
  answer("matterAgent.keepDrafts", () => WindowDesk.use((desk) => desk.keepDrafts));
  answer("matterAgent.attach", ({ name, bytes }) =>
    Attachments.use((attachments) => attachments.attach(name, bytes)),
  );
  answer("matterAgent.openAttachment", ({ id, name }) =>
    Effect.gen(function* () {
      const path = yield* (yield* Attachments).copy(id, name);
      if (!path)
        return {
          ok: false as const,
          problem: problemOf(new AttachmentNotFound({ file: name })),
        };
      const refused = yield* OpenDesk.use((desk) => desk.file(path));
      return refused
        ? {
            ok: false as const,
            problem: problemOf(new AttachmentNotOpened({ file: name, report: refused })),
          }
        : { ok: true as const };
    }),
  );
  answer("matterAgent.apps.close", (document) =>
    AppDocuments.use((documents) => documents.close(document)),
  );
  answer("matterAgent.apps.allowed", () =>
    AppServers.use((servers) => Effect.map(servers.current, (allowed) => [...allowed])),
  );
  // Settings' revoke, coded, as the person reads it.
  answer("matterAgent.apps.revoke", (server) =>
    done(AppServers.use((servers) => servers.revoke(server))),
  );
}
