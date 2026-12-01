import type { AgentChange, AgentEntry, AgentSnapshot, ApprovalDecision } from "./agent-entries.ts";
import type { QuestionAnswer, QuestionField } from "./agent-questions.ts";
import type { AgentState } from "./agent-state.ts";
import type { AgentEngine } from "./agents.ts";
import type { Attachment, AttachResult, AttachSource } from "./attachments.ts";
import type { ContextItem } from "./context-items.ts";
import type {
  ConversationAddress,
  ConversationTarget,
  QuarkConversation,
} from "./conversations.ts";
import type { Problem } from "./errors.ts";
import type { GluonRef } from "./gluons.ts";
import type { ScheduleBook, ScheduleDraft } from "./schedules.ts";

/** The most messages Send now names (`AgentState.sendNow`): what the window
 * shows waiting, and what the request takes. */
export const SEND_NOW_MAX = 64;

/** Where a pick of an engine went: the conversation is on it now
 * (`applied`), its running turn holds the move until its end (`queued`), or
 * a later pick replaced it before it took effect (`superseded`). */
export type PickOutcome = "applied" | "queued" | "superseded";

/** Taken, with where an engine's pick went (`switch-engine`), or why not. */
export type AgentControlResult =
  | { ok: true; picked?: PickOutcome }
  | { ok: false; problem: Problem };

/** A file or folder under a conversation's folder, by its path there with `/` between names. */
export type FolderEntry = { path: string; folder: boolean };
/** What `@` found under a conversation's folder for what is typed: the best
 * matches, the folder itself (`root`), and how its system joins names;
 * `tooLarge` when the folder was too large to search through, with what was
 * found before it stopped, if anything. */
export type FolderFound = {
  ok: true;
  root: string;
  separator: "/" | "\\";
  entries: FolderEntry[];
  tooLarge?: true;
};
/** How long the person's reason for a decline may be. */
export const DECLINE_NOTE_MAX = 2_000;
type AgentQuestionReply = { action: "accept"; content: QuestionAnswer } | { action: "decline" };
/** What only the person does in a conversation, Matter's agent's or a quark agent's. */
export type AgentPersonAct =
  /** `note`: the person's reason, with a decline only, which goes back to
   * the agent with it and stays in the journal under the declined step. */
  | { op: "answer"; approval: string; option: string; note?: string }
  | { op: "reply"; question: string; reply: AgentQuestionReply }
  | { op: "set-mode"; mode: string }
  /** The Plan switch: on, the engine's plan mode; off, the mode the
   * conversation had before it, as Implement leaves it. */
  | { op: "plan"; on: boolean }
  /** `access`: how agents work as a read-only agent's confirm named it,
   * which its Implement leaves read-only for; refused once that changed. */
  | { op: "implement"; proposal: string; access?: "own" | "decides" | "asks" }
  | { op: "compact" }
  /** Carry on a cut-off turn once, under its carry-on message ID. */
  | { op: "continue-cut-off"; turn: string }
  /** `call`: the record of the call that started the subagent. */
  | { op: "stop-subagent"; call: string }
  /** `call`: the record of the call that left the command running in the background. */
  | { op: "stop-command"; call: string };
/** A message of the person's Stop gave back, as its box takes it: its words,
 * its quotes, the records of the copies Matter keeps of what it attached,
 * which the box can send again as they are, and its gluons. */
export type TakenBack = {
  text: string;
  context?: readonly ContextItem[];
  attachments?: readonly Attachment[];
  gluons?: readonly GluonRef[];
};
export type TakeBackResult = { ok: true; message: TakenBack } | { ok: false; problem: Problem };
/** What a conversation's window asks, for the person, of the conversation it
 * shows: their message, or to stop, write again, change a control, move it to
 * another engine or reconnect. One to a quark's agent is refused (`AGENT_GONE`)
 * once the agent under its key is another life. The agent is the one its quark
 * opened; the window never opens one. */
export type AgentWindowRequest =
  /** The person's words, with what they attached, quoted and added. */
  | {
      op: "send";
      id: string;
      text: string;
      attachments?: Attachment[];
      context?: ContextItem[];
      gluons?: GluonRef[];
    }
  | { op: "stop" }
  /** Send now: the running turn stops, as Stop stops it, and the person's
   * `messages` that still wait in it (`AgentState.sendNow`, as the person
   * saw them) start the next turn, in their order, the same records. With
   * none waiting any more, it only stops. With no turn running, what a usage
   * limit holds goes now, in its order, to the engine as it is. */
  | { op: "send-now"; messages: string[] }
  | { op: "retry" }
  | { op: "set-option"; option: string; value: string }
  /** Moves the conversation to `engine`, on `model` where given: a starred
   * model of another agent. */
  | { op: "switch-engine"; engine: AgentEngine; model?: string }
  /** The person's "unstick it": the engine's process ends and starts again,
   * on the same conversation when the engine can resume it. */
  | { op: "reconnect" };
