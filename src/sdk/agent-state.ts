import * as Schema from "effect/Schema";
import { questionFieldSchema } from "./agent-questions-schema.ts";
import { AgentEngine, AgentEngineChoice } from "./agents.ts";

// Where an agent stands, as its quark and its windows read it: each type is taken from its schema.

/** The option that picks the model, on every engine. */
export const MODEL_OPTION = "model";

/** The value an option takes for the engine's own default, which names no model or effort. */
export const DEFAULT_CHOICE = "default";

const optionValueSchema = Schema.Struct({
  value: Schema.String,
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
});

const engineOption = {
  id: Schema.String,
  name: Schema.String,
  /** What it runs with: `DEFAULT_CHOICE` while the person chose none. */
  value: Schema.String,
  /** What it can run with; no row stands for "the engine's own". */
  values: Schema.Array(optionValueSchema),
  /** Which of `values` the engine runs when the person chose none, as the
   * engine says; none where it doesn't. */
  default: Schema.optionalKey(Schema.String),
};

const engineMode = {
  id: Schema.String,
  name: Schema.String,
  values: Schema.optionalKey(Schema.Array(optionValueSchema)),
  /** Its plan mode's value, where it offers one: it plans before it
   * changes anything, and the person's Plan switch turns it on and off. */
  plan: Schema.optionalKey(Schema.String),
};

export const agentEngineOptionsSchema = Schema.Struct({
  options: Schema.Array(Schema.Struct(engineOption)),
  mode: Schema.optionalKey(Schema.Struct(engineMode)),
});
/** An engine's last advertisement, without any particular agent's pending choices. */
export type AgentEngineOptions = typeof agentEngineOptionsSchema.Type;

const problemSchema = Schema.Struct({
  message: Schema.String,
  code: Schema.optionalKey(Schema.String),
  guidance: Schema.optionalKey(Schema.String),
  agentGuidance: Schema.optionalKey(Schema.String),
  report: Schema.optionalKey(Schema.String),
});

/** An outstanding choice; effective values stay on the option or mode. */
export const AgentChoice = Schema.Union([
  Schema.Struct({
    value: Schema.String,
    state: Schema.Literal("pending"),
    when: Schema.Literals(["turn", "connection"]),
  }),
  Schema.Struct({ value: Schema.String, state: Schema.Literal("applying") }),
  Schema.Struct({
    value: Schema.String,
    state: Schema.Literal("failed"),
    problem: problemSchema,
  }),
]);
export type AgentChoice = typeof AgentChoice.Type;

export const AgentQuotaWindow = Schema.Struct({
  /** Stable within one engine's readings: `five_hour`, `codex:primary`, … */
  id: Schema.String,
  /** "5-hour", "7-day Opus". */
  label: Schema.String,
  /** "5h", "7d", for the compact reading. */
  short: Schema.String,
  /** `plan` windows bound every request; `other` ones (a model's, extra usage) only some. */
  scope: Schema.Literals(["plan", "other"]),
  /** 0–100. */
  usedPercent: Schema.Finite,
  /** When it resets, in milliseconds; absent when the engine didn't say. */
  resetsAt: Schema.optionalKey(Schema.Finite),
});
export type AgentQuotaWindow = typeof AgentQuotaWindow.Type;

/**
 * How much of the person's plan is left, in the engines' own windows. Quota
 * belongs to the sign-in, so it is one reading per engine, replaced whole by
 * each report; it lives only while Matter runs.
 */
export const AgentQuota = Schema.Struct({
  /** `near`: the engine warns a limit is close; `reached`: requests are refused until it resets. */
  state: Schema.Literals(["ok", "near", "reached"]),
  windows: Schema.Array(AgentQuotaWindow),
  /** Requests are billed beyond the plan, as extra usage. */
  extraUsage: Schema.Boolean,
  /** What the person can do to see limits the engine can't say: shown in their place. */
  note: Schema.optionalKey(Schema.String),
});
export type AgentQuota = typeof AgentQuota.Type;

