import { randomUUID } from "node:crypto";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { TurnUsage } from "../../sdk/agent-entries.ts";
import { MATTER_SERVER } from "../../sdk/matter-names.ts";
import { type PromptEnded, type SessionUpdate, type ToolCall, toolContent } from "./acp-schemas.ts";
import {
  commandLine,
  commandOutput,
  editDiffsOf,
  outlivingKind,
  savedImagePath,
  stripToolSummary,
} from "./antigravity-protocol.ts";
import type { ChildEnd } from "./antigravity-subagents.ts";
import type { EngineEvent, ReportedImage, ToolReport, TurnEnd } from "./engine.ts";
import { shownPath } from "./shown-path.ts";

/**
 * What one Antigravity session reports, as Matter's events: a pure step per
 * update, so the driver only feeds it and acts on what it says.
 *
 * A Matter turn is a prompt from Matter's `session/prompt` to its answer,
 * which the driver ends (`turnEnd`). `agy` names no message, so a message is
 * the words between two calls. An update with no turn running is `agy`
 * working of its own (a scheduled wake): a turn of its own, which ends at the
 * first context reading after it said something with no call left open. A
 * call's ID is `agy`'s, qualified by its turn.
 */
export interface AgyTurns {
  readonly turn: string | null;
  /** The turn running now is `agy`'s own. */
  readonly own: boolean;
  readonly messages: number;
  /** The message streaming now, and whether it is words or thinking. */
  readonly message: { readonly id: string; readonly thought: boolean } | null;
  /** The turn's calls, by `agy`'s ID, and those still open. */
  readonly calls: ReadonlyMap<string, string>;
  readonly open: ReadonlySet<string>;
  /** Those of its question tool, by `agy`'s ID: only they ask the person. */
  readonly questions: ReadonlySet<string>;
  /** The subagents its calls launched, by `agy`'s ID of the call: each the
   * call's, whichever turn runs. */
  readonly launched: ReadonlyMap<string, Launched>;
  /** The call that launched each subagent, by its conversation's ID. */
  readonly children: ReadonlyMap<string, string>;
  /** A turn of its own has said something. */
  readonly said: boolean;
  /** `agy` refused its tools whole for this turn (`refusalOf`), in its words. */
  readonly refused: Refusal | null;
  /** The step Read only declined with no words from `agy` since (`TurnEnd`). */
  readonly declined: string | null;
  /** Non-daemon commands and `schedule` calls still running (may outlive their prompt). */
  readonly outliving: ReadonlyMap<string, Outliving>;
  /** Whether Matter was told background work is running outside a turn. */
  readonly background: boolean;
}

/** An `agy` command or schedule that can keep running after `session/prompt` settles. */
export interface Outliving {
  readonly call: string;
  readonly turn: string;
  readonly kind: "command" | "schedule";
  readonly command?: string;
}

/** A subagent as its launching call shows it, and how many of its reports
 * that call has shown. */
interface Launched {
  readonly call: string;
  readonly running: boolean;
  readonly reports: number;
}

/** `agy`'s refusal of its tools, and the tool it named. */
interface Refusal {
  readonly tool?: { readonly name: string; readonly ours: boolean };
  readonly report: string;
}

export const NO_TURN: AgyTurns = {
  turn: null,
  own: false,
  messages: 0,
  message: null,
  calls: new Map(),
  open: new Set(),
  questions: new Set(),
  launched: new Map(),
  children: new Map(),
  said: false,
  refused: null,
  declined: null,
  outliving: new Map(),
  background: false,
};

export interface Step {
  readonly turns: AgyTurns;
  readonly events: readonly EngineEvent[];
}

const TOOL_KINDS = new Set([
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
]);
const STATUSES = new Set(["pending", "in_progress", "completed", "failed"]);
/** `agy` names a tool of an MCP server `mcp_<server>_<tool>`, and gives
 * nothing else that says whose it is. */
const MATTER_TOOL = `mcp_${MATTER_SERVER}_`;

/** `agy`'s tools that ask the person questions, launch a subagent, and say
 * the steps of its plan. */
const QUESTION_TOOL = "ask_question";
export const LAUNCH_TOOL = "invoke_subagent";
const STEPS_TOOL = "update_steps";
const decodeSteps = Schema.decodeUnknownOption(
  Schema.Struct({
    steps: Schema.Array(Schema.Struct({ title: Schema.String, status: Schema.String })),
  }),
);
const decodeLaunch = Schema.decodeUnknownOption(Schema.Struct({ Role: Schema.String }));