export interface AgentApproval {
  id: string;
  /** When it was shown, in milliseconds: the turn waits on the person from then. */
  askedAt: number;
  /** The record of the call it is for, when the engine said. */
  call?: string;
  /** That call's app asks it, about a call of its own. */
  app?: true;
  title: string;
  toolKind?: Extract<AgentEntry, { kind: "tool" }>["toolKind"];
  /** The MCP tool it is for, when it is one. */
  mcp?: Extract<AgentEntry, { kind: "tool" }>["mcp"];
  input?: string;
  diffs?: { path: string; before: string | null; after: string }[];
  /** The conversation's folder, when it asks to reach outside it (`input` names where). */
  outside?: string;
  /** What the call would do, in one line, as its quark's tool describes it:
   * arrives after the approval shows, when it comes at all. */
  described?: string;
  options: { id: string; name: string; kind: ApprovalDecision }[];
  /** Declining is the first choice, and no single key allows it. */
  defaultToNo?: true;
}
/** A new conversation from a finished turn of another (`AgentControlsBridge.fork`):
 * everything up to and including `turn`, through the engine's own fork, the
 * original untouched. `summary`: the engine starts from a compacted summary
 * instead, where the turn's `fork` offers one. */
export interface ForkRequest {
  turn: string;
  summary?: true;
}
/** The new conversation: another of the quark's agents, made by its quark's
 * fork hook (`QuarkDefinition.fork`). */
type ForkResult = { ok: true; conversation: QuarkConversation } | { ok: false; problem: Problem };
/** A side question's own conversation (`AgentControlsBridge.side`). */
type SideResult =
  | { ok: true; conversation: Extract<ConversationAddress, { kind: "side" }> }
  | { ok: false; problem: Problem };
export interface AgentQuestion {
  id: string;
  /** When it was shown, in milliseconds: the turn waits on the person from then. */
  askedAt: number;
  /** An MCP server's own words for its form; the agent's own questions have
   * none: each field carries its question. */
  message?: string;
  fields: QuestionField[];
}
/** What a conversation's agent asks the person now, drawn in that conversation. */
export interface ConversationAsks {
  approvals: AgentApproval[];
  questions: AgentQuestion[];
  /** What its helpers ask, each answered in that helper's conversation,
   * named by its row's words. */
  helpers?: {
    owner: Extract<ConversationAddress, { kind: "helper" }>;
    /** The record of its row in this conversation. */
    call: string;
    name: string;
    approvals: AgentApproval[];
    questions: AgentQuestion[];
  }[];
}
/** What a change tells a window of its agent's state: each part that
 * differs from what every window was told before, `undefined` for one that
 * went. A part it doesn't name stays as it was. */
export type AgentStateNews = {
  readonly [Part in keyof AgentState]?: AgentState[Part] | undefined;
};
/** A part of a conversation's journal, in order: what came from the place
 * `start` of its order on, or from its beginning with none. Of what came before
 * `start` it holds those `older` names, each by its place. */
export interface JournalWindow {
  seq: number;
  /** The agent process's feed that numbers it and its places. */
  feed: string;
  entries: readonly AgentEntry[];
  start?: number;
  older: Readonly<Record<string, number>>;
  /** What came before holds a subagent's row that isn't among them. */
  subagents?: true;
}
/** A conversation's state, and its journal's latest part; `last` is the place
 * of its last entry, after which what is new or moved there comes. */
export type ConversationSnapshot = AgentSnapshot & JournalWindow & { last: number };
/** The last news a window heard, and of which feed. */
export interface HeardTo {
  readonly feed: string;
  readonly seq: number;
}
/** The part before one a window holds. */
export type JournalPage = { ok: true; page: JournalWindow } | { ok: false; problem: Problem };
/** A conversation's news as a window hears it: a change and a reopening name
 * the address of the life they are of, so a window never keeps one life's news
 * in another's journal. What its agent asks comes with each change of its state. */
export type ConversationNews =
  | {
      type: "change";
      address: ConversationAddress;
      change: Omit<AgentChange, "key" | "state"> & {
        state?: AgentStateNews;
        /** The place of each of its entries in the journal's order, and the
         * feed that numbers them and it. */
        places?: Readonly<Record<string, number>>;
        feed: string;
      };
      asks?: ConversationAsks;
    }
  | {
      type: "reopened";
      address: ConversationAddress;
      snapshot: ConversationSnapshot;
      asks: ConversationAsks;
    }
  | { type: "reopen-failed"; conversation: ConversationTarget; problem: Problem };
/** A conversation as a window reads it, with what its agent asks, and the
 * address of the life it is of, which every request of the window names: its
 * journal's latest part, or the change that is all the window missed. */
export type ConversationRead =
  | ({ ok: true; address: ConversationAddress; asks: ConversationAsks } & (
      | { snapshot: ConversationSnapshot; change?: never }
      | {
          snapshot?: never;
          change: Omit<AgentChange, "key"> & HeardTo & { places: Readonly<Record<string, number>> };
        }
    ))
  | { ok: false; problem: Problem };

