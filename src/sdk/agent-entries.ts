import * as Schema from "effect/Schema";
import { type AgentState, agentStateSchema } from "./agent-state.ts";
import { TOOL_KIND_TITLES, type ToolKind } from "./agent-tool-kinds.ts";
import { AgentEngine, type AgentKey } from "./agents.ts";
import { ENGINE_SESSION_ID_LIMIT } from "./engine-session-id.ts";
import type { Problem } from "./errors.ts";

// A conversation's entries as its quark and its windows read them: each type is taken from its
// schema. Cards, gluons, attachments and context items carry no limits here: the kept records have
// their own (`../home/transcript-schema.ts`).

/** Why a helper on another computer isn't heard now, which its row says
 * in place of what it does: that computer turned off here, on another
 * version, not reachable, its start unanswered, or a stop or a narrower
 * access of this computer's not there yet. What it waits on there is old
 * meanwhile. */
export const UNHEARD = ["off", "update", "unreachable", "unanswered", "stop", "narrower"] as const;
export type Unheard = (typeof UNHEARD)[number];

/** Whether a cut-off turn ended from a clean stop/update/restart or from a crash. */
export type CutOffKind = "clean" | "crash";

/** How the person answered an approval: the kind of the engine's option they chose. */
export const APPROVAL_DECISIONS = [
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
] as const;

export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/** How the person answered what an agent asked, as they read both: each
 * question, with the titles of what they picked and their own words, neither
 * where they left it empty, or only that they answered where the answer is a
 * secret; or the questions they declined. A form of no fields is answered
 * with no answers: the person accepted it. */
export const askedReplySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("declined"), questions: Schema.Array(Schema.String) }),
  Schema.Struct({
    kind: Schema.Literal("answered"),
    answers: Schema.Array(
      Schema.Union([
        Schema.Struct({
          question: Schema.String,
          chose: Schema.Array(Schema.String),
          said: Schema.optionalKey(Schema.String),
        }),
        Schema.Struct({ question: Schema.String, secret: Schema.Literal(true) }),
      ]),
    ),
  }),
]);
export type AskedReply = typeof askedReplySchema.Type;

/** A turn's tokens, as its engine reported them. */
export const turnUsageSchema = Schema.Struct({
  totalTokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  inputTokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  outputTokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  thoughtTokens: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  cachedReadTokens: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  cachedWriteTokens: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type TurnUsage = typeof turnUsageSchema.Type;

/** What an engine can say failed a turn, in a structured field of its own,
 * as Matter names it: its service overloaded, the account's usage limit
 * reached, too many requests for now (a rate limit, which passes in a while),
 * a conversation too long for its context, which compacting it frees, a
 * sign-in it no longer takes, or its tools refused whole for one tool's input
 * it can't read. A failure that states none reads as the model's,
 * as the engine ending or as the engine not finishing, as its end says
 * (`TurnEnd`, `src/agent/engine-failures.ts`). */
export const AGENT_FAILURE_CAUSES = [
  "overloaded",
  "usageLimit",
  "rateLimited",
  "contextFull",
  "signedOut",
  "modelUnreachable",
  "toolsRefused",
] as const;

export type AgentFailureCause = (typeof AGENT_FAILURE_CAUSES)[number];

const gluonSchema = Schema.Struct({
  quark: Schema.Struct({
    id: Schema.String,
    installation: Schema.String,
    title: Schema.String,
  }),
  kind: Schema.String,
  id: Schema.String,
  title: Schema.String,
});

/** An answer's author, stable across entries. */
export const AgentAuthor = Schema.Struct({ id: Schema.String, name: Schema.String });
export type AgentAuthor = typeof AgentAuthor.Type;

const quarkLabelSchema = Schema.Struct({ id: Schema.String, title: Schema.String });

const cardFields = {
  quark: quarkLabelSchema,
  view: Schema.String,
  title: Schema.optionalKey(Schema.String),
  revision: Schema.String,
  caller: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("own-agent"), key: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("matter-agent"), address: Schema.String }),
    Schema.Struct({
      kind: Schema.Literal("agent"),
      address: Schema.String,
      quark: quarkLabelSchema,
      name: Schema.String,
      place: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({ kind: Schema.Literal("outside"), session: Schema.String }),
  ]),
  call: Schema.String,
};

