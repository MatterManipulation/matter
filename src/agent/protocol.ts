import * as Schema from "effect/Schema";
import type {
  ComputerHelpersAnswer,
  ComputerHelpersAsked,
  ComputerToolAnswer,
  ComputerToolAsked,
} from "../contract/computer-agents.ts";
import { computerHelpersAnswerSchema } from "../contract/computer-agents-schema.ts";
import type { IntegrationRequest } from "../contract/integrations.ts";
import { text } from "../home/file.ts";
import type { ScheduledMessage } from "../home/schedules.ts";
import type { MatterReport, PageDraft } from "../home/transcript.ts";
import type { PickOutcome } from "../sdk/agent-controls.ts";
import {
  type AgentPersonAct,
  type AgentWindowRequest,
  DECLINE_NOTE_MAX,
  type ForkRequest,
  type HeardTo,
  type JournalWindow,
  SEND_NOW_MAX,
} from "../sdk/agent-controls.ts";
import type { AgentEntry } from "../sdk/agent-entries.ts";
import type { QuestionAnswer } from "../sdk/agent-questions.ts";
import { questionAnswerSchema } from "../sdk/agent-questions-schema.ts";
import type { AgentStamp } from "../sdk/agent-stamp.ts";
import {
  type AgentDescriptor,
  AgentEngine,
  type AgentForkPlace,
  agentMessageTextSchema,
} from "../sdk/agents.ts";
import type { Attachment } from "../sdk/attachments.ts";
import { attachmentsSchema } from "../sdk/attachments-schema.ts";
import type { OpenedWindow, ToolCard } from "../sdk/cards.ts";
import type { ContextItem } from "../sdk/context-items.ts";
import { CONTEXT_ITEMS_PER_MESSAGE } from "../sdk/context-items.ts";
import { contextItemSchema } from "../sdk/context-items-schema.ts";
import type {
  ConversationAddress,
  ConversationTarget,
  HelperConversation,
  OwnConversation,
  ParentConversation,
  QuarkConversation,
} from "../sdk/conversations.ts";
import { helperAddressSchema } from "../sdk/conversations-schema.ts";
import type { CopyAsk, CopyOpened, CopyPlan } from "../sdk/copies-schema.ts";
import type { CutOffKind } from "../sdk/cut-off.ts";
import type { Problem } from "../sdk/errors.ts";
import type { GluonRef } from "../sdk/gluons.ts";
import { carriedGluonsSchema } from "../sdk/gluons-schema.ts";
import type { JsonValue } from "../sdk/json.ts";
import type { ServerIdentity } from "../sdk/mcp-apps.ts";
import type { Person } from "../sdk/person.ts";
import type { AgentPreferences } from "../sdk/preferences.ts";
import type { ResetRule } from "../sdk/schedules.ts";
import type { AppResource } from "./drivers/engine.ts";
import { AGENT_ACCESS, type EngineId, UPDATE_MANAGERS } from "./engines.ts";
import type { WindowOrMissed } from "./journal-window.ts";
import type { ProcessIdentity } from "./process-tree.ts";
import type {
  MatterChange,
  QuarkAgentChange,
  QuarkAgentOwner,
  QuarkOrigin,
} from "./quark-sessions.ts";
import { subagentResultSchema } from "./subagents.ts";
import type { AgentView } from "./view.ts";

// Matter-owned requests decode with STRICT at the IPC boundary, including
// question replies and setup requests that previously stripped unknown keys.
const engine = AgentEngine;

/** New chat from here, as the window asks it (`ForkRequest`). */
export const forkRequestSchema = Schema.Struct({
  turn: text(256),
  summary: Schema.optional(Schema.Literal(true)),
}) satisfies Schema.Codec<ForkRequest>;

/** The person's reply to a question card: an answer, by field, or Decline.
 * What each field's answer may be is `answerSchema`'s to check, against the
 * fields asked; this bounds what crosses. */
const questionReplySchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("accept"),
    content: questionAnswerSchema,
  }),
  Schema.Struct({ action: Schema.Literal("decline") }),
]);

/** What Matter's window may ask of its agent and the engines, apart from any
 * conversation: everything but `start` and `quit`, which are main's. Main parses
 * each one at the IPC boundary; this schema is the requests' one definition.
 * What a conversation's own window asks is `windowAgentRequestSchema`. */
