// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/provider-opencode/src/server/v2/adapter.ts

import type { AgentFailureCause, TurnUsage } from "../../sdk/agent-entries.ts";
import { isToolKind, TOOL_KIND_TITLES } from "../../sdk/agent-tool-kinds.ts";
import { withoutKey } from "../../without-key.ts";
import type {
  ApprovalRequest,
  EngineEvent,
  QuestionRequest,
  SteerOutcome,
  ToolReport,
  TurnEnd,
} from "./engine.ts";
import { approvalOf, mcpOf, questionOf, questionTool, toolKindOf } from "./opencode-requests.ts";
import type { Event, Failure, Tokens } from "./opencode-wire.ts";
import { shownPath } from "./shown-path.ts";

type ExecutionEnded = Extract<
  Event,
  {
    type:
      | "session.execution.succeeded"
      | "session.execution.failed"
      | "session.execution.interrupted";
  }
>;

/**
 * The session's correlation table, and how each of OpenCode's events moves
 * it: a pure step from the table and one event to the next table, the events
 * Matter hears and what the driver does. Every event Matter hears refers to
 * an entry here; one for a session or call it never saw start is OpenCode's
 * mistake, and dropped.
 *
 * Turns. OpenCode runs a session's work as executions, one at a time, and
 * says when one starts and ends but not whose it is: an execution that takes
 * a message Matter sent (`session.inbox.delivered` naming it) is that
 * prompt's turn, and one that does anything else first is a turn of
 * OpenCode's own; an input of its own delivered with the prompt (its plan
 * agent's reminder) is neither. Matter sends a prompt only when no turn
 * runs, so none joins a running execution; a steer does, at the execution's next step, when OpenCode
 * delivers it while the execution runs, and is a turn of its own when an
 * execution starts by delivering it. The compaction Matter asks for runs as
 * an execution that delivers it first, and is no turn's; a prompt sent
 * meanwhile is delivered next in that same execution, and starts its turn
 * there. Each ended
 * execution leaves one `idle` message in the session's history, so a turn's
 * checkpoint is how many there are once it ends.
 */
export interface Table {
  readonly root: string;
  readonly folder: string;
  readonly names: ReadonlyMap<string, string>;
  /** Each subagent's session, to the call that started it. */
  readonly subagents: ReadonlyMap<string, string>;
  /** Each call by Matter's ID for it: its tool, and what it was sent. */
  readonly calls: ReadonlyMap<string, { readonly name: string; readonly input?: unknown }>;
  readonly turn: Turn;
  /** Matter's prompts OpenCode holds that no turn has taken yet, to their turns. */
  readonly prompts: ReadonlyMap<string, string>;
  /** Matter's steers OpenCode holds for a step to come, to Matter's IDs for them. */
  readonly steers: ReadonlyMap<string, string>;
  /** The compaction Matter asked for, by its inbox ID, until it has ended. */
  readonly compaction?: string;
  /** Each part's words so far, keyed by session, message, kind and ordinal. */
  readonly parts: ReadonlyMap<string, string>;
  /** How many executions the session's history holds. */
  readonly ended: number;
  /** The subagents' sessions running now. */
  readonly running: ReadonlySet<string>;
  /** The context window of each model, by `<provider>/<model>`. */
  readonly windows: ReadonlyMap<string, number>;
  /** The model the root's last step ran on. */
  readonly model?: string;
  /** The MCP servers the session's tools come from. */
  readonly servers: readonly string[];
}

type Turn =
  | { readonly kind: "idle" }
  /** An execution started, and whose it is isn't known yet. */
  | { readonly kind: "starting" }
  | {
      readonly kind: "running";
      readonly turn: string;
      readonly spent: readonly Tokens[];
      /** OpenCode's own turn, which no prompt of Matter's began. */
      readonly own?: true;
    }
  /** The execution that runs the compaction Matter asked for: no turn's. */
  | { readonly kind: "compacting" };