/** How an agent stands: its one list (`agentStandingOf` says which). */
export const agentStandingSchema = Schema.Literals([
  "failed",
  "approval",
  "input",
  "setup",
  "working",
  "connecting",
  "waiting",
  "plan",
]);
/**
 * How an agent stands, as a list of them says it in a word: the first that
 * holds (`agentStandingOf`). `approval`, `input` and `setup` wait on the
 * person (`AGENT_STANDS_ON_PERSON`); `waiting` is the agent waiting on work it
 * started (its helpers, its engine's subagents or background work) while its
 * own turn does nothing. Only what a person reads: `running` and `settled`
 * decide the rest.
 */
export type AgentStanding = typeof agentStandingSchema.Type;

export const agentStateSchema = Schema.Struct({
  /** The conversation's folder, for displaying targets relative to it. */
  folder: Schema.optionalKey(Schema.String),
  /** The engine it runs on now: its descriptor's, until a switch moves it. */
  engine: AgentEngine,
  /** The engines, with their limits: what its picker moves it to. */
  engines: Schema.optionalKey(Schema.Array(AgentEngineChoice)),
  /** A move to another engine on its way: `pending` until its running turn
   * ends, `applying`, or `failed` with why, which holds its queue until
   * another engine, or this one, is chosen. */
  engineChoice: Schema.optionalKey(AgentChoice),
  /** `needsSetup` and `needsSignIn` wait for the person to set its engine up,
   * and `needsAccess` for them to choose how agents work, where its
   * conversation shows; `needsChoice`, for a new value of the option
   * `needed` names. An agent's engine runs only while it has work: `stopped`
   * is one at rest. */
  connection: Schema.Literals([
    "failed",
    "stopped",
    "needsSetup",
    "connecting",
    "ready",
    "needsSignIn",
    "needsAccess",
    "needsChoice",
  ]),
  /** With `needsChoice`: the option whose saved value the engine no longer offers. */
  needed: Schema.optionalKey(Schema.String),
  /** With `needsChoice`: that value. */
  saved: Schema.optionalKey(Schema.String),
  /** With `failed`: why, and what to do, as the person reads it. */
  problem: Schema.optionalKey(Schema.String),
  /** Its journal can't be written: nothing is sent until `retry` writes what waits. */
  journalProblem: Schema.optionalKey(Schema.String),
  /** Matter's tools don't reach its engine, and Matter couldn't connect it
   * again: its conversation's line, with Reconnect (`reconnect`), until a
   * connection says they do. */
  toolsProblem: Schema.optionalKey(Schema.String),
  /** With `toolsProblem`: its engine is connecting again and hasn't said yet. */
  toolsReconnecting: Schema.optionalKey(Schema.Literal(true)),
  running: Schema.Boolean,
  /** Stop was asked of the running turn, which hasn't ended yet: an engine
   * that doesn't end it within five seconds is started again. */
  stopping: Schema.optionalKey(Schema.Literal(true)),
  /** Its engine tries the turn's request again, as it reported: it couldn't
   * reach its service (`unreachable`), or it answered with an error
   * (`problem`). Until the turn's next step or its end. */
  retrying: Schema.optionalKey(Schema.Literals(["unreachable", "problem"])),
  settled: Schema.Boolean,
  /** Its engine runs work in the background (such as a test run or a server
   * it sent off) or Matter runs a task its call started, which it may answer
   * once that ends: `settled` waits for it. */
  background: Schema.optionalKey(Schema.Literal(true)),
  /** The commands its agent left running in the background that still run,
   * each by the record of the call that started it, with the command it
   * runs, since that call began, in milliseconds. */
  backgroundCommands: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ call: Schema.String, command: Schema.String, since: Schema.Finite }),
    ),
  ),
  /** One of its helpers works: its own conversation works for it, whose end
   * it hears, so `settled` waits for it, and its status reads as running. */
  helpersWorking: Schema.optionalKey(Schema.Literal(true)),
  /** It waits on work it started: its turn only waits, or has ended while
   * its engine's own subagents still run. Only a display fact. */
  blocked: Schema.optionalKey(Schema.Literal(true)),
  /** A turn's ID whose cut-off holds queued messages until the person presses Continue. */
  cutOffHeld: Schema.optionalKey(Schema.String),
  /** A plan it proposed waits for the person to implement or change. */
  planReady: Schema.optionalKey(Schema.Literal(true)),
  /** Its quark made it to change nothing: implementing its plan asks the person first. */
  readOnly: Schema.optionalKey(Schema.Literal(true)),
  /** Why its engine's choices couldn't be read before it ever connected, as
   * the person reads it: its picker says so where they would be. */
  optionsProblem: Schema.optionalKey(Schema.String),
  /** The engine's last advertised switches, kept while it rests: what `setOption` takes. */
  options: Schema.Array(
    Schema.Struct({ ...engineOption, choice: Schema.optionalKey(AgentChoice) }),
  ),
  /** How much it may do unasked: the person's to change, never a quark's. */
  mode: Schema.optionalKey(
    Schema.Struct({ ...engineMode, choice: Schema.optionalKey(AgentChoice) }),
  ),
  /** What it asks the person, in the order asked: Matter's waiting card answers them. */
  waiting: Schema.Array(
    Schema.Union([
      Schema.Struct({ id: Schema.String, kind: Schema.Literal("approval"), title: Schema.String }),
      Schema.Struct({
        id: Schema.String,
        kind: Schema.Literal("question"),
        title: Schema.String,
        /** Present only for the engine's own question tool. Forms and
         * confirmations have no answerable question. */
        question: Schema.optionalKey(
          Schema.Struct({
            message: Schema.optionalKey(Schema.String),
            fields: Schema.Array(questionFieldSchema),
          }),
        ),
      }),
    ]),
  ),
  /** Its live session's context, once its engine reported it: tokens in it, and its size. */
  usage: Schema.optionalKey(
    Schema.Struct({
      used: Schema.Finite,
      size: Schema.Finite,
      autoCompactThreshold: Schema.optionalKey(Schema.Finite),
    }),
  ),
  /** Background idle or target compaction is currently running (not yet persisted). */
  compacting: Schema.optionalKey(Schema.Literal(true)),
  /** Exact instant when the engine's prompt cache expires (ms), when reported by the engine. */
  cacheExpiresAt: Schema.optionalKey(Schema.Finite),
  /** Its plan's limits, as its engine last reported them. */
  quota: Schema.optionalKey(AgentQuota),
  /** The commands its live session offers, as its engine advertised them. */
  commands: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optionalKey(Schema.String),
        hint: Schema.optionalKey(Schema.String),
        skill: Schema.optionalKey(Schema.Literals(["leading", "anywhere"])),
      }),
    ),
  ),
  /** The person's messages steered into the running turn that its agent
   * hasn't gone on from, by ID, in order, or, with no turn running, those a
   * usage limit holds in the queue: they wait, and Send now sends them. */
  sendNow: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Until when a fork reads the conversation from its engine's cache, in
   * milliseconds: past it, New chat from here says it uses more of the limit (its
   * turn's `fork.rereads`) and offers New chat from a summary first. */
  forkCachedUntil: Schema.optionalKey(Schema.Finite),
});
/** Where an agent stands. `settled` is true only once its last turn has
 * ended and been written, nothing waits in its queue or for the person, and
 * its engine runs nothing in the background (`background`): not merely once
 * it stopped running. */