export const agentRequestSchema = Schema.Union([
  /** The conversation opened: its transcript, and a connection if there is none. */
  Schema.Struct({ type: Schema.Literal("open") }),
  /** The person's choice of the engine for Matter's agent: their use of it. */
  Schema.Struct({ type: Schema.Literal("choose"), engine }),
  /** The person's Try again on a conversation that didn't start: their use
   * of its engine, so what it needs before its first use downloads again. */
  Schema.Struct({ type: Schema.Literal("try-again") }),
  /** The person's Try again on what an engine needs before its first use,
   * whose download failed (Settings): their use of it, outside any conversation. */
  Schema.Struct({ type: Schema.Literal("ready-engine"), engine }),
  /** Gets its program by its own installer. */
  Schema.Struct({ type: Schema.Literal("install"), engine }),
  Schema.Struct({ type: Schema.Literal("cancel-install"), engine }),
  /** The person's Check again: looks for its program anew, its version read again. */
  Schema.Struct({ type: Schema.Literal("look-again"), engine }),
  Schema.Struct({ type: Schema.Literal("discover-options"), engine }),
  Schema.Struct({ type: Schema.Literal("sign-in"), engine }),
  Schema.Struct({
    type: Schema.Literal("sign-in-code"),
    engine,
    code: text(4_096),
  }),
  Schema.Struct({ type: Schema.Literal("cancel-sign-in"), engine }),
  Schema.Struct({ type: Schema.Literal("check-updates") }),
  /** The program and its update source as offered by this computer. */
  Schema.Struct({
    type: Schema.Literal("update-engine"),
    engine,
    /** The program the row showed, by its path and version: the press runs
     * that one, or none (confirm-then-act). */
    program: Schema.Struct({
      path: text(4_096),
      version: text(256),
      latest: text(256),
      by: Schema.Literals(UPDATE_MANAGERS),
    }),
  }),
  Schema.Struct({ type: Schema.Literal("cancel-update"), engine }),
  /** The person's choice of how agents work, from the first open or Settings. */
  Schema.Struct({
    type: Schema.Literal("set-access"),
    access: Schema.Literals(AGENT_ACCESS),
  }),
  /** The first open ended with the agent ready: Matter asks it, once, to greet
   * the person and offer a first quark, unless they have written to it already. */
  Schema.Struct({ type: Schema.Literal("greet") }),
]);
export type AgentRequest = typeof agentRequestSchema.Type;

/** Where a `choose` went: the conversation is on it now (`applied`), the
 * running turn holds the move until its end (`queued`), or a later pick
 * replaced it before it took effect (`superseded`). */
export const PICK_OUTCOMES = [
  "applied",
  "queued",
  "superseded",
] as const satisfies readonly PickOutcome[];
export type { PickOutcome };

/** Main's answer to a window's request: taken, with where a `choose` went,
 * or why not, with nothing done, so the window keeps what it asked and says why. */
export type AgentReply =
  | { ok: true; picked?: PickOutcome }
  | { ok: false; problem: Problem & { detail?: JsonValue } };

/** The window's requests whose answer waits for what they do: the window
 * shows each one's wait and failure where the person asked. `choose` is
 * answered once the pick is saved and Matter's conversation is on that
 * engine, or held for the running turn's end, or replaced by a later pick
 * (`engineSelection`); or with why not. */
const ANSWERED_REQUESTS = [
  "set-access",
  "greet",
  "discover-options",
  "choose",
  "check-updates",
  "update-engine",
] as const;
export type AnsweredRequest = (typeof ANSWERED_REQUESTS)[number];
export const isAnswered = (request: {
  type: string;
}): request is Extract<AgentRequest, { type: AnsweredRequest }> =>
  (ANSWERED_REQUESTS as readonly string[]).includes(request.type);

/** What main sends the agent process: the window's requests and main's own.
 * Both are Matter's own code, built from this one file, so neither parses the
 * other's messages. */
