import { randomUUID } from "node:crypto";
import type { EngineEvent, ReportedImage, ToolReport, TurnEnd } from "./engine.ts";
import type { PiRecord } from "./pi-rpc.ts";
import { shownPath } from "./shown-path.ts";

/**
 * What one Pi session reports, as Matter's events: a pure step per record,
 * so the driver only feeds it and acts on what it says.
 *
 * A Matter turn is one Pi run, from its `agent_start` to its
 * `agent_settled`, which comes once Pi will not go on by itself (retries,
 * compaction, queued messages): Pi's own `turn_start` is one model call and
 * stays inside. A call's ID is Pi's, qualified by its turn, since nothing in
 * Pi keeps a model from using one ID twice in a session. Tool output is
 * cumulative in Pi, so each update replaces the call's output.
 */
export interface PiTurns {
  /** The turn running now. */
  readonly turn: string | null;
  /** Matter's turn whose prompt Pi took to start a run, which the next
   * `agent_start` is. */
  readonly prompted: string | null;
  /** Matter's turn whose prompt Pi handled while a run of its own went on:
   * started and ended as that run ends, since turns never overlap. */
  readonly handled: string | null;
  readonly messages: number;
  /** The assistant message streaming now. */
  readonly message: string | null;
  /** The turn's calls, by Pi's ID. */
  readonly calls: ReadonlyMap<string, string>;
  /** How the turn's last answer stopped, and Pi's words when it failed. */
  readonly stop: { readonly reason: string; readonly error?: string } | null;
  readonly usage: Usage | null;
  /** Matter's gate said, as the turn's run started, that Pi couldn't renew
   * the sign-in of the model's provider (Pi's own code for it, `oauth`). */
  readonly signInFailure: { readonly cause: "signedOut"; readonly signInProvider?: string } | null;
}

interface Usage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly reasoning: number;
}

export const NO_TURN: PiTurns = {
  turn: null,
  prompted: null,
  handled: null,
  messages: 0,
  message: null,
  calls: new Map(),
  stop: null,
  usage: null,
  signInFailure: null,
};

/** What a record did: the events it reports, and what the driver does next. */
export interface Step {
  readonly turns: PiTurns;
  readonly events: readonly EngineEvent[];
  /** The turn whose prompt it started. */
  readonly started?: string;
  /** Pi settled the turn: the driver ends it once it read the checkpoint. */
  readonly settled?: { readonly turn: string; readonly aborted: boolean };
}

const field = (record: unknown, key: string): unknown =>
  typeof record === "object" && record !== null ? (record as PiRecord)[key] : undefined;
const text = (record: unknown, key: string): string | undefined => {
  const value = field(record, key);
  return typeof value === "string" ? value : undefined;
};
const count = (record: unknown, key: string): number => {
  const value = field(record, key);
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
};

/** The call's ID as Matter knows it: Pi's, within its turn. */
const callId = (turn: string, call: string) => `${turn}/${call}`;

/** A call's title, kind and input from its tool and input, as Pi's own tools
 * take them: its title names a path in `folder` from there, its locations
 * the whole path. */
export function presented(tool: string, input: unknown, folder: string): ToolReport {
  const path = text(input, "path");
  const where = path && shownPath(path, folder);
  const shown = JSON.stringify(input ?? {});
  switch (tool) {
    case "bash":
    case "powershell": {
      const command = text(input, "command");
      return { title: command ?? "Run a command", toolKind: "execute", input: command ?? shown };
    }
    case "read":
      return {
        title: where ? `Read ${where}` : "Read a file",
        toolKind: "read",
        input: shown,
        ...(path ? { locations: [{ path }] } : {}),
      };
    case "edit":
    case "write":
      return {
        title: `${tool === "edit" ? "Edit" : "Write"}${where ? ` ${where}` : ""}`,
        toolKind: "edit",
        input: shown,
        ...(path ? { locations: [{ path }] } : {}),
      };
    case "grep":
    case "find":
    case "ls": {
      // As OpenCode's read: what it does, in a person's words, never the tool's name.
      const pattern = text(input, "pattern");
      const title =
        tool === "ls"
          ? where
            ? `List ${where}`
            : "List files"
          : pattern
            ? `${tool === "grep" ? "Search" : "Find"} ${pattern}${where ? ` in ${where}` : ""}`
            : tool === "grep"
              ? "Search files"
              : "Find files";
      return { title, toolKind: "search", input: shown };
    }
    // Pi loading the tools it was told of by name, as Claude's ToolSearch reads.
    case "tool_search":
      return { title: "Find tools", toolKind: "search", input: shown };
    default:
      return { title: tool, toolKind: "other", input: shown };
  }
}

