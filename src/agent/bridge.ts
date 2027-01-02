import { UNDER_WAY } from "../contract/computers.ts";
import type { PageLook } from "../contract/page-document.ts";
import type { AppServer } from "../home/app-servers.ts";
import type { AgentControlsBridge } from "../sdk/agent-controls.ts";
import type { AgentEntry } from "../sdk/agent-entries.ts";
import type { AgentEngineOptions } from "../sdk/agent-state.ts";
import type {
  ConversationAddress,
  OwnConversation,
  QuarkConversation,
} from "../sdk/conversations.ts";
import type { Problem } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";
import type { PageTheme } from "../sdk/pages.ts";
import type { AgentAbout } from "./conversation-news.ts";
import type { EngineId } from "./engines.ts";
import type { AgentReply, AgentRequest, PersonAct } from "./protocol.ts";
import type { AgentView, ApprovalView, ConversationActivity, QuestionView } from "./view.ts";

export type { AgentReply, AgentRequest };

/** What the window hears of the agent process. A null view: it hasn't started.
 * `ended`: it stopped on its own, or couldn't start, with why when it said so
 * in the person's words; the next request starts it again. */
export type AgentEvent =
  | { type: "view"; view: AgentView | null }
  | { type: "ended"; problem?: Problem };

type EntriesRead = { ok: true; entries: readonly AgentEntry[] } | { ok: false; problem: Problem };

/** The window's way to the agent, through main. It lives beside the desktop
 * bridge rather than in it, because the SDK is the quarks' kit and the agent
 * is Matter's own. */
export interface AgentBridge extends AgentControlsBridge {
  conversation: AgentControlsBridge["conversation"] & {
    /** Full entries of that life's journal, by ID, for expanding trimmed rows or Find. */
    entries(of: ConversationAddress, ids: readonly string[]): Promise<EntriesRead>;
  };
  request(request: AgentRequest): Promise<AgentReply>;
  /** The choices `engine` offers (its models, effort and the rest), as its
   * catalogue last read them, or why they can't be read (not downloaded, or
   * needs sign-in, or its read failed). `chosen`: the person uses the
   * engine for a conversation, a new box open on it, which readies what it
   * needs first. */
  options(
    engine: EngineId,
    read?: { readonly chosen?: boolean },
  ): Promise<{ ok: true; options: AgentEngineOptions } | { ok: false; problem: Problem }>;
  /** Hears every change from now on. */
  subscribe(listener: (event: AgentEvent) => void): () => void;
  /** The view as it is now: null while the agent hasn't started. */
  view(): Promise<AgentView | null>;
  /** What quarks' agents ask the person, each named by its quark, name and place. */
  quarkAgents: {
    snapshot(): Promise<AgentWaiting[]>;
    subscribe(listener: (waiting: AgentWaiting[]) => void): () => void;
  };
  /** Quark conversations and their activity, for the mark and its menu. */
  quarkActivity: {
    snapshot(): Promise<QuarkAgentActivity[]>;
    subscribe(listener: (activity: QuarkAgentActivity[]) => void): () => void;
  };
  /** The conversation of the agent at `to`, an address a tool call brought
   * (Matter's agent's without one), in the life it has now: refused with
   * AGENT_GONE once that agent is another life of its key, or gone. */
  draftTarget(to?: string): Promise<Extract<ConversationAddress, { kind: "matter" | "quark" }>>;
  /** The person's act in the conversation they saw: refused once a quark's
   * agent there is another life of its key. */
  act(owner: ConversationAddress, act: PersonAct): Promise<AgentReply>;
  /** An MCP App a call in a conversation showed: its document, served where
   * its frame loads it, and its server's tools, through the conversation's
   * engine, as its mode lets them. */
  apps: {
    /** The app of the call `call` names, in `owner`'s conversation. */
    open(owner: ConversationAddress, call: string): Promise<AppReply<AppOpened>>;
    /** A page an agent showed, on a device: a document of its own under the
     * pages' policy, in the device's own colours, type and corners, with no
     * server to call. */
    show(page: { html: string; theme: PageTheme; look: PageLook }): Promise<AppReply<string>>;
    /** One of its server's tools, for the app of `document`. */
    call(
      document: string,
      name: string,
      args: Record<string, unknown>,
    ): Promise<AppReply<JsonValue>>;
    /** Its frame is gone. */
    close(document: string): Promise<void>;
    /** The servers whose apps change things without asking, and each change of them. */
    allowed(): Promise<AppServer[]>;
    onAllowed(listener: (allowed: AppServer[]) => void): () => void;
    /** The person takes an allow back. */
    revoke(server: AppServer): Promise<AgentReply>;
  };
}

/** What main answers for an app: its answer, or why it has none, coded. */
type AppReply<T> = { ok: true; value: T } | { ok: false; problem: Problem };

/** An app's document, opened for its frame. */
export interface AppOpened {
  /** The document, as main opened it, bound to the engine, its session and
   * the server that served it: the page writes where its frame loads it,
   * under the policy its resource declares (`appDocumentUrl`). */
  document: string;
  prefersBorder: boolean;
}

/** A quark’s conversation; activity is absent at rest. `replaced` once its
 * quark's window shows another where it was: it has no place there. */
export interface QuarkAgentActivity extends AgentAbout {
  owner: QuarkConversation;
  engine: EngineId;
  activity?: ConversationActivity;
  replaced?: true;
}

/** One of a quark's agents with something waiting for the person. */
export interface QuarkAgentWaiting extends AgentAbout {
  owner: QuarkConversation;
  approvals: ApprovalView[];
  questions: QuestionView[];
}
/** What a side question or a helper asks the person, by its address and
 * what the person calls it; `from`, for a helper of a tree another computer
 * started here, that computer's device's name here, which a page on that
 * very device says as "this computer". */
export interface OwnAgentWaiting {
  owner: OwnConversation;
  name: string;
  from?: string;
  approvals: ApprovalView[];
  questions: QuestionView[];
}
/** What a conversation other than Matter's agent's main one asks the person. */
export type AgentWaiting = QuarkAgentWaiting | OwnAgentWaiting;

declare global {
  interface Window {
    matterAgent?: AgentBridge;
  }
}

/** How many of this computer's agents are working now: Matter's agent, its
 * helpers counted as its work, each of the quarks' agents, and each helper
 * working or asking here for another computer's agent (`LinkedView`), which
 * a restart stops too. */
export const workingOf = (
  matter: AgentView | null,
  quarks: readonly Pick<QuarkAgentActivity, "activity">[],
): number =>
  [matter?.session?.activity, ...quarks.map((each) => each.activity)].filter(
    (activity) => activity !== undefined && UNDER_WAY.has(activity.state),
  ).length + (matter?.linked?.length ?? 0);

export const installingProgram = (view: AgentView | null) =>
  !!view &&
  Object.values(view.engines).some(
    (row) => row.update?.state === "running" || row.install.state === "installing",
  );