const cardSchema = Schema.Union([
  Schema.Struct({
    ...cardFields,
    phase: Schema.Literal("running"),
    data: Schema.optionalKey(Schema.Struct({ input: Schema.Json })),
  }),
  Schema.Struct({
    ...cardFields,
    phase: Schema.optionalKey(Schema.Never),
    data: Schema.optionalKey(Schema.Struct({ input: Schema.Json, result: Schema.Json })),
  }),
]);

const openedSchema = Schema.Struct({
  quark: quarkLabelSchema,
  computer: Schema.optionalKey(Schema.String),
  at: Schema.optionalKey(Schema.Struct({ view: Schema.String, params: Schema.Json })),
});

/** Where a message stands, and what that state alone has. */
export const AgentDelivery = Schema.Union([
  /** It waits for a turn of its own, which it starts, at its place in the
   * queue (whole numbers compared one by one, a shorter place first where
   * one runs out): it came while no turn could take it in. */
  Schema.Struct({
    state: Schema.Literal("queued"),
    position: Schema.Array(Schema.Finite),
  }),
  /** The person's, taken back by Stop before the engine read it (waiting, on
   * its way or unread in the turn Stop ended), until a box of its
   * conversation has it again, which ends it `dropped`. */
  Schema.Struct({ state: Schema.Literal("returning") }),
  /** Never sent: the person's once a box took it back; another's as
   * the message of the very turn Stop ended, caught on its way. */
  Schema.Struct({ state: Schema.Literal("dropped") }),
  /** It never reached a turn, for `reason` when it was said, in the
   * person's words; what the engine said is Matter's log's. */
  Schema.Struct({
    state: Schema.Literal("rejected"),
    reason: Schema.optionalKey(Schema.String),
  }),
  /** Sent: on its way, taken by the engine, or `unknown` when the engine
   * ended before saying. `turn` is the turn it started or, `steered`, the
   * running one it went into; a message its quark keeps names none. */
  Schema.Struct({
    state: Schema.Literals(["sending", "accepted", "unknown"]),
    turn: Schema.optionalKey(Schema.String),
    steered: Schema.optionalKey(Schema.Literal(true)),
  }),
]);
export type AgentDelivery = typeof AgentDelivery.Type;

const taskFields = { id: Schema.String, owner: quarkLabelSchema, tool: Schema.String };

/** A task of an agent's that ended, as Matter's message about it says: the
 * task, whose tool it ran (a quark's, or Matter's), by ID and title then, the
 * tool as Matter's endpoint names it, and how it ended, with why when it
 * failed and the call said. One that finished keeps the card and gluons its
 * call shows, as a call answered at once keeps them on its record. */
export const EndedTask = Schema.Union([
  Schema.Struct({
    ...taskFields,
    status: Schema.Literal("done"),
    card: Schema.optionalKey(cardSchema),
    gluons: Schema.optionalKey(Schema.Array(gluonSchema)),
  }),
  Schema.Struct({ ...taskFields, status: Schema.Literal("declined") }),
  Schema.Struct({ ...taskFields, status: Schema.Literal("cancelled") }),
  Schema.Struct({
    ...taskFields,
    status: Schema.Literal("failed"),
    reason: Schema.optionalKey(Schema.String),
  }),
]);
export type EndedTask = typeof EndedTask.Type;