/** A tool result's words and pictures, in order. */
function resultOf(result: unknown): Pick<ToolReport, "output" | "images"> {
  const content = field(result, "content");
  if (!Array.isArray(content)) return {};
  const words: string[] = [];
  const images: ReportedImage[] = [];
  for (const part of content) {
    const kind = text(part, "type");
    const data = text(part, "data");
    if (kind === "text") words.push(text(part, "text") ?? "");
    else if (kind === "image" && data) images.push({ base64: data });
  }
  return { output: words.join(""), ...(images.length > 0 ? { images } : {}) };
}

const addUsage = (sum: Usage | null, usage: unknown): Usage => ({
  input: (sum?.input ?? 0) + count(usage, "input"),
  output: (sum?.output ?? 0) + count(usage, "output"),
  cacheRead: (sum?.cacheRead ?? 0) + count(usage, "cacheRead"),
  cacheWrite: (sum?.cacheWrite ?? 0) + count(usage, "cacheWrite"),
  reasoning: (sum?.reasoning ?? 0) + count(usage, "reasoning"),
});

/** How the turn ended, from how Pi settled it and how its last answer stopped. */
export function turnEnd(turns: PiTurns, aborted: boolean, checkpoint?: string): TurnEnd {
  const usage = turns.usage && {
    inputTokens: turns.usage.input + turns.usage.cacheRead + turns.usage.cacheWrite,
    outputTokens: turns.usage.output,
    totalTokens:
      turns.usage.input + turns.usage.cacheRead + turns.usage.cacheWrite + turns.usage.output,
    ...(turns.usage.reasoning > 0 ? { thoughtTokens: turns.usage.reasoning } : {}),
    ...(turns.usage.cacheRead > 0 ? { cachedReadTokens: turns.usage.cacheRead } : {}),
    ...(turns.usage.cacheWrite > 0 ? { cachedWriteTokens: turns.usage.cacheWrite } : {}),
  };
  if (aborted || turns.stop?.reason === "aborted")
    return { outcome: "cancelled", ...(usage ? { usage } : {}) };
  // Pi's answer failed, in Pi's words (its `errorMessage`): a sign-in Pi
  // couldn't renew, as the gate said, or else the model's failure.
  if (turns.stop?.reason === "error") {
    const said = turns.stop.error;
    return {
      outcome: "failed",
      ...(turns.signInFailure ?? { model: true as const }),
      ...(said ? { said, report: said } : {}),
    };
  }
  return {
    outcome: "completed",
    ...(turns.stop?.reason === "length" ? { limit: "length" as const } : {}),
    ...(usage ? { usage } : {}),
    ...(checkpoint ? { checkpoint } : {}),
  };
}

/** The turn's end reported, and nothing of it left: a prompt Pi handled
 * meanwhile is a turn of its own right after. */
export function ended(turns: PiTurns, end: TurnEnd): Step {
  const events: EngineEvent[] = turns.turn ? [{ kind: "turn-ended", turn: turns.turn, end }] : [];
  const rest = { ...NO_TURN, messages: turns.messages, prompted: turns.prompted };
  return turns.handled
    ? { turns: rest, events: [...events, ...handledTurn(turns.handled)], started: turns.handled }
    : { turns: rest, events };
}

const handledTurn = (turn: string): EngineEvent[] => [
  { kind: "turn-started", turn },
  { kind: "turn-ended", turn, end: { outcome: "completed" } },
];

const NOTHING = (turns: PiTurns): Step => ({ turns, events: [] });

/** Matter's records of what Pi answered a prompt, put among Pi's records
 * where its response came (`PiConnection.inline`), so they fall between what
 * Pi wrote before it and after: `STARTED`, the run Pi starts next is the
 * prompt's turn; `HANDLED`, Pi took it as a command with no run of its own,
 * a turn started and ended there. A run a command starts by itself comes
 * after, and is Pi's. */
export const STARTED = "matter_started";
export const HANDLED = "matter_handled";

