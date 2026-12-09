import * as Schema from "effect/Schema";
import { DECLINE_NOTE_MAX } from "../sdk/agent-controls.ts";
import {
  AGENT_FAILURE_CAUSES,
  APPROVAL_DECISIONS,
  askedReplySchema,
  type EndedTask,
  turnUsageSchema,
  UNHEARD,
} from "../sdk/agent-entries.ts";
import { type AgentStamp, agentStampSchema } from "../sdk/agent-stamp.ts";
import { AgentEngine } from "../sdk/agents.ts";
import { attachmentsSchema } from "../sdk/attachments-schema.ts";
import { openedWindowSchema, toolCardSchema } from "../sdk/cards-schema.ts";
import { CONTEXT_ITEMS_PER_MESSAGE } from "../sdk/context-items.ts";
import { contextItemSchema } from "../sdk/context-items-schema.ts";
import { helperIdSchema, sideAddressSchema, sideFromSchema } from "../sdk/conversations-schema.ts";
import { ENGINE_SESSION_ID_LIMIT } from "../sdk/engine-session-id.ts";
import { carriedGluonsSchema } from "../sdk/gluons-schema.ts";
import { TOOL_IMAGES_PER_CALL } from "../sdk/images.ts";
import { toolImageSchema } from "../sdk/images-schema.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { toolAppSchema } from "../sdk/mcp-apps-schema.ts";
import { oneLine } from "../sdk/one-line.ts";
import { PAGE_HTML_LIMIT, PAGE_TITLE_MAX } from "../sdk/pages.ts";
import { COMPUTER_NAME_MAX } from "./computer.ts";
import { text } from "./file.ts";

/** Who gave a helper a message of its starter's: the agent at its tree's
 * root, as Matter stamps it, or a helper that started it (Matter's home
 * only: a quark reads it as words). */
export type MessageWriter = AgentStamp | { kind: "helper"; description: string };
const messageWriterSchema = Schema.Union([
  agentStampSchema,
  Schema.Struct({ kind: Schema.Literal("helper"), description: text(1_000) }),
]) satisfies Schema.Codec<MessageWriter>;

/** How long a subagent's description and its latest line may be. */
export const SUBAGENT_LINE_LIMIT = 1_000;

/** How the subagent's work a message tells its starter of ended, or that it
 * asks something, for the person: its call's row reads it in that state,
 * with the answer's first line or the failure's reason. */
const subagentEndedSchema = Schema.Struct({
  state: Schema.Literals(["done", "failed", "stopped", "asks"]),
  /** It answered (`done`), and what it started went on: it wasn't finished. */
  waits: Schema.optional(Schema.Literal(true)),
  line: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(SUBAGENT_LINE_LIMIT))),
});

/** What a tool call does, as the engine reports it. */
const TOOL_KINDS = [
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
] as const;

export const ENTRY_ID_LIMIT = 256;
const id = text(ENTRY_ID_LIMIT);
/** A quark that told the agent something, by its ID and its title then. */
const senderSchema = Schema.Struct({
  id,
  title: text(256),
});
export type Sender = typeof senderSchema.Type;
/** When an entry was first written, in milliseconds. */
const at = Schema.Finite;
/** The engine an entry is from, or a message of Matter's went to: the
 * conversation is one, whichever engine runs. */
const engine = AgentEngine;
/** The tool call of the subagent whose work this is. */
const parent = Schema.optional(id);

/** A task of the agent's whose end Matter reports (`EndedTask`): one that
 * finished keeps the card and gluons its call shows. */
const ended = {
  id,
  owner: Schema.Struct({
    id,
    title: text(256),
  }),
  tool: id,
};
const endedTaskSchema = Schema.Union([
  Schema.Struct({
    ...ended,
    status: Schema.Literal("done"),
    card: Schema.optional(toolCardSchema),
    gluons: Schema.optional(
      Schema.make<Schema.Codec<readonly import("../sdk/gluons.ts").GluonRef[]>>(
        carriedGluonsSchema.ast,
      ),
    ),
  }),
  Schema.Struct({ ...ended, status: Schema.Literal("declined") }),
  Schema.Struct({ ...ended, status: Schema.Literal("cancelled") }),
  Schema.Struct({
    ...ended,
    status: Schema.Literal("failed"),
    reason: Schema.optional(Schema.String),
  }),
]) satisfies Schema.Codec<EndedTask>;