const messageSchema = Schema.Struct({
  kind: Schema.Literal("message"),
  id: Schema.String,
  at: Schema.Finite,
  from: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("person") }),
    Schema.Struct({
      kind: Schema.Literal("agent"),
      name: Schema.String,
      id: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({ kind: Schema.Literal("quark") }),
    Schema.Struct({ kind: Schema.Literal("matter") }),
  ]),
  text: Schema.String,
  delivery: AgentDelivery,
  to: Schema.optionalKey(AgentAuthor),
  attachments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        title: Schema.optionalKey(Schema.String),
        previewUrl: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  context: Schema.optionalKey(
    Schema.Array(
      Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("file"),
          path: Schema.String,
          title: Schema.optionalKey(Schema.String),
          folder: Schema.optionalKey(Schema.Literal(true)),
        }),
        Schema.Struct({
          kind: Schema.Literal("link"),
          url: Schema.String,
          title: Schema.optionalKey(Schema.String),
        }),
        Schema.Struct({
          kind: Schema.Literal("text"),
          title: Schema.String,
          text: Schema.String,
          source: Schema.optionalKey(Schema.String),
        }),
      ]),
    ),
  ),
  gluons: Schema.optionalKey(Schema.Array(gluonSchema)),
  /** A quark's recorded identity, when it sent the message. */
  quark: Schema.optionalKey(quarkLabelSchema),
  /** Who wrote what the quark passed on, in Matter's words (`agentWords`);
   * absent, the words are the quark's own. */
  writer: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(Schema.String),
  /** Typed by the person in another client of the engine's session
   * (Remote Control), not sent through Matter: with no turn running, it
   * starts the turn the engine begins for it. */
  remote: Schema.optionalKey(Schema.Literal(true)),
  /** Sent for the person by one of the conversation's schedules. */
  schedule: Schema.optionalKey(Schema.Struct({ id: Schema.String, occurrence: Schema.String })),
  /** Matter's report of a task of the agent's that ended. */
  task: Schema.optionalKey(EndedTask),
  /** The subagent's call whose end it tells the agent, which that call's
   * row says to the person: it draws nothing of its own but `ended`. */
  report: Schema.optionalKey(Schema.String),
  /** How that subagent's work ended, or that it asks the person something
   * (a question its agent may answer), as the call's row reads it where
   * this message arrived: that state, and its quiet line, the answer's
   * first line or the failure's reason. `waits`, with `done`: it answered
   * and what it started went on, so it wasn't finished. Absent, the
   * message draws nothing. */
  ended: Schema.optionalKey(
    Schema.Struct({
      state: Schema.Literals(["done", "failed", "stopped", "asks"]),
      waits: Schema.optionalKey(Schema.Literal(true)),
      line: Schema.optionalKey(Schema.String),
    }),
  ),
});