export type ToAgent =
  | Exclude<AgentRequest, { type: AnsweredRequest }>
  /** Answered under its ID once done, or with why not. */
  | (Extract<AgentRequest, { type: AnsweredRequest }> & { id: string })
  | {
      type: "start";
      home: string;
      /** Matter's MCP endpoint, which outlives quark host restarts, and
       * Matter's agent's own token for it, which tells Matter its agent calls. */
      mcp: { url: string; token: string };
      /** Who the person said they are, which every session here is told. */
      person: Person;
      /** Matter couldn't read the login shell's PATH (`LoginPath.unread`):
       * the PATH it runs with is the app's own. */
      pathUnread?: true;
    }
  /** The person changed what they said about themselves (Settings → You). */
  | { type: "person"; person: Person }
  /** The person changed agent preferences (Settings → Providers or composer context popover). */
  | { type: "agent-preferences"; preferences: AgentPreferences }
  /** The agent conversations that have a live task in Matter (`Tasks.working`). */
  | { type: "tasks-working"; conversations: ConversationAddress[] }
  /** What Matter's endpoint lists of the quarks' tools moved (`listMoves`):
   * a session whose engine keeps its tools lists them again before its next
   * prompt (`DriverSession.relist`). */
  | { type: "tools-moved" }
  /** New chat from here on a quark's agent: answered with the fork's address,
   * kept under the key and name its quark's hook gave (`into`). */
  | {
      type: "fork";
      id: string;
      from: QuarkConversation;
      turn: string;
      summary: boolean;
      into: AgentForkPlace;
    }
  /** A side question on `from`, answered with its address. */
  | { type: "side-open"; id: string; from: ParentConversation }
  | { type: "side-close"; id: string; side: Extract<OwnConversation, { kind: "side" }> }
  /** Matter's own message to its agent: a task of its ended. */
  | ({ type: "matter" } & MatterReport)
  /** A quark's request for one of its agents, which main names by the
   * installation the request came from, never by what the quark says. */
  | { type: "quark-agent"; id: string; owner: QuarkAgentOwner; request: QuarkAgentRequest }
  /** A bounded read of `conversation` (trimmed window, missed delta since
   * `since`, an earlier page, or specific entries by ID), sliced in the agent
   * process so window reads don't copy full journals across Node IPC. */
  | {
      type: "conversation-read";
      id: string;
      conversation: ConversationTarget;
      read: ConversationReadAsk;
    }
  /** The selected engine’s connectors in Settings. */
  | { type: "integrations"; id: string; request: IntegrationRequest }
  /** An engine's choices; with `held`, only the catalogue Matter holds, or
   * none, which starts nothing; with `chosen`, the person uses the engine
   * for a conversation, a new box open on it, which readies what it needs
   * first. */
  | { type: "engine-options"; id: string; engine: EngineId; held?: true; chosen?: true }
  /** The installation's agents, from their records. */
  | { type: "quark-agents-list"; id: string; installation: string }
  /** Matter's own message to one of a quark's agents: a task of its ended. */
  | ({
      type: "quark-agent-report";
      owner: QuarkAgentKey;
      /** The agent's record the address named: another record under the key never gets it. */
      record?: string;
    } & MatterReport)
  /** Something for one conversation alone, answered under `id` once it has
   * it, or with why not: refused (`AGENT_GONE`) once the quark agent `to`
   * names is another life of its key. */
  | { type: "conversation"; id: string; to: ConversationAddress; item: ConversationItem }
  /** What another computer's agents ask of the trees they start here,
   * answered under `id` (`LinkedTrees`). */
  | { type: "linked"; id: string; request: LinkedRequest }
  /** The devices paired here now, as main answers `linked-paired` `id`;
   * none when it can't read them. */
  | { type: "linked-paired"; id: string; devices: readonly string[] | null }
  /** A helper's own token for Matter's endpoint, as main answers
   * `helper-token` `id` (`EndpointAccess.issueHelper`). */
  | { type: "helper-token"; id: string; token: string }
  /** What the person did to computer `computer` in Settings → Connections,
   * for the helpers started there (`ElsewhereCalls.act`): answered under
   * `id` with how many were open there. */
  | {
      type: "computer-helpers";
      id: string;
      computer: string;
      act: "count" | "stop" | "removed" | "off" | "on";
    }
  /** What another computer answered `computer-ask` `id`, or why it didn't:
   * the server's coded failure (`AgentAskFailure`, `src/server/computers.ts`). */
  | {
      type: "computer-asked";
      id: string;
      reply: ComputerReply;
    }
  /** What the quark asked by `copy-ask` `id` answered, or its coded failure. */
  | { type: "copy-asked"; id: string; reply: CopyReply }
  /** The skills folders a session starting now gets, as main answers
   * `quark-skills` `id` from the quarks it runs (`sessionSkills`). */
  | { type: "quark-skills"; id: string; folders: string[] }
  /** The tools of Matter's endpoint that only read (`tools`) and those that
   * ask the person themselves (`asking`), as main answers `tool-reads` `id`
   * from the tools it lists (`readTools`, `askingTools`). */
  | { type: "tool-reads"; id: string; tools: string[]; asking: string[] }
  /** A quark tool's line for a call, as main answers `describe-call` `id`
   * (`describeCall`): none when the tool has none, or its quark is slow,
   * fails or isn't running. */
  | { type: "describe-call"; id: string; line?: string }
  /** The quark stopped: its agents close, their engines ended. `cutOff`:
   * Matter or its quark stopped, updated, restarted, or crashed, so a turn
   * they run carries on once it runs again (`cut-off.ts`). */
  | {
      type: "quark-agents-close";
      id: string;
      installation: string;
      cutOff?: CutOffKind;
      stopReason?: "quit" | "update" | "restart" | "crash";
    }
  /** Which recorded agents of `installation` aren't open yet and have a
   * cut-off turn ready to carry on under the person's preference. */
  | { type: "quark-agents-cut-off"; id: string; installation: string }
  /** The installations of the quarks installed now: every other
   * installation's agents are deleted. */
  | { type: "quarks-installed"; id: string; installations: string[] }
  | {
      type: "generate";
      id: string;
      installation: string;
      title: string;
      request: import("../sdk/quick-answer.ts").QuickAnswerRequest;
    }
  /** Main's request `id`, which it no longer waits for (`isCancellable`). */
  | { type: "cancel"; id: string }
  | { type: "quit"; reason?: "quit" | "update" };