/** A sent message's turn: the one it starts or, `steered`, the running one
 * it went into. */
const sent = { turn: id, steered: Schema.optional(Schema.Literal(true)) };
/** Where a message stands, and what that state alone has. */
const deliverySchema = Schema.Union([
  /** It waits for a turn of its own, which it starts, at its place in the
   * queue's order: it came while no turn could take it in. */
  Schema.Struct({
    state: Schema.Literal("queued"),
    position: Schema.Array(Schema.Int)
      .pipe(Schema.mutable)
      .check(Schema.isMinLength(1))
      .check(Schema.isMaxLength(64)),
  }),
  /** The person's, taken back by Stop before the engine read it (waiting, on
   * its way or unread in the turn Stop ended), until a box of its
   * conversation has it again, which ends it `dropped`. */
  Schema.Struct({ state: Schema.Literal("returning") }),
  /** Never sent: the person's once a box took it back; another's as
   * the message of the very turn Stop ended, caught on its way. */
  Schema.Struct({ state: Schema.Literal("dropped") }),
  /** It never reached a turn, for `reason`, the person's words. */
  Schema.Struct({ state: Schema.Literal("rejected"), reason: Schema.String }),
  /** Never sent: Matter's message whose words a call's answer carried
   * instead (a subagent's wait). Kept by its ID so it is told once; nothing
   * draws it. */
  Schema.Struct({ state: Schema.Literal("carried") }),
  /** On its way to the engine. */
  Schema.Struct({ state: Schema.Literal("sending"), ...sent }),
  /** The engine took it. */
  Schema.Struct({ state: Schema.Literal("accepted"), ...sent }),
  /** The engine ended before saying whether it took it. */
  Schema.Struct({ state: Schema.Literal("unknown"), ...sent }),
]);
export type Delivery = typeof deliverySchema.Type;
/** Where a waiting message stands in the queue. */
export type QueuePlace = Omit<Extract<Delivery, { state: "queued" }>, "state">;

/** A subagent's own life, kept apart from the tool call that started it: a
 * backgrounded one runs on after its call returns and after the turn ends. */
const subagentState = Schema.Literals(["running", "done", "failed", "stopped"]);

/** One record of a conversation, on disk and on the wire alike. A record
 * replaces the earlier one with its id, and the first one fixes its place,
 * but a message entering or leaving the queue moves to the end: it reads
 * where it went, not where it waited (`keepEntry`). */
/** What every turn's end carries, however it ended. */
const turnEnd = {
  kind: Schema.Literal("turn"),
  id,
  at,
  /** Why it failed or what ended it, in the person's words. */
  reason: Schema.optional(Schema.String),
  usage: Schema.optional(turnUsageSchema),
  /** Its engine served it in Fast mode, which costs the account extra. */
  fast: Schema.optional(Schema.Literal(true)),
  engine,
};