const replySchema = Schema.Struct({
  kind: Schema.Literal("reply"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.Union([Schema.Null, Schema.String]),
  text: Schema.String,
  agent: Schema.optionalKey(AgentAuthor),
  /** The tool call of the subagent that wrote it. */
  parent: Schema.optionalKey(Schema.String),
  /** The engine marked it as the turn's answer. */
  final: Schema.optionalKey(Schema.Literal(true)),
});

/** The agent's thinking, as its engine summarizes it. */
const thoughtSchema = Schema.Struct({
  kind: Schema.Literal("thought"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.Union([Schema.Null, Schema.String]),
  text: Schema.String,
  agent: Schema.optionalKey(AgentAuthor),
  parent: Schema.optionalKey(Schema.String),
});

/** A helper working on another computer, as the row that started it keeps
 * it: its ID there, which this computer made (`helper`), and that computer,
 * by its ID and by the name the row shows (`on`). */
export const HelperElsewhere = Schema.Struct({
  helper: Schema.String,
  /** `device`: the ID that computer knows this one by, which its address
   * for the helper's conversation there takes. */
  on: Schema.Struct({ id: Schema.String, name: Schema.String, device: Schema.String }),
});
export type HelperElsewhere = typeof HelperElsewhere.Type;

/** A row's helper when it works on this computer: its ID; none for one on
 * another computer, or for the engine's own subagent. */
export const helperHere = (helper: string | HelperElsewhere | undefined): string | undefined =>
  typeof helper === "string" ? helper : undefined;

const toolSchema = Schema.Struct({
  kind: Schema.Literal("tool"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.Union([Schema.Null, Schema.String]),
  title: Schema.String,
  agent: Schema.optionalKey(AgentAuthor),
  toolKind: Schema.optionalKey(Schema.Literals(Object.keys(TOOL_KIND_TITLES) as ToolKind[])),
  /** What the call does, as its quark's tool described it on the approval
   * the person allowed (`describe`): only once the call runs. */
  described: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.String),
  output: Schema.optionalKey(Schema.String),
  locations: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        line: Schema.optionalKey(Schema.Finite),
      }),
    ),
  ),
  diffs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        before: Schema.Union([Schema.Null, Schema.String]),
        after: Schema.String,
      }),
    ),
  ),
  inputChars: Schema.optionalKey(Schema.Finite),
  outputChars: Schema.optionalKey(Schema.Finite),
  /** `declined`: the person said no when asked, so it never ran. */
  status: Schema.Literals([
    "pending",
    "failed",
    "declined",
    "cancelled",
    "in_progress",
    "completed",
    "interrupted",
  ]),
  parent: Schema.optionalKey(Schema.String),
  /** The subagent this call started, and its own life, which can outlast the call. */
  subagent: Schema.optionalKey(
    Schema.Struct({
      /** A helper, on any engine: its own conversation's ID, under this
       * conversation's address (`kind: "helper"`), or one on another
       * computer (`HelperElsewhere`). Absent for the engine's own. */
      helper: Schema.optionalKey(Schema.Union([Schema.String, HelperElsewhere])),
      description: Schema.optionalKey(Schema.String),
      /** What it runs on, by its engine's names: its model and effort only
       * as its engine reported them, and for one Matter started on another
       * engine the access it runs in, in the person's words. */
      runs: Schema.optionalKey(
        Schema.Struct({
          engine: AgentEngine,
          model: Schema.optionalKey(Schema.String),
          effort: Schema.optionalKey(Schema.String),
          access: Schema.optionalKey(Schema.String),
          /** A helper's: the access its next turn takes, while its running turn keeps `access`. */
          next: Schema.optionalKey(Schema.String),
          /** A helper's that works in a copy of its own: its branch. */
          copy: Schema.optionalKey(Schema.String),
        }),
      ),
      summary: Schema.optionalKey(Schema.String),
      state: Schema.Literals(["failed", "stopped", "done", "running"]),
      /** A helper's: running, its own turn does nothing while what it started goes on. */
      waits: Schema.optionalKey(Schema.Literal(true)),
      /** A helper on another computer: what it waits on the person for
       * there, as that computer last said. */
      asks: Schema.optionalKey(Schema.Literals(["approval", "input"])),
      /** A helper on another computer, at work: why that computer isn't heard now. */
      unheard: Schema.optionalKey(Schema.Literals(UNHEARD)),
      /** When its current work began, or its last did once ended: a helper's latest turn,
       * an engine's own subagent's latest run. None where that is its call. */
      startedAt: Schema.optionalKey(Schema.Finite),
      /** When its end was recorded. Older records have no completion time. */
      endedAt: Schema.optionalKey(Schema.Finite),
    }),
  ),
  /** The quark's card drawn under the call. */
  card: Schema.optionalKey(cardSchema),
  /** In place of a card that drew while the call ran, once the call
   * ended with no answer to draw: why, in the failure's own words. */
  ended: Schema.optionalKey(Schema.String),
  /** The quark's own items its answer marked, drawn under the call. */
  gluons: Schema.optionalKey(Schema.Array(gluonSchema)),
  /** The window the call opened, which the person can open where they are. */
  opened: Schema.optionalKey(openedSchema),
  /** The app the call's MCP server declares for its tool, drawn under it. */
  app: Schema.optionalKey(
    Schema.Struct({
      server: Schema.String,
      digest: Schema.String,
      resource: Schema.String,
      session: Schema.String.check(Schema.isMaxCodePoints(ENGINE_SESSION_ID_LIMIT)),
      result: Schema.optionalKey(
        Schema.Union([
          Schema.Null,
          Schema.String,
          Schema.Finite,
          Schema.Literal(false),
          Schema.Literal(true),
          Schema.Array(Schema.Json),
          Schema.Record(Schema.String, Schema.Json),
        ]),
      ),
    }),
  ),
  /** The MCP server and tool the call is, as the engine named them. */
  mcp: Schema.optionalKey(Schema.Struct({ server: Schema.String, tool: Schema.String })),
  /** The pictures it made or returned, drawn under it from the copies
   * Matter keeps with the conversation. */
  images: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        type: Schema.Literals(["image/png", "image/jpeg", "image/gif", "image/webp"]),
        made: Schema.optionalKey(Schema.Literal(true)),
      }),
    ),
  ),
});