/** Where Claude names its own call on an MCP request: the `tool_use` block's ID. */
const CLAUDE_CALL = "claudecode/toolUseId";

/** The engine's own ID for a call, as its MCP request names it: Claude's
 * `tool_use` block (`CLAUDE_CALL`), or Codex's call item (`callId`, equal to
 * `item/started`'s `item.id`) in its thread (`threadId`). Only that engine's
 * driver joins it, and Codex's only in a thread of its own session. */
export type EngineCall =
  | { engine: "claude"; call: string }
  | { engine: "codex"; call: string; thread: string };

/** The call an MCP request's `_meta` names, where its engine names one:
 * read by each engine's own keys, never by an ID's shape. */
export function engineCallOf(meta: Record<string, unknown> | undefined): EngineCall | undefined {
  const claude = meta?.[CLAUDE_CALL];
  if (typeof claude === "string" && claude) return { engine: "claude", call: claude };
  const { callId, threadId } = meta ?? {};
  if (typeof callId === "string" && callId && typeof threadId === "string" && threadId)
    return { engine: "codex", call: callId, thread: threadId };
  return undefined;
}

/** What a call shows under it: its quark's card, the gluons of its own its
 * answer marked, the window it opened, or any of them together. Each show
 * after an open carries its window. */
export type CallShows =
  | { card: ToolCard; gluons?: GluonRef[]; opened?: OpenedWindow }
  /** Takes away a card that drew while its call ran: the call ended with no
   * answer to draw. `ended` is what its place says then, the failure's own
   * words, where it failed, was declined, cancelled or stopped. */
  | { card: null; ended?: string; gluons?: GluonRef[]; opened?: OpenedWindow }
  | { gluons: GluonRef[]; opened?: OpenedWindow }
  | { opened: OpenedWindow };
/** What main shows under a call of an engine's, under its own ID. Claude and
 * Codex name their call on the request (`call`); a Codex that doesn't names
 * the ID in its call's result, where Matter's endpoint put it. The engine's
 * driver joins the two; where it has no `underCall` (OpenCode, Pi), the
 * conversation draws it as a row of its own. */
export interface UnderCall {
  id: string;
  call?: EngineCall;
  /** The quark tool it is a call of: its quark, and the name Matter serves
   * the tool under, which name the row it has where it sits under no call. */
  owner: { id: string; title: string };
  tool: string;
  /** The conversation's turn the call was made in, as the conversation said
   * when the call started (`turn-now`), however late this arrives; `null`
   * when it had none or couldn't say. */
  turn: string | null;
  shows: CallShows;
}