/** The conversation of the subagent whose call this is: `agy` names a
 * subagent's call by its conversation first. */
export const childOf = (toolCallId: string): string | undefined =>
  /^([^:]+):/.exec(toolCallId)?.[1];

const decodeContent = Schema.decodeUnknownOption(toolContent);

/** `agy` 1.5.15 refuses its tools whole when one tool's input schema holds a
 * pattern its Go regular expressions can't read, and says so only in words:
 * one message as the turn's reply, then `end_turn` with nothing used
 * (`tests/fixtures/antigravity/refusal.jsonl`). Read from those words, since
 * nothing else says it; any other message is the agent's. */
const TOOLBOX_REFUSED = /^\s*⚠ agent executor error: building toolbox: /;
const REFUSED_TOOL = /^\s*⚠ agent executor error: building toolbox: tool "([^"]+)"/;

/** The refusal in a message's words, or none for the agent's own words. */
function refusalOf(words: string): Refusal | undefined {
  if (!TOOLBOX_REFUSED.test(words)) return undefined;
  const name = REFUSED_TOOL.exec(words)?.[1];
  const tool =
    name === undefined
      ? undefined
      : name.startsWith(MATTER_TOOL)
        ? { name: name.slice(MATTER_TOOL.length), ours: true }
        : { name, ours: false };
  return { ...(tool ? { tool } : {}), report: words.trim() };
}

const EDIT_TOOL_NAMES = new Set([
  "edit_file",
  "replace_file_content",
  "multi_replace_file_content",
  "write_file",
  "write_to_file",
]);

/** A call as Matter shows it, from what `agy` says of it, in `folder`. Each
 * field `agy` left out is left out, so it keeps what it was. */