const planSchema = Schema.Struct({
  kind: Schema.Literal("plan"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.String,
  agent: Schema.optionalKey(AgentAuthor),
  steps: Schema.Array(
    Schema.Struct({
      content: Schema.String,
      status: Schema.Literals(["pending", "in_progress", "completed"]),
    }),
  ),
});

const noteSchema = Schema.Struct({
  kind: Schema.Literal("note"),
  id: Schema.String,
  at: Schema.Finite,
  text: Schema.String,
  tone: Schema.Literals(["info", "problem", "divider"]),
  agent: Schema.optionalKey(AgentAuthor),
  turn: Schema.optionalKey(Schema.Union([Schema.Null, Schema.String])),
});

/** The person's answer to an approval: the call it gated, by its entry's
 * ID when the engine named it, and the kind of option they chose. */
const answerSchema = Schema.Struct({
  kind: Schema.Literal("answer"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.Union([Schema.Null, Schema.String]),
  parent: Schema.optionalKey(Schema.String),
  call: Schema.optionalKey(Schema.String),
  /** The approval was an app's own, for a call it made. */
  app: Schema.optionalKey(Schema.Literal(true)),
  /** When its card was shown: the turn waited on the person from then to `at`. */
  askedAt: Schema.optionalKey(Schema.Finite),
  decision: Schema.Literals(APPROVAL_DECISIONS),
  /** The person's reason for a decline, which went back to the agent. */
  note: Schema.optionalKey(Schema.String),
  agent: Schema.optionalKey(AgentAuthor),
});

/** A question the agent asked the person and how they answered it: under
 * the call that asked, by its entry's ID, when the engine named it. */
const askedSchema = Schema.Struct({
  kind: Schema.Literal("asked"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.Union([Schema.Null, Schema.String]),
  parent: Schema.optionalKey(Schema.String),
  call: Schema.optionalKey(Schema.String),
  /** The form's own words, when it has them: an MCP server's. */
  message: Schema.optionalKey(Schema.String),
  /** When its card was shown: the turn waited on the person from then to `at`. */
  askedAt: Schema.optionalKey(Schema.Finite),
  reply: askedReplySchema,
  /** Who answered, in Matter's words: the helper caller's engine title or
   * the agent a quark answered as. Absent for the person. */
  answeredBy: Schema.optionalKey(Schema.String),
  agent: Schema.optionalKey(AgentAuthor),
});

/** The plan the agent proposes in plan mode, as Markdown. */
const proposalSchema = Schema.Struct({
  kind: Schema.Literal("proposal"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.String,
  text: Schema.String,
  state: Schema.Literals(["dropped", "open", "implemented", "refined"]),
  agent: Schema.optionalKey(AgentAuthor),
});

/** Where the context was compacted; each count only when the engine gave it. */
const compactionSchema = Schema.Struct({
  kind: Schema.Literal("compaction"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.Union([Schema.Null, Schema.String]),
  state: Schema.Literals(["failed", "done", "running"]),
  trigger: Schema.optionalKey(Schema.Literals(["auto", "manual", "idle"])),
  before: Schema.optionalKey(Schema.Finite),
  after: Schema.optionalKey(Schema.Finite),
  agent: Schema.optionalKey(AgentAuthor),
});

/** Where the conversation moved to another engine. */
const switchSchema = Schema.Struct({
  kind: Schema.Literal("switch"),
  id: Schema.String,
  at: Schema.Finite,
  from: AgentAuthor,
  to: AgentAuthor,
});

/** A page the agent showed: self-contained HTML, drawn sandboxed. */
const pageSchema = Schema.Struct({
  kind: Schema.Literal("page"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.Union([Schema.Null, Schema.String]),
  title: Schema.optionalKey(Schema.String),
  html: Schema.String,
  height: Schema.Finite,
  agent: Schema.optionalKey(AgentAuthor),
});

/** What a quark tool's call showed where its engine names no call for
 * Matter to show it under: a row of its own, named by the tool's quark
 * (`owner`) and the name Matter serves the tool under, with its card, or
 * why a card that drew while the call ran went (`ended`), and its gluons. */
const cardRowSchema = Schema.Struct({
  kind: Schema.Literal("card"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.Union([Schema.Null, Schema.String]),
  owner: quarkLabelSchema,
  tool: Schema.String,
  card: Schema.optionalKey(cardSchema),
  ended: Schema.optionalKey(Schema.String),
  gluons: Schema.optionalKey(Schema.Array(gluonSchema)),
  opened: Schema.optionalKey(openedSchema),
  agent: Schema.optionalKey(AgentAuthor),
});

/** A turn started, whoever started it: a message, or the engine itself
 * (answering work that finished in the background). Its time runs from
 * here to its `turn` entry. */
const startSchema = Schema.Struct({
  kind: Schema.Literal("start"),
  id: Schema.String,
  at: Schema.Finite,
  turn: Schema.String,
  agent: Schema.optionalKey(AgentAuthor),
});

const usageSchema = Schema.Struct({
  totalTokens: Schema.Finite,
  inputTokens: Schema.Finite,
  outputTokens: Schema.Finite,
  thoughtTokens: Schema.optionalKey(Schema.Finite),
  cachedReadTokens: Schema.optionalKey(Schema.Finite),
  cachedWriteTokens: Schema.optionalKey(Schema.Finite),
});

const turnFields = {
  kind: Schema.Literal("turn"),
  id: Schema.String,
  at: Schema.Finite,
  agent: Schema.optionalKey(AgentAuthor),
  /** Why it failed, or what ended it while it ran (`interrupted`), such
   * as its quark stopping, in the person's words. */
  reason: Schema.optionalKey(Schema.String),
  /** Its tokens, when its engine reported them. */
  usage: Schema.optionalKey(usageSchema),
  /** Its engine served it in Fast mode, which costs the account extra. */
  fast: Schema.optionalKey(Schema.Literal(true)),
};

/** A turn's failure by its cause: the plan's usage limit with `resetsAt`, the
 * instant (milliseconds) it resets, when the engine said that too (Continue
 * at reset). */
export const AgentFailure = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("usageLimit"),
    resetsAt: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    kind: Schema.Literals(AGENT_FAILURE_CAUSES.filter((cause) => cause !== "usageLimit")),
  }),
]);
export type AgentFailure = typeof AgentFailure.Type;

/** Where a fork starts: the conversation and turn it came from, and its
 * title then. `summary`: it started from a compacted summary. */
const forkSchema = Schema.Struct({
  kind: Schema.Literal("fork"),
  id: Schema.String,
  at: Schema.Finite,
  from: Schema.Struct({
    /** Never a helper's: New chat from here is on Matter's agent's
     * conversation or a quark's agent's. */
    conversation: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("matter") }),
      Schema.Struct({ kind: Schema.Literal("side"), side: Schema.String }),
      Schema.Struct({
        kind: Schema.Literal("quark"),
        installation: Schema.String,
        key: Schema.String,
        record: Schema.String,
      }),
    ]),
    turn: Schema.String,
    title: Schema.String,
  }),
  summary: Schema.optionalKey(Schema.Literal(true)),
});