/** When the usage limit that ended a conversation's turn resets, by its
 * engine's reading, the turn, and the engine it ran on. */
export type ResetLimit = Omit<ResetRule, "kind">;

/** The conversation's turn running now, as it answers `turn-now`: none
 * (`null`) between turns. */
export interface TurnNow {
  turn: string | null;
}

/** A call of Matter's subagent tools by a conversation's agent, the
 * engine's own name for the call where it gives one. Answered with a `SubagentResult`. */
export interface SubagentCall {
  tool: "start" | "send" | "stop" | "answer" | "read" | "wait";
  input: unknown;
  call?: EngineCall;
  /** The other computer a start's `on` named, by its ID and its name now,
   * and the ID it knows this computer by. */
  on?: { id: string; name: string; device: string };
}

/** What main addresses to one conversation. */
export type ConversationItem =
  /** Its agent's call of a subagent tool. */
  | { kind: "subagent"; call: SubagentCall }
  /** What main shows under a call its agent made. */
  | { kind: "under-call"; shown: UnderCall }
  /** Which of its turns runs now, asked as one of its agent's calls starts,
   * so what the call shows later is that turn's (`UnderCall.turn`).
   * Answered with a `TurnNow`. */
  | { kind: "turn-now" }
  /** A page its agent showed (`matter_html_render`). */
  | { kind: "page"; page: PageDraft }
  /** A schedule's run, for its queue as the person's message. */
  | { kind: "schedule-run"; run: ScheduledMessage }
  /** Matter's message to it: a task of its agent's ended. */
  | { kind: "report"; report: MatterReport }
  /** The usage limit that failed its last turn, `turn`, for Continue at
   * reset: answered with when it resets and the engine it ran on. */
  | { kind: "limit"; turn: string }
  /** What an MCP App in it asks of its server, for the person. */
  | { kind: "app"; request: AppRequest }
  /** The person's own act on it: over trusted IPC only. */
  | { kind: "act"; act: PersonAct }
  /** A box takes back the person's message Stop gave back: over trusted IPC only. */
  | { kind: "take-back"; message: string }
  /** A box copies back the person's message, which stays as it is: over trusted IPC only. */
  | { kind: "copy-back"; message: string }
  /** The person's request from the conversation's window. */
  | { kind: "window"; request: AgentWindowRequest };

/** What an MCP App's host asks of the app's server, through the engine of
 * the conversation its call is in: its document, or one of its tools. */
export type AppRequest =
  /** The app of the call `call` names, answered with its document and what
   * it is bound to (`AppDocument`). */
  | { op: "document"; call: string }
  /** Refused once the conversation's engine, its session, or the server
   * differs from the document's (`app`); main says whether the person always
   * allowed its server's apps to change things. Answered with an `AppCallAnswer`. */
  | {
      op: "call";
      /** The document main opened for its frame, whose close withdraws the call's card. */
      document: string;
      app: AppBinding;
      name: string;
      arguments: Record<string, unknown>;
      unasked: boolean;
    }
  /** The document's frame closed: a call of it still waiting on a card is refused. */
  | { op: "close"; document: string };
/** An app's call's result, and whether the person let the server's apps
 * change things without asking from now on, on this call's approval card. */
export interface AppCallAnswer {
  result: JsonValue;
  unasked?: true;
}
/** What an app's document is bound to, and its calls with it: the engine and
 * its session that read it, the server, by name and identity, and the
 * record of the call that showed it, under whose step its approvals sit. */
export interface AppBinding {
  engine: EngineId;
  session: string;
  server: string;
  identity: ServerIdentity;
  call: string;
}
/** An app's document, and what it is bound to. */
export interface AppDocument {
  app: AppBinding;
  resource: AppResource;
}

/** One of a quark's agents, by the installation that runs it and its key. */
export type QuarkAgentKey = Pick<QuarkAgentOwner, "installation" | "key">;

/** A descriptor as its quark gives it: one naming no engine keeps the one it
 * was recorded with, and a new one starts on Matter's own agent's. */
export type AskedDescriptor = Omit<AgentDescriptor, "engine"> & {
  engine?: typeof AgentEngine.Type;
};