/** The trusted main-frame bridge used by @matter/ui, never a backend service. */
export interface AgentControlsBridge {
  /** The person's act in the conversation they saw: refused once a quark's
   * agent there is another life of its key. */
  act(owner: ConversationAddress, act: AgentPersonAct): Promise<AgentControlResult>;
  /** The person's message Stop gave back, for the box that asks first: it
   * ends `dropped`, and any other box is refused (`MESSAGE_NOT_RETURNING`),
   * so it goes back once. */
  takeBack(owner: ConversationAddress, message: string): Promise<TakeBackResult>;
  /** One of the person's messages whole, for their box to hold again (Put
   * back): it stays as it is. */
  copyBack(owner: ConversationAddress, message: string): Promise<TakeBackResult>;
  /** A conversation as its window shows it, Matter's agent's and a quark
   * agent's by one way. Which conversation a window asks for is the window's to
   * say, a convention, not a boundary: quark windows run in Matter's own frame. */
  conversation: {
    /** Its journal now, or what came since: reading it changes nothing,
     * whichever life it is. */
    snapshot(conversation: ConversationTarget, since?: HeardTo): Promise<ConversationRead>;
    /** The part of that life's journal before the place `before`. */
    earlier(of: ConversationAddress, before: number): Promise<JournalPage>;
    /** The person's request to the conversation `to` names. */
    request(to: ConversationAddress, request: AgentWindowRequest): Promise<AgentControlResult>;
    /** Every conversation's news; a window keeps its own. */
    news(listener: (news: ConversationNews) => void): () => void;
  };
  /** Every conversation's schedules, which the person sets from its
   * conversation: Matter's agent's and quark agents' alike. */
  schedules: {
    snapshot(): Promise<ScheduleBook>;
    subscribe(listener: (book: ScheduleBook) => void): () => void;
    add(conversation: ConversationAddress, draft: ScheduleDraft): Promise<AgentControlResult>;
    update(id: string, draft: ScheduleDraft): Promise<AgentControlResult>;
    remove(id: string): Promise<AgentControlResult>;
    /** Sends its message once, now, as a run of it, also while it is off,
     * without moving its next run; what it did is its `last`. Refused for
     * Continue at reset (`SCHEDULE_FIXED`) and while runs can't be recorded
     * (`SCHEDULES_UNSAVED`). */
    runNow(id: string): Promise<AgentControlResult>;
    /** Continue at reset: a schedule that sends "continue" once, at the
     * instant the usage limit that failed `turn` resets (its `turn` entry's
     * `cause.resetsAt`), its rule a `reset` one bound to that turn
     * (`ResetRule`). One per turn (`SCHEDULE_EXISTS`); refused
     * (`RESET_UNKNOWN`) without a reset time. `update` refuses it
     * (`SCHEDULE_FIXED`). */
    continueAt(conversation: ConversationAddress, turn: string): Promise<AgentControlResult>;
  };
  /** New chat from here, on a finished turn of a quark's agent whose entry
   * offers it (`fork`). Matter's own conversation isn't forked. */
  fork(owner: QuarkConversation, request: ForkRequest): Promise<ForkResult>;
  /** Side questions: a disposable fork of `owner` from its last finished
   * turn, on the same engine and model, in the engine's read-only mode and
   * with no tools of Matter's. It is drawn and sent to by its own address as
   * any conversation is, and never answers into its parent. Closing it ends
   * its engine and deletes it. */
  side: {
    open(owner: Extract<ConversationAddress, { kind: "matter" | "quark" }>): Promise<SideResult>;
    close(side: Extract<ConversationAddress, { kind: "side" }>): Promise<AgentControlResult>;
  };
  files: {
    /** Opens a file or folder a message's path names, in the person's own
     * app for it: only a path inside the conversation's folder, which main
     * resolves from the address (`FILE_OUTSIDE`). */
    open(owner: ConversationAddress, path: string): Promise<AgentControlResult>;
    /** The files and folders that best fit `query` under the folder the
     * conversation's agent works in, which main resolves from the address:
     * their paths there, with `/` between names, without what its Git
     * repository ignores. A newer find for the same conversation interrupts
     * this one, which answers that it was overtaken. */
    find(
      owner: ConversationAddress,
      query: string,
    ): Promise<FolderFound | { ok: false; problem: Problem }>;
  };
  /** Keeps a copy of a file to send with a message, Matter's agent's or a
   * quark agent's: the record a message carries. */
  attach(source: AttachSource): Promise<AttachResult>;
  /** Writes what the window keeps in its own storage, its drafts among it,
   * to disk now: the browser otherwise writes it seconds or minutes later,
   * and a crash meanwhile loses it. */
  keepDrafts(): Promise<void>;
  /** Opens an attachment's copy, sent or still waiting for its message, or says why it couldn't. */
  openAttachment(attachment: Pick<Attachment, "id" | "name">): Promise<AgentControlResult>;
}