export type Action =
  /** The prompt Matter sent as `inbox` started its turn. */
  | { readonly kind: "started"; readonly inbox: string }
  /** OpenCode dropped the prompt before any turn took it. */
  | { readonly kind: "dropped"; readonly inbox: string }
  /** What OpenCode did with the steer Matter sent as `inbox`. */
  | { readonly kind: "steered"; readonly inbox: string; readonly outcome: SteerOutcome }
  /** The compaction Matter asked for ended: done, or not, and why. */
  | { readonly kind: "compacted"; readonly failed?: string }
  | { readonly kind: "approve"; readonly session: string; readonly request: ApprovalRequest }
  | { readonly kind: "ask"; readonly session: string; readonly question: QuestionRequest }
  /** A form Matter's card can't draw, which OpenCode would wait on forever. */
  | { readonly kind: "refuse-form"; readonly session: string; readonly form: string }
  /** The request is gone: answered elsewhere, or its call or execution ended. */
  | { readonly kind: "withdraw"; readonly id: string }
  | { readonly kind: "withdraw-call"; readonly call: string }
  | { readonly kind: "withdraw-session"; readonly session: string }
  /** Look for the processes the engine's tools started. */
  | { readonly kind: "track" }
  | { readonly kind: "interrupt"; readonly session: string };

export interface Step {
  readonly table: Table;
  readonly events: readonly EngineEvent[];
  readonly actions: readonly Action[];
}

export function tableOf(
  root: string,
  ended: number,
  windows: ReadonlyMap<string, number>,
  servers: readonly string[],
  folder: string,
  names: ReadonlyMap<string, string> = new Map(),
): Table {
  return {
    root,
    folder,
    names,
    subagents: new Map(),
    calls: new Map(),
    turn: { kind: "idle" },
    prompts: new Map(),
    steers: new Map(),
    parts: new Map(),
    ended,
    running: new Set(),
    windows,
    servers,
  };
}

/** A prompt Matter sent as `inbox`, for the turn `turn`. */
export const sent = (table: Table, inbox: string, turn: string): Table => ({
  ...table,
  prompts: new Map(table.prompts).set(inbox, turn),
});

/** Matter's prompt `inbox`, taken back before OpenCode held it. */
export const unsent = (table: Table, inbox: string): Table => {
  return { ...table, prompts: withoutKey(table.prompts, inbox) };
};

/** A steer Matter sent as `inbox`, its message `message`. */
export const steering = (table: Table, inbox: string, message: string): Table => ({
  ...table,
  steers: new Map(table.steers).set(inbox, message),
});

/** Matter's steer `inbox`, settled or never held. */
export const unsteered = (table: Table, inbox: string): Table => {
  return { ...table, steers: withoutKey(table.steers, inbox) };
};

/** The compaction Matter asked for as `inbox`, or none. */
export const compacting = (table: Table, inbox: string | undefined): Table => {
  const { compaction: _, ...rest } = table;
  return inbox === undefined ? rest : { ...rest, compaction: inbox };
};

/** The turn that runs now, if one does. */
const runningTurn = (table: Table) => (table.turn.kind === "running" ? table.turn.turn : undefined);

/** The engine runs a subagent while no turn does. */
const inBackground = (table: Table) => table.turn.kind === "idle" && table.running.size > 0;

/** The session ended under a turn it cut short: that turn's end. */
export function cutShort(table: Table, report: string): Step {
  const begun = begin(table);
  const turn = runningTurn(begun.table);
  if (!turn) return { table, events: [], actions: [] };
  return {
    table: { ...begun.table, turn: { kind: "idle" } },
    events: [
      ...begun.events,
      { kind: "turn-ended", turn, end: { outcome: "failed", ended: true, report } },
    ],
    actions: [],
  };
}

/** The ID of a turn Matter's prompt didn't begin: the running execution's. */
const executionTurn = (table: Table) => `opencode:${table.root}:${table.ended + 1}`;

/** An execution whose owner isn't known yet does something: it is OpenCode's own turn. */
function begin(table: Table): { table: Table; events: EngineEvent[] } {
  if (table.turn.kind !== "starting") return { table, events: [] };
  const turn = executionTurn(table);
  return {
    table: { ...table, turn: { kind: "running", turn, spent: [], own: true } },
    events: [{ kind: "turn-started", turn }],
  };
}

export function step(table: Table, event: Event): Step {
  const out = reduce(table, event);
  // Background work is whether a subagent runs while no turn does.
  if (inBackground(table) === inBackground(out.table)) return out;
  return {
    ...out,
    events: [...out.events, { kind: "background", running: inBackground(out.table) }],
  };
}