/** One record of Pi's, read in order, in the session's `folder`. */
export function step(turns: PiTurns, record: PiRecord, folder: string): Step {
  const turn = turns.turn;
  switch (record.type) {
    case STARTED: {
      const id = text(record, "turn");
      return id ? NOTHING({ ...turns, prompted: id }) : NOTHING(turns);
    }
    case HANDLED: {
      const id = text(record, "turn");
      if (!id) return NOTHING(turns);
      if (turn) return NOTHING({ ...turns, handled: id });
      return { turns, events: handledTurn(id), started: id };
    }
    case "agent_start": {
      if (turn) return NOTHING(turns);
      const id = turns.prompted ?? randomUUID();
      return {
        turns: {
          ...turns,
          turn: id,
          prompted: null,
        },
        events: [{ kind: "turn-started", turn: id }],
        ...(turns.prompted ? { started: id } : {}),
      };
    }
    case "agent_settled":
      return turn
        ? { turns, events: [], settled: { turn, aborted: field(record, "aborted") === true } }
        : NOTHING(turns);
    case "message_start": {
      if (!turn || text(field(record, "message"), "role") !== "assistant") return NOTHING(turns);
      const messages = turns.messages + 1;
      return NOTHING({ ...turns, messages, message: `${turn}/m${messages}` });
    }
    case "message_update": {
      const update = field(record, "assistantMessageEvent");
      const delta = text(update, "delta");
      const kind = text(update, "type");
      if (!turn || !turns.message || !delta) return NOTHING(turns);
      if (kind === "text_delta")
        return { turns, events: [{ kind: "text", turn, message: turns.message, delta }] };
      if (kind === "thinking_delta")
        return { turns, events: [{ kind: "thought", turn, message: turns.message, delta }] };
      return NOTHING(turns);
    }
    case "message_end": {
      const message = field(record, "message");
      if (!turn || text(message, "role") !== "assistant") return NOTHING(turns);
      const reason = text(message, "stopReason") ?? "stop";
      const error = text(message, "errorMessage");
      return NOTHING({
        ...turns,
        message: null,
        stop: { reason, ...(error ? { error } : {}) },
        usage: addUsage(turns.usage, field(message, "usage")),
      });
    }
    case "tool_execution_start": {
      const call = text(record, "toolCallId");
      const tool = text(record, "toolName");
      if (!turn || !call || !tool) return NOTHING(turns);
      const id = callId(turn, call);
      return {
        turns: { ...turns, calls: new Map(turns.calls).set(call, id) },
        events: [
          {
            kind: "tool",
            turn,
            call: id,
            report: { ...presented(tool, field(record, "args"), folder), status: "in_progress" },
          },
        ],
      };
    }
    case "tool_execution_update":
    case "tool_execution_end": {
      const call = text(record, "toolCallId");
      const id = call && turns.calls.get(call);
      if (!turn || !call || !id) return NOTHING(turns);
      if (record.type === "tool_execution_update")
        return {
          turns,
          events: [
            { kind: "tool", turn, call: id, report: resultOf(field(record, "partialResult")) },
          ],
        };
      const failed = field(record, "isError") === true;
      return {
        turns,
        events: [
          {
            kind: "tool",
            turn,
            call: id,
            report: {
              ...resultOf(field(record, "result")),
              status: failed ? "failed" : "completed",
            },
          },
        ],
      };
    }
    case "compaction_start":
      return {
        turns,
        events: [
          {
            kind: "compaction",
            turn,
            state: "running",
            trigger: text(record, "reason") === "manual" ? "manual" : "auto",
          },
        ],
      };
    case "compaction_end": {
      const result = field(record, "result");
      const done = typeof result === "object" && result !== null;
      const before = count(result, "tokensBefore");
      const after = count(result, "estimatedTokensAfter");
      return {
        turns,
        events: [
          {
            kind: "compaction",
            turn,
            state: done ? "done" : "failed",
            trigger: text(record, "reason") === "manual" ? "manual" : "auto",
            ...(done && before > 0 ? { before } : {}),
            ...(done && after > 0 ? { after } : {}),
          },
        ],
      };
    }
    // The turn's state until its next step: Pi says what failed only in
    // words, so what it hit is a problem.
    case "auto_retry_start":
      return { turns, events: [{ kind: "retrying", unreachable: false }] };
    default:
      return NOTHING(turns);
  }
}