export type AgentState = typeof agentStateSchema.Type;

/** Where an agent stands, as a row in a list of them draws it: what of its
 * state says working, waiting for the person or stuck, and nothing a
 * conversation alone shows. */
export interface AgentStatus {
  readonly engine: AgentEngine;
  readonly connection: AgentState["connection"];
  readonly running: boolean;
  readonly settled: boolean;
  /** How many requests wait: approvals, questions, forms or confirmations. */
  readonly waiting: number;
  /** Of `waiting`, the agent's own questions its quark may answer. */
  readonly questions: number;
  /** Of `waiting`, tool or command approvals only the person may answer. */
  readonly approvals: number;
  /** The model it goes on with, by its engine's own value and name for it
   * (`MODEL_OPTION`): the one it runs, or one chosen and not yet taken, as the
   * one it was opened with before its first turn; changed with the person's
   * pick. None where its engine names no model. */
  readonly model?: { readonly value: string; readonly name: string };
  /** Why it can't go on, as the person reads it: its engine failed, its
   * journal can't be written, or Matter couldn't open it again. */
  readonly problem?: string;
  /** How it stands, as a person reads it at a glance; none at rest. */
  readonly standing?: AgentStanding;
}

/** Each standing in a word, as a row says it. */
export const AGENT_STANDING_WORDS: Readonly<Record<AgentStanding, string>> = {
  failed: "Failed",
  approval: "Pending approval",
  input: "Awaiting input",
  setup: "Needs setup",
  working: "Working",
  connecting: "Connecting",
  waiting: "Waiting",
  plan: "Plan ready",
};