/** What a quark may ask of its own agent. */
export type QuarkAgentRequest =
  | { op: "fork"; turn: string; into: { key: string; name?: string; folder?: string } }
  | { op: "get"; descriptor?: AskedDescriptor; token: string }
  /** As a get, answered with where the agent stands alone, never its journal. */
  | { op: "open"; descriptor?: AskedDescriptor; token: string }
  | {
      op: "send";
      message: {
        id: string;
        text: string;
        from: QuarkOrigin;
        context?: ContextItem[];
        gluons?: GluonRef[];
        attachments?: Attachment[];
      };
    }
  | { op: "snapshot" }
  | { op: "stop" }
  | { op: "retry" }
  /** `by`: the agent behind the call the quark answers in, as main stamped it. */
  | { op: "answer-question"; question: string; answers: QuestionAnswer; by: AgentStamp }
  | { op: "set-option"; option: string; value: string }
  | { op: "switch-engine"; engine: EngineId; model?: string }
  | { op: "delete" };

/** What a window asks to read of one conversation without copying its whole
 * journal across the agent-to-server IPC boundary. */
export type ConversationReadAsk =
  | { readonly kind: "window"; readonly since?: HeardTo }
  | { readonly kind: "earlier"; readonly before: number; readonly record?: string }
  | { readonly kind: "entries"; readonly ids: readonly string[]; readonly record?: string };

export type ConversationWindowRead = WindowOrMissed & { readonly record?: string };
export type ConversationEarlierRead = { readonly page: JournalWindow };
export type ConversationEntriesRead = { readonly entries: AgentEntry[] };

/** What a conversation's window asks of the conversation it shows, for the person (`AgentWindowRequest`). */
export const windowAgentRequestSchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("send"),
    id: text(128),
    text: agentMessageTextSchema,
    attachments: Schema.optional(attachmentsSchema),
    context: Schema.optional(
      Schema.Array(contextItemSchema)
        .pipe(Schema.mutable)
        .check(Schema.isMaxLength(CONTEXT_ITEMS_PER_MESSAGE)),
    ),
    gluons: Schema.optional(carriedGluonsSchema),
  }).check(
    Schema.makeFilter(
      (send) =>
        ((send) =>
          send.text.trim() !== "" ||
          (send.attachments?.length ?? 0) > 0 ||
          (send.context?.length ?? 0) > 0 ||
          (send.gluons?.length ?? 0) > 0)(send) ||
        "A message has words, attachments, items or gluons",
    ),
  ),
  Schema.Struct({ op: Schema.Literal("stop") }),
  Schema.Struct({
    op: Schema.Literal("send-now"),
    messages: Schema.Array(text(128))
      .pipe(Schema.mutable)
      .check(Schema.isMinLength(1))
      .check(Schema.isMaxLength(SEND_NOW_MAX)),
  }),
  Schema.Struct({ op: Schema.Literal("retry") }),
  Schema.Struct({
    op: Schema.Literal("set-option"),
    option: text(256),
    value: text(512),
  }),
  Schema.Struct({
    op: Schema.Literal("switch-engine"),
    engine,
    model: Schema.optionalKey(text(512)),
  }),
  Schema.Struct({ op: Schema.Literal("reconnect") }),
]);

/** What only the person does in a conversation, Matter's agent's or a quark
 * agent's (`AgentPersonAct`): answer its agent, change how much it may do
 * unasked, implement its plan, or compact it.
 * Main takes these over trusted IPC alone. */
export const personActSchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("answer"),
    approval: text(256),
    option: text(256),
    note: Schema.optional(
      Schema.Trim.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(DECLINE_NOTE_MAX)),
    ),
  }),
  Schema.Struct({
    op: Schema.Literal("reply"),
    question: text(256),
    reply: questionReplySchema,
  }),
  Schema.Struct({
    op: Schema.Literal("set-mode"),
    mode: text(256),
  }),
  Schema.Struct({ op: Schema.Literal("plan"), on: Schema.Boolean }),
  Schema.Struct({
    op: Schema.Literal("implement"),
    proposal: text(256),
    access: Schema.optional(Schema.Literals(AGENT_ACCESS)),
  }),
  Schema.Struct({ op: Schema.Literal("compact") }),
  Schema.Struct({ op: Schema.Literal("continue-cut-off"), turn: text(512) }),
  Schema.Struct({
    op: Schema.Literal("stop-subagent"),
    call: text(512),
  }),
  Schema.Struct({
    op: Schema.Literal("stop-command"),
    call: text(512),
  }),
]) satisfies Schema.Codec<AgentPersonAct>;
export type PersonAct = typeof personActSchema.Type;