export function presented(call: Omit<ToolCall, "toolCallId">, folder: string): ToolReport {
  const command = call.kind === "execute" ? commandLine(call.rawInput) : undefined;
  const parts = (call.content ?? []).flatMap((part) => {
    const decoded = decodeContent(part);
    return decoded._tag === "Some" ? [decoded.value] : [];
  });
  const acpDiffs = parts.flatMap((part) =>
    part.type === "diff"
      ? [{ path: part.path, before: part.oldText ?? null, after: part.newText }]
      : [],
  );
  const diffs =
    acpDiffs.length > 0
      ? acpDiffs
      : call.kind === "edit" || (call.name !== undefined && EDIT_TOOL_NAMES.has(call.name))
        ? editDiffsOf(call.rawInput, call.locations?.[0]?.path)
        : [];
  const words = parts.flatMap((part) =>
    part.type === "content" && part.content.text !== undefined ? [part.content.text] : [],
  );
  const output = words.length > 0 ? words.join("") : commandOutput(call.rawOutput);
  // Its pictures, in order: inline ones, then the file it saved one to.
  // Matter's keeper reads and bounds each (`keepToolImages`).
  const saved = savedImagePath(call.rawOutput);
  const images: ReportedImage[] = [
    ...parts.flatMap((part) =>
      part.type === "content" && part.content.type === "image" && part.content.data
        ? [{ base64: part.content.data }]
        : [],
    ),
    ...(saved !== undefined ? [{ path: saved }] : []),
  ];
  const title = command ?? call.title ?? undefined;
  const tool = call.name?.startsWith(MATTER_TOOL) ? call.name.slice(MATTER_TOOL.length) : undefined;
  const locations = call.locations?.map((location) => ({
    path: location.path,
    ...(typeof location.line === "number" ? { line: location.line } : {}),
  }));
  const cleanedInput = call.rawInput !== undefined ? stripToolSummary(call.rawInput) : undefined;
  return {
    ...(title ? { title: shownTitle(title, call.locations?.[0]?.path, folder) } : {}),
    ...(call.status && STATUSES.has(call.status)
      ? { status: call.status as ToolReport["status"] }
      : {}),
    ...(call.kind
      ? { toolKind: (TOOL_KINDS.has(call.kind) ? call.kind : "other") as ToolReport["toolKind"] }
      : {}),
    ...(command
      ? { input: command }
      : cleanedInput !== undefined
        ? // An engine's input, shown as JSON text.
          { input: JSON.stringify(cleanedInput) }
        : {}),
    ...(locations && locations.length > 0 ? { locations } : {}),
    ...(diffs.length > 0 ? { diffs } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(tool ? { mcp: { server: MATTER_SERVER, tool } } : {}),
  };
}

/** `agy` titles an edit by the file's name ("File note.txt"): the path as
 * the person reads it, inside the folder, where it names one. */
function shownTitle(title: string, path: string | undefined, folder: string): string {
  if (!path) return title;
  const name = path.split(/[\\/]/).at(-1);
  return name && title.endsWith(name)
    ? `${title.slice(0, -name.length)}${shownPath(path, folder)}`
    : title;
}

/** The running non-daemon background commands outliving an earlier turn, for Matter's `commands` event. */
export function backgroundCommands(
  outliving: ReadonlyMap<string, Outliving>,
  activeTurn: string | null = null,
): readonly { call: string; command: string }[] {
  const list: { call: string; command: string }[] = [];
  for (const entry of outliving.values())
    if (entry.kind === "command" && entry.command && entry.turn !== activeTurn)
      list.push({ call: entry.call, command: entry.command });
  return list;
}

/** A turn starts: Matter's `turn`, or a minted UUID for `agy`'s own turn. */
export function begin(turns: AgyTurns, turn?: string): Step {
  const id = turn ?? randomUUID();
  return {
    turns: {
      ...NO_TURN,
      launched: turns.launched,
      children: turns.children,
      outliving: turns.outliving,
      background: turns.background,
      turn: id,
      own: turn === undefined,
      messages: turns.messages,
    },
    events: [{ kind: "turn-started", turn: id }],
  };
}

/** The turn's end reported, and nothing of it left but its subagents and any
 * background commands or schedules still running. `agy` holds a prompt open
 * while a subagent works, so a prompt's end is theirs unless background work
 * outlives it, as Stop is; a turn of its own ends while they go on. */
export function ended(turns: AgyTurns, end: TurnEnd): Step {
  const done = end.outcome === "completed";
  const cancelledOrExited = end.outcome === "cancelled" || (end.outcome === "failed" && end.ended);
  // Explicit Stop or process exit ends all outliving work; an ordinary failed
  // turn (e.g. a later 503) only drops calls started in that failed turn.
  const outliving = done
    ? turns.outliving
    : cancelledOrExited
      ? new Map<string, Outliving>()
      : new Map([...turns.outliving].filter(([, entry]) => entry.turn !== turns.turn));
  const theirs = !(done && (turns.own || outliving.size > 0));
  const left = [...turns.launched].filter(([, each]) => theirs && each.running);
  const launched = new Map(turns.launched);
  for (const [id, each] of left) launched.set(id, { ...each, running: false });
  const commands = backgroundCommands(outliving);
  const bgNow = commands.length > 0;
  const bgEvents: EngineEvent[] = [];
  if (bgNow) {
    bgEvents.push({ kind: "commands", commands });
    if (!turns.background) bgEvents.push({ kind: "background", running: true });
  } else if (turns.background) {
    bgEvents.push({ kind: "commands", commands: [] });
    bgEvents.push({ kind: "background", running: false });
  }
  return {
    turns: {
      ...NO_TURN,
      messages: turns.messages,
      launched,
      children: turns.children,
      outliving,
      background: bgNow,
    },
    events: [
      ...left.map(
        ([, { call }]): EngineEvent => ({
          kind: "subagent",
          call,
          state: done ? "done" : "stopped",
        }),
      ),
      ...(turns.turn ? [{ kind: "turn-ended", turn: turns.turn, end } as const] : []),
      ...bgEvents,
    ],
  };
}

/** Drops held background commands (leaving `schedule` calls) when `agy` drops
 * their terminal update, or drops all outliving calls on explicit Stop. */
export function clearOutliving(turns: AgyTurns, kind: "commands" | "all"): Step {
  if (turns.outliving.size === 0 && !turns.background) return NOTHING(turns);
  const outliving =
    kind === "all"
      ? new Map<string, Outliving>()
      : new Map([...turns.outliving].filter(([, entry]) => entry.kind !== "command"));
  const commands = backgroundCommands(outliving, turns.turn);
  const bgNow = commands.length > 0;
  const events: EngineEvent[] = [];
  if (outliving.size !== turns.outliving.size || (!bgNow && turns.background))
    events.push({ kind: "commands", commands });
  if (turns.background && !bgNow) events.push({ kind: "background", running: false });
  return { turns: { ...turns, outliving, background: bgNow }, events };
}

/** The subagents `agy`'s own records say ended, reported on their calls. */
export function childrenEnded(turns: AgyTurns, ends: readonly ChildEnd[]): Step {
  const launched = new Map(turns.launched);
  const events: EngineEvent[] = [];
  for (const { child, reports, report, killed } of ends) {
    const id = turns.children.get(child) ?? "";
    const launch = launched.get(id);
    // One that works again after it reported ends with its next report.
    if (!launch?.running || !(killed || reports > launch.reports)) continue;
    launched.set(id, { ...launch, running: false, reports });
    events.push({
      kind: "subagent",
      call: launch.call,
      state: killed ? "stopped" : "done",
      ...(report === undefined ? {} : { report }),
    });
  }
  return { turns: { ...turns, launched }, events };
}

/** The plan a call of `agy`'s steps tool says, where Matter can read it. */
function planOf(rawInput: unknown): Extract<EngineEvent, { kind: "plan" }>["steps"] | undefined {
  return Option.getOrUndefined(decodeSteps(rawInput))?.steps.map(({ title, status }) => ({
    content: title,
    status: status === "done" ? "completed" : status === "in_progress" ? "in_progress" : "pending",
  }));
}

const NOTHING = (turns: AgyTurns): Step => ({ turns, events: [] });

/** One update of `agy`'s, read in order, in the session's `folder`. */
export function step(turns: AgyTurns, update: SessionUpdate, folder: string): Step {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
    case "agent_thought_chunk": {
      const delta = update.content.text;
      if (update.content.type !== "text" || !delta) return NOTHING(turns);
      const thought = update.sessionUpdate === "agent_thought_chunk";
      // A thought frame alone never opens a synthetic turn; only reply text or a tool call can.
      if (thought && !turns.turn) return NOTHING(turns);
      const started = turns.turn ? NOTHING(turns) : begin(turns);
      const now = started.turns;
      const refused = !thought ? refusalOf(delta) : undefined;
      // Its words are Matter's to say, as the turn's failure.
      if (refused) return { turns: { ...now, refused, said: true }, events: started.events };
      const turn = now.turn as string;
      const same = now.message?.thought === thought ? now.message : null;
      const messages = same ? now.messages : now.messages + 1;
      const message = same ?? { id: `${turn}/m${messages}`, thought };
      return {
        turns: { ...now, messages, message, said: true, ...(thought ? {} : { declined: null }) },
        events: [
          ...started.events,
          thought
            ? { kind: "thought", turn, message: message.id, delta }
            : { kind: "text", turn, message: message.id, delta },
        ],
      };
    }
    case "tool_call":
    case "tool_call_update": {
      // Progress or completion for a command/schedule that outlived an earlier
      // prompt updates its original call with `turn: null` (so Turns.owns accepts
      // it) without opening a synthetic turn or polluting a newer turn's `open`.
      const bg =
        update.sessionUpdate === "tool_call_update" && !turns.calls.has(update.toolCallId)
          ? turns.outliving.get(update.toolCallId)
          : undefined;
      if (bg) {
        const report = presented(update, folder);
        const terminal = update.status === "completed" || update.status === "failed";
        const outliving = new Map(turns.outliving);
        const cmd = commandLine(update.rawInput) ?? bg.command;
        if (terminal) outliving.delete(update.toolCallId);
        else outliving.set(update.toolCallId, { ...bg, ...(cmd ? { command: cmd } : {}) });
        const commands = backgroundCommands(outliving, turns.turn);
        const bgNow = commands.length > 0;
        const events: EngineEvent[] = [{ kind: "tool", turn: null, call: bg.call, report }];
        if (terminal || cmd !== bg.command) {
          if (turns.background || bgNow) events.push({ kind: "commands", commands });
          if (turns.background && !bgNow) events.push({ kind: "background", running: false });
        }
        return { turns: { ...turns, outliving, background: bgNow }, events };
      }
      const known = turns.calls.get(update.toolCallId);
      // An update for a call this turn never started is dropped.
      if (!known && update.sessionUpdate === "tool_call_update") return NOTHING(turns);
      const started = turns.turn ? NOTHING(turns) : begin(turns);
      const now = started.turns;
      const turn = now.turn as string;
      const steps = update.name === STEPS_TOOL ? planOf(update.rawInput) : undefined;
      // The plan is what it shows; the call itself, once done, says it again.
      if (steps)
        return {
          turns: { ...now, message: null, said: true },
          events: [...started.events, { kind: "plan", turn, steps }],
        };
      const child = childOf(update.toolCallId);
      const launch = child ? (now.children.get(child) ?? "") : "";
      const owner = now.launched.get(launch);
      const call = known ?? `${turn}/${update.toolCallId}`;
      const open = new Set(now.open);
      const terminal = update.status === "completed" || update.status === "failed";
      if (terminal) open.delete(update.toolCallId);
      else open.add(update.toolCallId);
      const outliving = new Map(now.outliving);
      if (terminal) {
        outliving.delete(update.toolCallId);
      } else if (!owner) {
        const existing = outliving.get(update.toolCallId);
        const kind = existing?.kind ?? outlivingKind(update);
        const isDaemon =
          typeof update.rawInput === "object" &&
          update.rawInput !== null &&
          (update.rawInput as Record<string, unknown>).IsDaemon === true;
        if (isDaemon) outliving.delete(update.toolCallId);
        else if (kind) {
          const cmd = commandLine(update.rawInput) ?? existing?.command;
          outliving.set(update.toolCallId, {
            call,
            turn: existing?.turn ?? turn,
            kind,
            ...(cmd ? { command: cmd } : {}),
          });
        }
      }
      const launched = new Map(now.launched);
      const events: EngineEvent[] = [];
      if (owner && !owner.running) {
        launched.set(launch, { ...owner, running: true });
        events.push({ kind: "subagent", call: owner.call, state: "running", started: true });
      }
      const report = presented(update, folder);
      events.push({
        kind: "tool",
        turn,
        ...(owner ? { parent: owner.call } : {}),
        call,
        report,
      });
      if (update.name === LAUNCH_TOOL && !now.launched.has(update.toolCallId)) {
        const role = Option.getOrUndefined(decodeLaunch(update.rawInput))?.Role;
        launched.set(update.toolCallId, { call, running: true, reports: 0 });
        events.push({
          kind: "subagent",
          call,
          state: "running",
          ...(role ? { description: role } : {}),
          runs: { engine: "antigravity" },
        });
      }
      return {
        turns: {
          ...now,
          launched,
          outliving,
          calls: known ? now.calls : new Map(now.calls).set(update.toolCallId, call),
          open,
          questions:
            update.name === QUESTION_TOOL
              ? new Set(now.questions).add(update.toolCallId)
              : now.questions,
          // A subagent's call doesn't part the words its parent streams.
          message: owner ? now.message : null,
          said: true,
        },
        events: [...started.events, ...events],
      };
    }
    case "usage_update": {
      const reading: EngineEvent = { kind: "usage", used: update.used, size: update.size };
      if (!(turns.own && turns.said && turns.open.size === 0)) return { turns, events: [reading] };
      const done = ended(turns, { outcome: "completed" });
      return { turns: done.turns, events: [reading, ...done.events] };
    }
    default:
      return NOTHING(turns);
  }
}