/** The standings that wait on the person. */
export const AGENT_STANDS_ON_PERSON: ReadonlySet<AgentStanding> = new Set([
  "approval",
  "input",
  "setup",
]);

const SETUP: ReadonlySet<AgentState["connection"]> = new Set([
  "needsSetup",
  "needsSignIn",
  "needsAccess",
  "needsChoice",
]);

/** How `state` stands (`AgentStanding`), or none at rest. */
export function agentStandingOf(state: AgentState): AgentStanding | undefined {
  if (
    state.connection === "failed" ||
    (state.problem ?? state.journalProblem ?? state.toolsProblem) !== undefined
  )
    return "failed";
  // A question with fields is the engine's own, to answer; a form or a
  // confirmation has none, and is approved.
  if (state.waiting.some((each) => each.kind === "approval" || each.question === undefined))
    return "approval";
  if (state.waiting.length > 0) return "input";
  if (SETUP.has(state.connection)) return "setup";
  if (state.running && !state.blocked) return "working";
  // Background idle compaction wakes a rested engine silently: never pulse
  // "connecting" so thread lists don't treat it as a finished turn.
  if (state.connection === "connecting") return state.compacting ? undefined : "connecting";
  if (state.blocked || state.running || state.helpersWorking || state.background) return "waiting";
  if (state.planReady) return "plan";
  return undefined;
}

export function agentStatusOf(state: AgentState): AgentStatus {
  const problem = state.problem ?? state.journalProblem ?? state.toolsProblem;
  const option = state.options.find((each) => each.id === MODEL_OPTION);
  // A model chosen and not yet taken, as one an agent was opened with before
  // its first turn, is the one it goes on with; one it failed to take isn't.
  const value =
    option?.choice && option.choice.state !== "failed" ? option.choice.value : option?.value;
  const model = option && value !== undefined ? { ...option, value } : undefined;
  return {
    engine: state.engine,
    connection: state.connection,
    // A helper at work is its work too, as a list reads it.
    running: state.running || state.helpersWorking === true,
    settled: state.settled,
    waiting: state.waiting.length,
    questions: state.waiting.filter(
      (each) => each.kind === "question" && each.question !== undefined,
    ).length,
    approvals: state.waiting.filter((each) => each.kind === "approval").length,
    ...(model
      ? {
          model: {
            value: model.value,
            name: model.values.find((entry) => entry.value === model.value)?.name ?? model.value,
          },
        }
      : {}),
    ...(problem === undefined ? {} : { problem }),
    ...standingOf(state),
  };
}

const standingOf = (state: AgentState): { standing?: AgentStanding } => {
  const standing = agentStandingOf(state);
  return standing === undefined ? {} : { standing };
};