/** A tree tool in the tree `helper` roots; a message with its bound. */
export type TreeAsk = { helper: string; input: unknown } & (
  | { tool: "send"; bound: import("../contract/computer-agents.ts").Bound }
  | { tool: "stop" | "read" | "answer" }
);

/** What another computer's agents ask of the trees they start here, from
 * the device that computer's Matter is here (`LinkedTrees`): a start under
 * X's ID for it, a tree tool in the tree that ID roots, X's follow applied
 * (each open tree it doesn't name closes), what
 * differs from what X took, and every tree of a device closed at its Unpair. */
export type LinkedRequest =
  | {
      kind: "start";
      device: string;
      name: string;
      origin: import("../contract/computer-agents.ts").HelperOrigin;
      input: unknown;
    }
  | ({ kind: "call"; device: string } & TreeAsk)
  | {
      kind: "apply";
      device: string;
      helpers: readonly import("../contract/computer-agents.ts").FollowedHelper[];
    }
  | {
      kind: "changes";
      device: string;
      helpers: readonly import("../contract/computer-agents.ts").FollowedHelper[];
    }
  | { kind: "close-device"; device: string };

/** What each request of `LinkedRequest` is answered with, read at the
 * one edge that receives it (`Agent.linked`): a start's and a tree tool's
 * answer, the helpers a follow or an Unpair closed, what differs. */
export const LINKED_REPLIES = {
  start: subagentResultSchema,
  call: subagentResultSchema,
  apply: Schema.Array(helperAddressSchema),
  changes: computerHelpersAnswerSchema,
  "close-device": Schema.Array(helperAddressSchema),
} as const;
export type LinkedReply<K extends LinkedRequest["kind"]> = (typeof LINKED_REPLIES)[K]["Type"];

/** What the agent process sends main. */
/** One call of a tool on another computer, as an agent here asks it:
 * `build` is the server's to add. */
export type ComputerToolCall = ComputerToolAsked extends infer Each
  ? Each extends ComputerToolAsked
    ? Omit<Each, "build">
    : never
  : never;

/** What the agent process asks of another computer through main: a tool's
 * call, answered within `withinMs`, or a follow of its helpers there. */
/** What main answers a `computer-ask`: the other computer's answer, or the
 * server's coded failure (`AgentAskFailure`, `src/server/computers.ts`). */
export type ComputerReply =
  | { ok: true; answer: ComputerToolAnswer | ComputerHelpersAnswer }
  | { ok: false; problem: Problem };

export type ComputerAsk =
  | { kind: "tool"; call: ComputerToolCall; withinMs: number }
  | { kind: "follow"; truth: Omit<ComputerHelpersAsked, "build"> };

/** What the agent process asks of a quark's `Copies`: a new helper's
 * worktree planned, or one made ready. */
export type CopiesAsk = { op: "plan"; ask: CopyAsk } | { op: "open"; copy: string };
export type CopyReply =
  | { ok: true; answer: CopyPlan | CopyOpened }
  | { ok: false; problem: Problem & { detail?: JsonValue } };