/** A call `agy` asks about that it hasn't reported: reported first, as the
 * contract asks of a request that names a call, or nothing new when it has. */
export function asked(turns: AgyTurns, call: ToolCall, folder: string): Step & { call?: string } {
  const known = turns.calls.get(call.toolCallId);
  if (known || !turns.turn) return { ...NOTHING(turns), ...(known ? { call: known } : {}) };
  const reported = step(turns, { sessionUpdate: "tool_call", ...call }, folder);
  return { ...reported, call: reported.turns.calls.get(call.toolCallId) as string };
}

const tokens = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

/** What a prompt used, as `agy` answered it. */
function usageOf(answer: PromptEnded): TurnUsage | undefined {
  const usage = answer.usage;
  if (!usage) return undefined;
  const input = tokens(usage.inputTokens);
  const output = tokens(usage.outputTokens);
  const optional = {
    thoughtTokens: tokens(usage.thoughtTokens),
    cachedReadTokens: tokens(usage.cachedReadTokens),
    cachedWriteTokens: tokens(usage.cachedWriteTokens),
  };
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: tokens(usage.totalTokens) || input + output,
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value > 0)),
  };
}

/** How a prompt's turn ended, from `agy`'s answer to it. */
export function turnEnd(
  answer: PromptEnded,
  refused: Refusal | null = null,
  declined: string | null = null,
  quotaFailure?: Extract<TurnEnd, { outcome: "failed" }>,
): TurnEnd {
  const usage = usageOf(answer);
  const used = usage ? { usage } : {};
  if (answer.stopReason === "cancelled") return { outcome: "cancelled", ...used };
  if (refused && answer.stopReason === "end_turn")
    return {
      outcome: "failed",
      cause: "toolsRefused",
      ...(refused.tool ? { tool: refused.tool } : {}),
      report: refused.report,
    };
  if (quotaFailure) return quotaFailure;
  switch (answer.stopReason) {
    case "max_tokens":
    case "max_turn_requests":
      return { outcome: "completed", limit: "length", ...used };
    case "refusal":
      return {
        outcome: "failed",
        cause: "usageLimit",
        report: "Antigravity stopped with refusal (quota exhausted)",
      };
    default:
      return { outcome: "completed", ...used, ...(declined === null ? {} : { declined }) };
  }
}