// Field order preserves the bytes written by the pre-Effect journal, including
// the page title after its engine.
export const entrySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("user"),
    id,
    at,
    text: Schema.String,
    /** What the person attached, sent after the text. */
    attachments: Schema.optional(attachmentsSchema),
    /** Files, links and quotes it carries, sent after its words in Matter's frame. */
    context: Schema.optional(
      Schema.Array(contextItemSchema)
        .pipe(Schema.mutable)
        .check(Schema.isMinLength(1))
        .check(Schema.isMaxLength(CONTEXT_ITEMS_PER_MESSAGE)),
    ),
    /** Quarks' live items it carries, each with its title then, pointed to in that frame. */
    gluons: Schema.optional(carriedGluonsSchema.check(Schema.isMinLength(1))),
    delivery: deliverySchema,
    /** Typed in another client of the engine's session (Remote Control):
     * with no turn running, it starts the turn the engine begins for it;
     * while one runs, the engine takes it in under an ID no record ends. */
    remote: Schema.optional(Schema.Literal(true)),
    /** Sent for the person by a schedule, at one of its occurrences. */
    schedule: Schema.optional(Schema.Struct({ id, occurrence: id })),
  }),
  /** Matter's own message to its agent: one line saying what happened, and
   * what it brought, sent as data, never as the person's words. */
  Schema.Struct({
    kind: Schema.Literal("matter"),
    id,
    at,
    text: Schema.String,
    data: Schema.optional(Schema.String),
    /** The quark that sent it; absent, it is Matter's own. */
    quark: Schema.optional(senderSchema),
    /** Who wrote what the quark passed on, as Matter stamped that agent;
     * absent, the words are the quark's own. A helper's task and messages
     * name who gave them: the agent or helper that started it. */
    writer: Schema.optional(messageWriterSchema),
    /** Files, links and quotes it carries beside its words, as a person's
     * message does: drawn as theirs, sent after its words in Matter's frame. */
    context: Schema.optional(
      Schema.Array(contextItemSchema)
        .pipe(Schema.mutable)
        .check(Schema.isMinLength(1))
        .check(Schema.isMaxLength(CONTEXT_ITEMS_PER_MESSAGE)),
    ),
    /** Quarks' live items it carries, as a person's message does. */
    gluons: Schema.optional(carriedGluonsSchema.check(Schema.isMinLength(1))),
    /** The task of the agent's whose end it reports, for the person to read. */
    task: Schema.optional(endedTaskSchema),
    /** The subagent's call whose end it tells the agent: that call's row says
     * so to the person, so this draws nothing but `ended`. */
    report: Schema.optional(id),
    /** How that work ended, or that it asks, which reads as the call's row
     * where this message arrived; absent, the message draws nothing. */
    ended: Schema.optional(subagentEndedSchema),
    /** The question asked without waiting whose answer it carries to the
     * agent: that question's `asked` row says so to the person, so this
     * draws nothing. */
    answering: Schema.optional(id),
    delivery: deliverySchema,
    /** Absent while it waits for an engine to take it. */
    engine: Schema.optional(engine),
  }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    id,
    at,
    turn: Schema.NullOr(id),
    parent,
    text: Schema.String,
    engine,
    /** The engine marked it as the turn's answer. */
    final: Schema.optional(Schema.Literal(true)),
  }),
  Schema.Struct({
    kind: Schema.Literal("thought"),
    id,
    at,
    turn: Schema.NullOr(id),
    parent,
    text: Schema.String,
    engine,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    id,
    at,
    turn: Schema.NullOr(id),
    parent,
    title: Schema.String,
    status: Schema.Literals([
      "pending",
      "in_progress",
      "completed",
      "failed",
      "cancelled",
      /** Matter stopped before the call finished; whether it ran is unknown. */
      "interrupted",
      /** The person said no when asked: it never ran. */
      "declined",
    ]),
    toolKind: Schema.optional(Schema.Literals(TOOL_KINDS)),
    /** What the call does, in one line, as its quark's tool described it on
     * the approval the person allowed (`describe`): kept only once the call
     * runs, so a call declined or refused before it ran has none. */
    described: Schema.optional(oneLine(QUARK_LIMITS.describedMax)),
    /** What the engine sent the tool, as it came. */
    input: Schema.optional(Schema.String),
    /** What came back: the text it returned, or the files it edited. */
    output: Schema.optional(Schema.String),
    /** The files it reads or changes. */
    locations: Schema.optional(
      Schema.Array(
        Schema.Struct({
          path: Schema.String,
          line: Schema.optional(Schema.Int),
        }),
      ).pipe(Schema.mutable),
    ),
    /** The edits it made, as the engine reported them: a file's text before
     * (null for a new file) and after, each capped. */
    diffs: Schema.optional(
      Schema.Array(
        Schema.Struct({
          path: Schema.String,
          before: Schema.NullOr(Schema.String),
          after: Schema.String,
        }),
      ).pipe(Schema.mutable),
    ),
    /** How long its input and its result were before capping, in characters. */
    inputChars: Schema.optional(Schema.Int),
    outputChars: Schema.optional(Schema.Int),
    engine,
    /** The subagent this call started. */
    subagent: Schema.optional(
      Schema.Struct({
        /** A helper, on any engine: its own conversation's ID, under
         * this conversation's address, or one working on another computer:
         * its ID there, which this computer made, and that computer by ID
         * and by the name its row shows. Absent for the engine's own. */
        helper: Schema.optional(
          Schema.Union([
            text(64),
            Schema.Struct({
              helper: helperIdSchema,
              on: Schema.Struct({
                id: Schema.String.check(Schema.isUUID()),
                name: text(COMPUTER_NAME_MAX),
                device: Schema.String.check(Schema.isUUID()),
              }),
            }),
          ]),
        ),
        description: Schema.optional(
          Schema.String.check(Schema.isMaxCodePoints(SUBAGENT_LINE_LIMIT)),
        ),
        /** What it runs on, as far as its engine said. */
        runs: Schema.optional(
          Schema.Struct({
            engine,
            model: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(256))),
            effort: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(256))),
            access: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(256))),
            /** A helper's: the access its next turn takes, while its running turn keeps `access`. */
            next: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(256))),
            /** A helper's that works in a copy of its own: its branch. */
            copy: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(256))),
          }),
        ),
        summary: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(SUBAGENT_LINE_LIMIT))),
        state: subagentState,
        /** A helper's: running, its own turn does nothing while what it started goes on. */
        waits: Schema.optional(Schema.Literal(true)),
        /** A helper on another computer: what it waits on the person for there. */
        asks: Schema.optional(Schema.Literals(["approval", "input"])),
        /** A helper on another computer, at work: why that computer isn't heard now. */
        unheard: Schema.optional(Schema.Literals(UNHEARD)),
        /** When its current work began, or its last did once ended: a helper's latest turn,
         * an engine's own subagent's latest run. None where that is its call. */
        startedAt: Schema.optional(Schema.Number),
        endedAt: Schema.optional(Schema.Number),
      }),
    ),
    /** The quark's card drawn under the call, with the call's own input and
     * result, capped, the quark's revision it belongs to and who called. */
    card: Schema.optional(toolCardSchema),
    /** Why a card went without an answer: a call's failure in its own words,
     * or the withdrawal of a helper's approval or question. */
    ended: Schema.optional(Schema.String),
    /** The quark's own items its answer marked, drawn under it by their owner. */
    gluons: Schema.optional(carriedGluonsSchema.check(Schema.isMinLength(1))),
    /** The window the call opened, which the person can open where they are. */
    opened: Schema.optional(openedWindowSchema),
    /** The app the call's MCP server declares for its tool, drawn under it. */
    app: Schema.optional(toolAppSchema),
    /** The MCP server and tool the call is, as the engine named them: who
     * a call belongs to is read from this, never from its title. */
    mcp: Schema.optional(
      Schema.Struct({
        server: Schema.String.check(Schema.isMinCodePoints(1)),
        tool: Schema.String.check(Schema.isMinCodePoints(1)),
      }),
    ),
    /** The pictures it made or returned, drawn under it: copies kept in the
     * conversation's folder (`tool-images.ts`), never their bytes here. */
    images: Schema.optional(
      Schema.Array(toolImageSchema)
        .pipe(Schema.mutable)
        .check(Schema.isMinLength(1))
        .check(Schema.isMaxLength(TOOL_IMAGES_PER_CALL)),
    ),
  }),
  /** What a quark tool's call, or Matter's open of a window, showed where
   * the engine names no call of its own for Matter to show it under: its
   * card, or why the card that drew while it ran went, its gluons and the
   * window it opened, named by the tool's quark and name as a task's line is. One for each of Matter's calls (`cardRowId`), written
   * again as the call shows more. */
  Schema.Struct({
    kind: Schema.Literal("card"),
    id,
    at,
    turn: Schema.NullOr(id),
    owner: senderSchema,
    tool: id,
    card: Schema.optional(toolCardSchema),
    ended: Schema.optional(Schema.String),
    gluons: Schema.optional(carriedGluonsSchema.check(Schema.isMinLength(1))),
    opened: Schema.optional(openedWindowSchema),
    engine,
  }),
  /** The engine's checklist for a turn, replaced whole as it changes. */
  Schema.Struct({
    kind: Schema.Literal("plan"),
    id,
    at,
    turn: id,
    steps: Schema.Array(
      Schema.Struct({
        content: Schema.String,
        status: Schema.Literals(["pending", "in_progress", "completed"]),
      }),
    ).pipe(Schema.mutable),
    engine,
  }),
  /** The plan the engine proposes in plan mode, as Markdown, until the person
   * implements it, refines it, or its turn ends without either. */
  Schema.Struct({
    kind: Schema.Literal("proposal"),
    id,
    at,
    turn: id,
    text: Schema.String,
    state: Schema.Literals(["open", "implemented", "refined", "dropped"]),
    engine,
  }),
  /** Each reading present only when the engine gave it. */
  Schema.Struct({
    kind: Schema.Literal("compaction"),
    id,
    at,
    turn: Schema.NullOr(id),
    state: Schema.Literals(["running", "done", "failed"]),
    trigger: Schema.optional(Schema.Literals(["auto", "manual", "idle"])),
    before: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    after: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    engine,
  }),
  /** Where the conversation moved to another engine. */
  Schema.Struct({ kind: Schema.Literal("switch"), id, at, from: engine, to: engine }),
  /** A page the agent showed, self-contained HTML, capped. */
  Schema.Struct({
    kind: Schema.Literal("page"),
    id,
    at,
    turn: Schema.NullOr(id),
    html: Schema.String.check(Schema.isMaxCodePoints(PAGE_HTML_LIMIT)),
    height: Schema.Int.check(Schema.isGreaterThan(0)),
    engine,
    title: Schema.optional(Schema.String.check(Schema.isMaxCodePoints(PAGE_TITLE_MAX))),
  }),
  Schema.Struct({
    kind: Schema.Literal("note"),
    id,
    at,
    text: Schema.String,
    tone: Schema.Literals(["info", "problem", "divider"]),
  }),
  /** The person's answer to an approval card: the call it gated, by its
   * record's ID when the engine named it, in that call's turn, and the kind
   * of the engine's option they chose. Its own record, so an answer to a call
   * not written yet, or to none, is kept all the same. */
  Schema.Struct({
    kind: Schema.Literal("answer"),
    id,
    at,
    turn: Schema.NullOr(id),
    parent,
    call: Schema.optional(id),
    /** The approval was the app's own, for a call it made. */
    app: Schema.optional(Schema.Literal(true)),
    /** When its card was shown: from then to `at` the turn waited on the
     * person. */
    askedAt: at,
    decision: Schema.Literals(APPROVAL_DECISIONS),
    /** The person's reason for a decline, which went back to the agent. */
    note: Schema.optional(
      Schema.String.check(Schema.isMinCodePoints(1)).check(
        Schema.isMaxCodePoints(DECLINE_NOTE_MAX),
      ),
    ),
    engine,
  }),
  /** A question the agent asked the person and how they answered it, as
   * they read both: under the call that asked when the engine named it, in
   * that call's turn. A secret's answer is never part of it. */
  Schema.Struct({
    kind: Schema.Literal("asked"),
    id,
    at,
    turn: Schema.NullOr(id),
    parent,
    call: Schema.optional(id),
    /** The form's own words, an MCP server's: the agent's own questions have none. */
    message: Schema.optional(Schema.String),
    /** When its card was shown, as an approval's answer says it. */
    askedAt: at,
    reply: askedReplySchema,
    /** Who answered when not the person: the run's caller by its engine, or
     * the agent behind a quark's call as Matter stamped it. Absent means the
     * person answered. */
    answeredBy: Schema.optional(Schema.Union([AgentEngine, agentStampSchema])),
    engine,
  }),
  /** Where a fork starts, at the top of its journal: the conversation and
   * turn it was forked from, and that conversation's title then.
   * `summary`: it starts from a compacted summary of them. */
  Schema.Struct({
    kind: Schema.Literal("fork"),
    id,
    at,
    from: Schema.Struct({
      conversation: Schema.Union([...sideFromSchema.members, sideAddressSchema]),
      turn: id,
      title: Schema.Trim.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(200)),
    }),
    summary: Schema.optional(Schema.Literal(true)),
  }),
  /** A turn started, whoever started it: Matter's message, a message typed
   * in another client, or the engine itself. Its time runs from here to its
   * `turn` record, and a start with no `turn` record was cut off, as a crash
   * leaves it. */
  Schema.Struct({ kind: Schema.Literal("start"), id, at, turn: id, engine }),
  /** A turn's end, written once its `start` was. */
  Schema.Union([
    Schema.Struct({
      ...turnEnd,
      outcome: Schema.Literal("completed"),
      /** Where the engine can cut its session after this turn, by its own
       * identity there (Claude's message, Codex's turn), and how many tokens
       * its context held then: a fork from here starts there. */
      checkpoint: Schema.optional(
        Schema.Struct({
          engine,
          session: text(ENGINE_SESSION_ID_LIMIT),
          at: id,
          context: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
        }),
      ),
      /** It ended at its engine's limit: its reply cut at its length, or declined. */
      limit: Schema.optional(Schema.Literals(["length", "refusal"])),
    }),
    Schema.Struct({
      ...turnEnd,
      outcome: Schema.Literal("cancelled"),
      /** Send now ended it, and the messages it sent start the next turn: not
       * a stop, to whoever hears of its end (a helper's parent). Not shown. */
      sentNow: Schema.optional(Schema.Literal(true)),
    }),
    Schema.Struct({
      ...turnEnd,
      outcome: Schema.Literal("failed"),
      /** What the engine said failed it, when it said: with the plan's usage
       * limit, the instant that resets, when the engine's reading says. */
      cause: Schema.optional(
        Schema.Union([
          Schema.Struct({
            kind: Schema.Literal("usageLimit"),
            resetsAt: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
          }),
          Schema.Struct({
            kind: Schema.Literals(AGENT_FAILURE_CAUSES.filter((cause) => cause !== "usageLimit")),
          }),
        ]),
      ),
    }),
    Schema.Struct({
      ...turnEnd,
      outcome: Schema.Literal("interrupted"),
      /** Matter, or its quark, ended while it ran: it quit, crashed, or
       * restarted for an update or the computer's own. Such a turn carries on
       * once it runs again, as the person chose (`cut-off.ts`). */
      cutOff: Schema.optional(Schema.Literal(true)),
      /** Whether that interruption was a clean stop/restart/update or a crash. */
      cutOffKind: Schema.optional(Schema.Literals(["clean", "crash"])),
    }),
  ]),
]);
export type Entry = typeof entrySchema.Type;
type ToolRecord = Extract<Entry, { kind: "tool" }>;
export type ToolEntry = { -readonly [K in keyof ToolRecord]: ToolRecord[K] };
export type TurnEntry = Extract<Entry, { kind: "turn" }>;
export type CardRowEntry = Extract<Entry, { kind: "card" }>;
export type PlanEntry = Extract<Entry, { kind: "plan" }>;
/** A record that starts a turn: the person's message, or Matter's own. */
export type MessageEntry = Extract<Entry, { kind: "user" | "matter" }>;
/** A message waiting in the queue. */
export type QueuedEntry = MessageEntry & { delivery: Extract<Delivery, { state: "queued" }> };
/** A message on its way to the engine. */
export type SendingEntry = MessageEntry & { delivery: Extract<Delivery, { state: "sending" }> };
/** A message before it is written: what the person typed, or what Matter
 * reports (a task of its agent's that ended), with what it brought as data. */