export type FromAgent =
  | { type: "view"; view: AgentView }
  /** A process the agent runs, for main's one registry; `group` ends its whole
   * group. One a quark's agent runs names it, so its quark's stop can end it. */
  | { type: "owned"; identity: ProcessIdentity; group: boolean; owner?: QuarkAgentKey }
  | { type: "released"; identities: ProcessIdentity[] }
  /** A server an engine runs listens at `port` on this computer (`open`), or
   * no longer does: main holds it as Matter's own (`OwnPorts`). */
  | { type: "listening"; port: number; open: boolean }
  /** How a `quark-agent…` request ended: its value, or why not. */
  | {
      type: "quark-agent-done";
      id: string;
      reply:
        | { ok: true; value?: unknown }
        | { ok: false; problem: Problem & { detail?: JsonValue } };
    }
  /** News of one of a quark's agents, for main to pass to its quark. */
  | { type: "quark-agent-change"; change: QuarkAgentChange }
  /** News of Matter's agent's conversation, numbered as a quark agent's is. */
  | { type: "matter-change"; change: MatterChange }
  /** News of one of its side questions, numbered the same way. */
  | { type: "own-change"; conversation: OwnConversation; change: MatterChange }
  /** What another computer follows of the trees `device` started here changed. */
  | { type: "linked-changed"; device: string }
  /** Which devices are paired here, asked once as the agent process starts,
   * before any tree another computer started resumes. */
  | { type: "linked-paired"; id: string }
  /** Matter's message `id` is written in that agent's journal. */
  | { type: "quark-agent-reported"; owner: QuarkAgentKey; id: string }
  /** Matter's message `id` is written in its engine's conversation. */
  | { type: "reported"; id: string }
  /** A line for Matter's agent's log, which main alone writes. */
  | { type: "log"; text: string; detail?: string }
  /** A session is starting: which quarks' skills does it get? Main answers
   * at once, under `id`. */
  | { type: "quark-skills"; id: string }
  /** A helper is opening: its own token for Matter's endpoint. Main answers
   * at once, under `id`. */
  /** `from`: the name its computer's device has here, for a helper of a
   * tree another computer started (`LinkedTrees`). */
  | { type: "helper-token"; id: string; helper: HelperConversation; from?: string }
  /** Ask computer `computer` (an ID of `computers.json`) as this one's
   * device: one call of a tool there, or one follow of the helpers started
   * there. Main answers under `id` once it answers, or fails, apart from the
   * order of the rest. */
  | { type: "computer-ask"; id: string; computer: string; ask: ComputerAsk }
  /** How many helpers this computer's agents have open on each other
   * computer, by its ID, each time it changes: Remove says it. */
  | { type: "helpers-elsewhere"; open: Record<string, number> }
  /** The agent gave up on `computer-ask` `id`: main ends it, unanswered. */
  | { type: "computer-ask-cancel"; id: string }
  /** Ask the quark of `installation` for a worktree of its agent's helper's.
   * Main answers under `id` once the quark does, apart from the order of the rest. */
  | { type: "copy-ask"; id: string; installation: string; ask: CopiesAsk }
  /** The agent gave up on `copy-ask` `id`: main ends it, unanswered. */
  | { type: "copy-ask-cancel"; id: string }
  /** A request for one of Matter's tools came: which of them only read?
   * Main answers at once, under `id`. */
  | { type: "tool-reads"; id: string }
  /** An approval of a call of Matter's tool `tool` is shown: what does the
   * call do, in its quark's words? Main answers under `id` once its quark
   * has, or hasn't in its time, never holding the approval. */
  | { type: "describe-call"; id: string; token: string; tool: string; input?: string }
  /** The plan's usage limit ended a turn of the conversation at `owner`, and
   * nothing took it over: main continues it at the reset (`ResetRule`). */
  | { type: "limited"; owner: ConversationAddress; reset: ResetLimit }
  /** The agent couldn't start, and why, in the person's words: it ends after this. */
  | { type: "failed"; problem: Problem }
  /** A failure nothing caught, and where: it ends after this. */
  | { type: "crashed"; error: string; stack?: string }
  | { type: "quit-done" };

/** What main's request ends as main stops waiting for it: an integration
 * request, a quick answer or a subagent wait whose words nobody would hear.
 * Work given to a conversation goes on. */
export const isCancellable = (message: ToAgent): message is Extract<ToAgent, { id: string }> =>
  message.type === "integrations" ||
  message.type === "generate" ||
  (message.type === "conversation" &&
    message.item.kind === "subagent" &&
    message.item.call.tool === "wait");

/** Window requests share the broker's answered set; other IDs here name
 * protocol requests, never a report or cancellation's own domain ID. */
export function requestId(message: ToAgent): string | undefined {
  if (isAnswered(message)) return message.id;
  switch (message.type) {
    case "conversation-read":
    case "quark-agent":
    case "generate":
    case "integrations":
    case "engine-options":
    case "quark-agents-list":
    case "conversation":
    case "linked":
    case "quark-agents-close":
    case "quark-agents-cut-off":
    case "quarks-installed":
    case "fork":
    case "side-open":
    case "side-close":
    case "computer-helpers":
      return message.id;
    default:
      return undefined;
  }
}