function reduce(table: Table, event: Event): Step {
  const none: Step = { table, events: [], actions: [] };
  // Every event names its session but a form's, which holds it.
  const session = event.type === "form.created" ? event.data.form.sessionID : event.data.sessionID;
  const isRoot = session === table.root;
  const parent = table.subagents.get(session);
  // Requests are answered for any session of this server's, known or not:
  // OpenCode waits on one nobody answers.
  switch (event.type) {
    case "session.retry.scheduled": {
      if (
        (!isRoot && parent === undefined) ||
        !event.data.error ||
        !providerUnreachable(event.data.error)
      )
        break;
      const failed = reduce(table, {
        type: "session.execution.failed",
        data: { sessionID: session, error: event.data.error },
      });
      return { ...failed, actions: [...failed.actions, { kind: "interrupt", session }] };
    }
    case "permission.asked": {
      const source = event.data.source;
      const call = source?.type === "tool" ? `${session}/${source.id}` : undefined;
      const known = call && table.calls.has(call) ? call : undefined;
      return act(table, [
        {
          kind: "approve",
          session,
          request: approvalOf(
            event.data,
            known,
            table.servers,
            table.folder,
            known && field(table.calls.get(known)?.input, "command"),
          ),
        },
      ]);
    }
    case "form.created": {
      const tool = questionTool(event.data.form);
      const call = tool === undefined ? undefined : `${session}/${tool}`;
      const question = questionOf(
        event.data.form,
        call !== undefined && table.calls.has(call) ? call : undefined,
      );
      return act(table, [
        question
          ? { kind: "ask", session, question }
          : { kind: "refuse-form", session, form: event.data.form.id },
      ]);
    }
    case "permission.replied":
      return act(table, [{ kind: "withdraw", id: event.data.requestID }]);
    case "form.replied":
    case "form.cancelled":
      return act(table, [{ kind: "withdraw", id: event.data.id }]);
  }
  if (!isRoot && parent === undefined)
    // A session never linked to a call still ends what it asked.
    return event.type === "session.execution.succeeded" ||
      event.type === "session.execution.failed" ||
      event.type === "session.execution.interrupted"
      ? act(table, [{ kind: "withdraw-session", session }])
      : none;
  if (isRoot) {
    const turned = turnStep(table, event);
    if (turned) return turned;
  } else {
    const subagent = subagentStep(table, event, session, parent ?? "");
    if (subagent) return subagent;
  }
  // The root's work in an execution not yet known as Matter's is OpenCode's turn.
  const begun = isRoot ? begin(table) : { table, events: [] };
  const work = workStep(begun.table, event, session, isRoot ? undefined : parent);
  return { ...work, events: [...begun.events, ...work.events] };
}

const act = (table: Table, actions: Action[]): Step => ({ table, events: [], actions });