export type MessageDraft =
  /** Its `id`, once it waited in the queue, is the one its record takes. */
  | {
      kind: "user";
      id?: string;
      text: string;
      attachments?: Extract<Entry, { kind: "user" }>["attachments"];
      context?: Extract<Entry, { kind: "user" }>["context"];
      gluons?: Extract<Entry, { kind: "user" }>["gluons"];
      /** A schedule's run, whose ID it takes. */
      schedule?: { id: string; occurrence: string };
    }
  /** Its `id` is the report's own, so the same report is never written twice;
   * `quark` is the quark that sent it (`Agents.tell`), absent for Matter's own. */
  | ({ kind: "matter" } & MatterReport);
/** Matter's message as main hands it to a conversation: a task of the
 * agent's that ended (`task`), or a quark telling it something. */
export type MatterReport = {
  id: string;
  text: string;
  data?: string;
  quark?: Sender;
  writer?: MessageWriter;
  /** What it carries beside its words, kept apart from them. */
  context?: Extract<Entry, { kind: "user" }>["context"];
  gluons?: Extract<Entry, { kind: "user" }>["gluons"];
  task?: EndedTask;
  report?: string;
  ended?: Extract<Entry, { kind: "matter" }>["ended"];
  answering?: string;
};
/** A page an agent showed (`matter_html_render`), before it is written in its conversation. */
export type PageDraft = Pick<Extract<Entry, { kind: "page" }>, "title" | "html" | "height">;