/** One record of an agent's journal, as its quark reads it. A record
 * replaces an earlier one with its ID. */
export const AgentEntry = Schema.Union([
  messageSchema,
  replySchema,
  thoughtSchema,
  toolSchema,
  planSchema,
  noteSchema,
  answerSchema,
  askedSchema,
  proposalSchema,
  compactionSchema,
  switchSchema,
  pageSchema,
  cardRowSchema,
  startSchema,
  Schema.Struct({
    ...turnFields,
    outcome: Schema.Literal("completed"),
    /** New chat from here is offered at this turn: the engine can cut there.
     * `rereads`: about how many tokens the conversation held then, which a
     * fork reads again past the cache (`AgentState.forkCachedUntil`). */
    fork: Schema.optionalKey(Schema.Struct({ rereads: Schema.optionalKey(Schema.Finite) })),
  }),
  Schema.Struct({ ...turnFields, outcome: Schema.Literal("cancelled") }),
  Schema.Struct({
    ...turnFields,
    outcome: Schema.Literal("failed"),
    /** What the engine said failed it, when it said. */
    cause: Schema.optionalKey(AgentFailure),
  }),
  Schema.Struct({
    ...turnFields,
    outcome: Schema.Literal("interrupted"),
    cutOff: Schema.optionalKey(Schema.Literal(true)),
    cutOffKind: Schema.optionalKey(Schema.Literals(["clean", "crash"])),
  }),
  forkSchema,
]);
export type AgentEntry = typeof AgentEntry.Type;

export const agentSnapshotSchema = Schema.Struct({
  seq: Schema.Finite,
  state: agentStateSchema,
  entries: Schema.Array(AgentEntry),
});
/** An agent's state and journal at one sequence number. */
export type AgentSnapshot = typeof agentSnapshotSchema.Type;

/** News after a snapshot: numbered on, in order. */
export interface AgentChange {
  key: AgentKey;
  seq: number;
  state?: AgentState;
  entries?: readonly AgentEntry[];
}

/** One of the quark's agents as Matter keeps it: its state and journal, in
 * order. `failure` says why Matter couldn't open it again after its agents
 * restarted; it holds until the quark opens the agent again. */
export interface AgentJournal {
  state: AgentState;
  entries: readonly AgentEntry[];
  failure?: Problem;
}

/** What changed since a listener last heard: the agent's state, and the
 * entries added or replaced, in order. `reset` when Matter read the whole
 * journal again, as after its agents restarted: read `value` whole. */
export type AgentNews =
  | { reset: true }
  | { reset?: never; state?: AgentState; entries: readonly AgentEntry[] };