/** The root's execution starting, taking a prompt, and ending. */
function turnStep(table: Table, event: Event): Step | undefined {
  switch (event.type) {
    case "session.execution.started":
      return { table: { ...table, turn: { kind: "starting" } }, events: [], actions: [] };
    case "session.inbox.delivered": {
      const steer = table.steers.get(event.data.inboxID);
      if (steer !== undefined) return steerDelivered(table, event.data.inboxID, steer);
      if (event.data.inboxID === table.compaction && table.turn.kind === "starting")
        return { table: { ...table, turn: { kind: "compacting" } }, events: [], actions: [] };
      const turn = table.prompts.get(event.data.inboxID);
      // An input of OpenCode's own (its plan agent's reminder, a subagent's
      // report) delivered as an execution starts makes no turn by itself:
      // Matter's prompt delivered with it is the turn, and work the
      // execution does first is OpenCode's own (`begin`).
      if (turn === undefined)
        return table.turn.kind === "starting" ? { table, events: [], actions: [] } : undefined;
      // OpenCode can take Matter's prompt into an execution of its own that
      // already runs: its own turn ends there, and the rest is the prompt's.
      // A prompt sent while Matter's compaction ran is taken in the same
      // execution once the compaction has ended.
      const own = table.turn.kind === "running" && table.turn.own ? table.turn.turn : undefined;
      const fresh = table.turn.kind === "starting" || table.turn.kind === "compacting";
      if (!fresh && own === undefined) return undefined;
      return {
        table: { ...unsent(table, event.data.inboxID), turn: { kind: "running", turn, spent: [] } },
        events: [
          ...(own === undefined
            ? []
            : [{ kind: "turn-ended" as const, turn: own, end: { outcome: "completed" as const } }]),
          { kind: "turn-started", turn },
        ],
        actions: [{ kind: "started", inbox: event.data.inboxID }],
      };
    }
    case "session.inbox.cancelled": {
      const inbox = event.data.inboxID;
      if (table.steers.has(inbox))
        return act(unsteered(table, inbox), [
          { kind: "steered", inbox, outcome: { kind: "not-taken" } },
        ]);
      if (inbox === table.compaction)
        return act(compacting(table, undefined), [
          { kind: "compacted", failed: "OpenCode cancelled the compaction" },
        ]);
      return table.prompts.has(inbox)
        ? act(unsent(table, inbox), [{ kind: "dropped", inbox }])
        : { table, events: [], actions: [] };
    }
    case "session.execution.succeeded":
    case "session.execution.failed":
    case "session.execution.interrupted": {
      if (table.turn.kind === "compacting") return compactionRan(table, event);
      const begun = begin(table);
      const running = begun.table.turn;
      if (running.kind !== "running") return { table, events: [], actions: [] };
      const ended = table.ended + 1;
      return {
        table: { ...begun.table, turn: { kind: "idle" }, ended },
        events: [
          ...begun.events,
          {
            kind: "turn-ended",
            turn: running.turn,
            end: endOf(
              event,
              running.spent,
              ended,
              table.names.get(table.model ?? "") ?? "The model",
            ),
          },
        ],
        actions: [{ kind: "withdraw-session", session: table.root }, { kind: "track" }],
      };
    }
    case "session.step.started": {
      // The model each step runs on, whose window `usage` is measured against.
      const begun = begin(table);
      const { providerID, id } = event.data.model;
      return {
        table: { ...begun.table, model: `${providerID}/${id}` },
        events: begun.events,
        actions: [],
      };
    }
    case "session.step.ended": {
      const begun = begin(table);
      const running = begun.table.turn;
      const tokens = event.data.tokens;
      const size = table.model ? table.windows.get(table.model) : undefined;
      const used = tokens.input + tokens.cache.read + tokens.cache.write + tokens.output;
      return {
        table:
          running.kind === "running"
            ? { ...begun.table, turn: { ...running, spent: [...running.spent, tokens] } }
            : begun.table,
        events: [...begun.events, ...(size ? [{ kind: "usage" as const, used, size }] : [])],
        actions: [],
      };
    }
    default:
      return undefined;
  }
}

/** OpenCode delivered Matter's steer `inbox`: into the running execution,
 * which reads it at its next step, or as the first thing an execution of its
 * own does, once the one it was sent into had ended. Delivered while no
 * execution runs, it is left to what OpenCode says next. */
function steerDelivered(table: Table, inbox: string, message: string): Step | undefined {
  const rest = unsteered(table, inbox);
  if (table.turn.kind === "running")
    return act(rest, [{ kind: "steered", inbox, outcome: { kind: "joined" } }]);
  if (table.turn.kind !== "starting") return undefined;
  const turn = executionTurn(table);
  return {
    table: { ...rest, turn: { kind: "running", turn, spent: [] } },
    events: [{ kind: "turn-started", turn, message }],
    actions: [{ kind: "steered", inbox, outcome: { kind: "later" } }],
  };
}

/** The execution that ran Matter's compaction ended: one that didn't say the
 * compaction ended failed it, which its line says too. */
function compactionRan(table: Table, event: ExecutionEnded): Step {
  const left: Table = {
    ...compacting(table, undefined),
    turn: { kind: "idle" },
    ended: table.ended + 1,
  };
  if (table.compaction === undefined) return act(left, []);
  const reason =
    event.type === "session.execution.failed"
      ? event.data.error.message
      : event.type === "session.execution.interrupted"
        ? `it was interrupted (${event.data.reason})`
        : "it ended without compacting";
  return {
    table: left,
    events: [{ kind: "compaction", turn: null, state: "failed", trigger: "manual" }],
    actions: [{ kind: "compacted", failed: reason }],
  };
}

/** A subagent's session: its life is its call's subagent. */
function subagentStep(table: Table, event: Event, session: string, call: string): Step | undefined {
  switch (event.type) {
    case "session.execution.started": {
      const running = new Set(table.running).add(session);
      return {
        table: { ...table, running },
        events: [{ kind: "subagent", call, state: "running" }],
        actions: [],
      };
    }
    case "session.execution.succeeded":
    case "session.execution.failed":
    case "session.execution.interrupted": {
      const running = new Set(table.running);
      running.delete(session);
      const state =
        event.type === "session.execution.succeeded"
          ? "done"
          : event.type === "session.execution.failed"
            ? "failed"
            : "stopped";
      return {
        table: { ...table, running },
        events: [{ kind: "subagent", call, state }],
        actions: [{ kind: "withdraw-session", session }, { kind: "track" }],
      };
    }
    case "session.step.started": {
      const { providerID, id, variant } = event.data.model;
      return {
        table,
        events: [
          {
            kind: "subagent",
            call,
            state: "running",
            runs: {
              engine: "opencode",
              model: `${providerID}/${id}`,
              ...(variant && variant !== "default" ? { effort: variant } : {}),
            },
          },
        ],
        actions: [],
      };
    }
    default:
      return undefined;
  }
}

/** Whose tool a call is, when it is a listed MCP server's: as its approval
 * says it (`mcpOf`), so its row reads as the tool's title, not its name. */
const mcpReport = (name: string, servers: readonly string[]): Pick<ToolReport, "mcp"> => {
  const mcp = mcpOf(name, servers);
  return mcp ? { mcp } : {};
};

/** Text, thought, tools and compaction, in the root's turn or a subagent's work. */
function workStep(table: Table, event: Event, session: string, parent: string | undefined): Step {
  const turn = runningTurn(table) ?? null;
  const owned = { turn, ...(parent ? { parent } : {}) };
  const none: Step = { table, events: [], actions: [] };
  switch (event.type) {
    case "session.text.delta":
    case "session.reasoning.delta":
    case "session.text.ended":
    case "session.reasoning.ended": {
      // Text and reasoning number their parts separately within one message.
      const kind = event.type.startsWith("session.text") ? "text" : "thought";
      const message = `${session}/${event.data.assistantMessageID}/${kind}/${event.data.ordinal}`;
      const before = table.parts.get(message) ?? "";
      const now = "delta" in event.data ? before + event.data.delta : event.data.text;
      // An ending part's whole text, when it adds to what streamed.
      const delta = now.startsWith(before) ? now.slice(before.length) : "";
      const parts = new Map(table.parts).set(message, now);
      if (!delta) return { ...none, table: { ...table, parts } };
      return {
        table: { ...table, parts },
        events: [{ ...owned, kind, message, delta }],
        actions: [],
      };
    }
    case "session.tool.input.started": {
      const call = `${session}/${event.data.id}`;
      const calls = new Map(table.calls).set(call, { name: event.data.name });
      return tool({ ...table, calls }, owned, call, {
        title: titleOf(event.data.name, undefined, table.folder),
        status: "pending",
        toolKind: toolKindOf(event.data.name),
        ...mcpReport(event.data.name, table.servers),
      });
    }
    case "session.tool.called": {
      const call = `${session}/${event.data.id}`;
      const known = table.calls.get(call);
      if (!known) return none;
      const calls = new Map(table.calls).set(call, { ...known, input: event.data.input });
      const step = tool({ ...table, calls }, owned, call, {
        title: titleOf(known.name, event.data.input, table.folder),
        ...mcpReport(known.name, table.servers),
        status: "in_progress",
        input: inputText(event.data.input),
        ...locationsOf(event.data.input),
      });
      return { ...step, actions: [{ kind: "track" }] };
    }
    case "session.tool.progress": {
      const call = `${session}/${event.data.id}`;
      const known = table.calls.get(call);
      const child = event.data.metadata?.sessionID;
      // OpenCode may run a subagent's session again for a later call: it is that call's from then.
      if (
        known?.name !== "subagent" ||
        typeof child !== "string" ||
        table.subagents.get(child) === call
      )
        return none;
      const description = (known.input as { description?: unknown } | undefined)?.description;
      return {
        table: { ...table, subagents: new Map(table.subagents).set(child, call) },
        events: [
          {
            kind: "subagent",
            call,
            state: "running",
            ...(typeof description === "string" ? { description } : {}),
            runs: { engine: "opencode" },
          },
        ],
        actions: [],
      };
    }
    case "session.tool.success": {
      const call = `${session}/${event.data.id}`;
      const known = table.calls.get(call);
      if (!known) return none;
      const output = event.data.content
        .flatMap((part) => (part.text ? [part.text] : []))
        .join("\n");
      const step = tool(table, owned, call, { status: "completed", output });
      const child = [...table.subagents].find(([, of]) => of === call)?.[0];
      // A subagent's report, once its session ended: a background one's call
      // returns as it starts, and its report reaches the parent later.
      if (known.name !== "subagent" || child === undefined || table.running.has(child)) return step;
      return {
        ...step,
        events: [
          ...step.events,
          { kind: "subagent", call, state: "done", report: subagentReport(output) },
        ],
      };
    }
    case "session.tool.failed": {
      const call = `${session}/${event.data.id}`;
      if (!table.calls.has(call)) return none;
      const { type, message } = event.data.error;
      const status =
        type === "permission.rejected" ? "declined" : type === "aborted" ? "cancelled" : "failed";
      const step = tool(table, owned, call, { status, output: message });
      return { ...step, actions: [{ kind: "withdraw-call", call }] };
    }
    case "session.compaction.started":
    case "session.compaction.ended":
    case "session.compaction.failed": {
      if (parent) return none;
      const state =
        event.type === "session.compaction.started"
          ? "running"
          : event.type === "session.compaction.ended"
            ? "done"
            : "failed";
      const compaction: EngineEvent = {
        kind: "compaction",
        turn,
        state,
        trigger: event.data.reason,
      };
      // The end of the one Matter asked for, in the execution that runs it.
      if (state === "running" || table.turn.kind !== "compacting" || !table.compaction)
        return { table, events: [compaction], actions: [] };
      return {
        table: compacting(table, undefined),
        events: [compaction],
        actions: [
          event.type === "session.compaction.failed"
            ? { kind: "compacted", failed: event.data.error.message }
            : { kind: "compacted" },
        ],
      };
    }
    // The turn's state until its next step: OpenCode doesn't say whether it
    // reached its service, so what it hit is a problem.
    case "session.retry.scheduled":
      if (parent) return none;
      return { table, events: [{ kind: "retrying", unreachable: false }], actions: [] };
    default:
      return none;
  }
}

const tool = (
  table: Table,
  owned: { turn: string | null; parent?: string },
  call: string,
  report: ToolReport,
): Step => ({ table, events: [{ ...owned, kind: "tool", call, report }], actions: [] });

const field = (input: unknown, key: string) => {
  const value = (input as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" && value.trim() ? value : undefined;
};

/** A known act reads as the other engines' steps; an unknown tool keeps its own name. */
function titleOf(name: string, input: unknown, folder: string): string {
  const path = field(input, "path") ?? field(input, "filePath");
  const shown = path ? shownPath(path, folder) : undefined;
  const pattern = field(input, "pattern");
  const where = shown ? ` in ${shown}` : "";
  switch (name) {
    case "read":
      return shown ? `Read ${shown}` : "Read a file";
    case "write":
      return shown ? `Write ${shown}` : "Write a file";
    case "edit":
      return shown ? `Edit ${shown}` : "Edit a file";
    case "patch":
      return "Apply a patch";
    case "glob":
      return pattern ? `Find ${pattern}${where}` : "Find files";
    case "grep":
      return pattern ? `Search ${pattern}${where}` : "Search files";
    case "list":
      return shown ? `List ${shown}` : "List files";
    case "shell":
      return field(input, "description") ?? field(input, "command") ?? "Run a command";
    case "webfetch":
      return field(input, "url") ? `Fetch ${field(input, "url")}` : "Fetch a page";
    case "websearch":
      return field(input, "query") ? `Search ${field(input, "query")}` : "Search the web";
    case "skill":
      return field(input, "name") ? `Skill ${field(input, "name")}` : "Read a skill";
    case "subagent":
      return field(input, "description") ?? "Subagent";
    case "question":
      return "Ask a question";
    case "todowrite":
      return "Update the plan";
    case "todoread":
      return "Read the plan";
    default:
      return isToolKind(name) ? TOOL_KIND_TITLES[name] : name;
  }
}

const inputText = (input: unknown) =>
  field(input, "command") ?? (input === undefined ? undefined : JSON.stringify(input, null, 2));

const locationsOf = (input: unknown): Pick<ToolReport, "locations"> => {
  const path = field(input, "path") ?? field(input, "filePath");
  return path ? { locations: [{ path }] } : {};
};

/** What a subagent handed back, without the tags OpenCode wraps it in. */
const subagentReport = (text: string) =>
  /^<subagent\b[^>]*>\n?([\s\S]*?)\n?<\/subagent>$/.exec(text.trim())?.[1] ?? text;

const CAUSES: Record<string, AgentFailureCause> = {
  "provider.auth": "signedOut",
  "provider.rate-limit": "rateLimited",
  "provider.quota": "usageLimit",
  "provider.free-limit": "usageLimit",
  "provider.go-limit": "usageLimit",
  "provider.budget-limit": "usageLimit",
  "provider.model-budget-limit": "usageLimit",
  "provider.chatgpt-limit": "usageLimit",
};

function endOf(
  event: ExecutionEnded,
  spent: readonly Tokens[],
  ended: number,
  model: string,
): TurnEnd {
  if (event.type === "session.execution.failed") return failedEnd(event.data.error, model);
  const usage = usageOf(spent);
  if (event.type === "session.execution.interrupted")
    return { outcome: "cancelled", ...(usage ? { usage } : {}) };
  return { outcome: "completed", ...(usage ? { usage } : {}), checkpoint: String(ended) };
}

/** OpenCode's own namespace for a failure of the model's provider. */
const PROVIDER = "provider.";

/** OpenCode exposes the transport family, but puts the native network code in
 * its message. Only an explicit refused/unresolvable code ends retries;
 * timeouts and overload retain OpenCode's retry policy. */
export const providerUnreachable = (error: Failure) =>
  error.type === "provider.transport" &&
  /\b(?:ECONNREFUSED|ENOTFOUND|EAI_NONAME|ERR_NAME_NOT_RESOLVED)\b/.test(error.message);

/** HTTP's status for payment required: OpenCode types an empty balance as
 * `provider.quota` too, but it answers it with this, and it never resets. */
const PAYMENT_REQUIRED = 402;
const noCredit = (error: Failure) =>
  error.type === "provider.quota" && error.status === PAYMENT_REQUIRED;

/** Whether its provider refused for a limit that lifts by itself. */
export const limited = (error: Failure) => {
  const cause = CAUSES[error.type];
  return !noCredit(error) && (cause === "usageLimit" || cause === "rateLimited");
};

const failedEnd = (error: Failure, name: string): TurnEnd => {
  if (noCredit(error))
    return { outcome: "failed", noCredit: true, report: `${error.type}: ${error.message}` };
  if (providerUnreachable(error))
    return {
      outcome: "failed",
      cause: "modelUnreachable",
      said: `${name} couldn't be reached`,
      report: `${error.type}: ${error.message}`,
    };
  const cause = CAUSES[error.type];
  // The rest of its provider's failures are the model's, in OpenCode's words.
  const model = !cause && error.type.startsWith(PROVIDER);
  // Its words, where the person acts on them: the model's failure, or a sign-in.
  const said = (model || cause === "signedOut") && error.message ? error.message : undefined;
  return {
    outcome: "failed",
    ...(cause ? { cause } : {}),
    ...(model ? { model: true as const } : {}),
    ...(said ? { said } : {}),
    report: `${error.type}: ${error.message}`,
  };
};

/** A turn's tokens over its steps: OpenCode, as Matter, counts the cache apart from input. */
function usageOf(spent: readonly Tokens[]): TurnUsage | undefined {
  if (!spent.length) return undefined;
  const sum = (pick: (tokens: Tokens) => number) => spent.reduce((n, t) => n + pick(t), 0);
  const input = sum((t) => t.input);
  const read = sum((t) => t.cache.read);
  const write = sum((t) => t.cache.write);
  const output = sum((t) => t.output);
  return {
    totalTokens: input + read + write + output,
    inputTokens: input,
    outputTokens: output,
    thoughtTokens: sum((t) => t.reasoning),
    cachedReadTokens: read,
    cachedWriteTokens: write,
  };
}
