import type {
  FastModeDisabledReason,
  NonNullableUsage,
  SDKAssistantMessageError,
  SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { AgentFailureCause, TurnUsage } from "../../sdk/agent-entries.ts";
import type { JsonValue } from "../../sdk/json.ts";
import type { EngineEvent, McpApp, SteerOutcome, TurnEnd } from "./engine.ts";

/** What the stream says besides events: what became of Matter's prompts
 * that never ran, of each steered message, and of Matter's commands. */
export interface StreamHost {
  event(event: EngineEvent): void;
  /** Matter's prompt for `turn` never ran: Stop took it back
   * (`ENGINE_REFUSED`), or the engine ended first (`ENGINE_ENDED`). */
  promptDropped(turn: string, code: "ENGINE_REFUSED" | "ENGINE_ENDED", reason: string): void;
  /** What the engine did with a steered message; `later` once the turn of
   * its own it runs as has started. */
  steerSettled(message: string, outcome: SteerOutcome["kind"]): void;
  /** A message Matter sent the engine of its own (`/compact`) was answered. */
  commandEnded(uuid: string, end: TurnEnd): void;
  log(text: string): void;
  /** The MCP App an MCP tool's server declares for it, by Claude's name for
   * the tool: now, or through `found` once known. */
  appOf?(tool: string, found: (app: McpApp) => void): McpApp | undefined;
  /** A model in Claude Code's list, by the id the API answered with: its
   * name, and the efforts it runs at (none when it takes no effort). */
  modelOf?(id: string): { name: string; efforts: readonly string[] } | undefined;
}

/** What a subagent call names of how it runs, read only for its effort. */
export const subagentCall = Schema.Struct({
  effort: Schema.optional(Schema.String),
  subagent_type: Schema.optional(Schema.String),
});

/** Where work belongs: its turn (`null` outside any), and the call of the
 * subagent that did it. */
export interface Owner {
  turn: string | null;
  parent?: string;
}

/** A message Matter wrote to the engine, by the uuid it was sent with, until
 * the engine is done with it. */
export type Sent =
  | { kind: "prompt"; turn: string }
  /** `taken` once the engine took it in, or once the turn it was sent into
   * ended without it (`later`), and `turn` once it runs as a turn of its own. */
  | { kind: "steer"; message: string; into: string; taken?: "joined" | "later"; turn?: string }
  | { kind: "command" };

export interface Call {
  turn: string | null;
  parent?: string;
  name: string;
  input: unknown;
  /** An MCP call's app, and its result as its app reads it, once each is known. */
  app?: McpApp;
  result?: JsonValue;
  /** The person said no to its permission: its error result is their answer. */
  declined?: true;
  /** The subagent it started. Such a call stays for the session, since its
   * subagent's work names it as its parent, a resumed run's too; any other
   * goes once its result came. */
  task?: string;
}

/** A subagent by its task, which a resumed run keeps: the call that started
 * it, and the run Matter shows. */
export interface Subagent {
  call: string;
  /** Run IDs sort in the order their runs opened; a frame naming an earlier
   * one than this is late, and dropped. */
  run?: string;
  running: boolean;
  /** The effort its call asked for, shown once its model is known to run at it. */
  asked?: string;
  /** Its first reply named its model. */
  modelled?: true;
}

/** The model Claude Code names on a message it wrote itself, which no model answered. */
export const SYNTHETIC_MODEL = "<synthetic>";

/** Whether a frame of `run` comes from a run before the one shown. */
export const late = (subagent: Subagent, run: string | undefined) =>
  run !== undefined && subagent.run !== undefined && run < subagent.run;

/** One text or thinking block of an assistant message: the deltas streamed
 * so far, until the completed block arrives and only what they missed is
 * reported. */
export interface Block {
  type: "text" | "thinking";
  /** The `message` of its events: one per block, never reused. */
  key: string;
  text: string;
  /** Where the stream put it; unset for a block that arrived whole. */
  index?: number;
  done: boolean;
}

/** Claude Code's own name for the main thread, as the key of its stream. */
export const MAIN = "";

const thinkingUsage = Schema.Struct({
  output_tokens_details: Schema.Struct({
    thinking_tokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
});

/** A turn's tokens: its own, as the result reports them, not the session's. */
function turnUsage(usage: NonNullableUsage): TurnUsage {
  const read = usage.cache_read_input_tokens;
  const written = usage.cache_creation_input_tokens;
  const thinking = Option.getOrUndefined(Schema.decodeUnknownOption(thinkingUsage)(usage));
  return {
    totalTokens: usage.input_tokens + read + written + usage.output_tokens,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    ...(thinking !== undefined
      ? { thoughtTokens: thinking.output_tokens_details.thinking_tokens }
      : {}),
    cachedReadTokens: read,
    cachedWriteTokens: written,
  };
}

/** Claude Code's words for an API failure that is the model's: its server
 * failed, or the model chosen isn't there. */
export const MODEL_FAILURES: readonly (SDKAssistantMessageError | undefined)[] = [
  "server_error",
  "model_not_found",
];

/** The cause Claude Code's word for an API failure names, among those
 * Matter names: it puts the word on the message it writes for one. Its rate
 * limit is the plan's usage limit when the plan's latest reading
 * (`rate_limit_event`) says it is reached, and otherwise too many requests
 * for now, as an API key's or a cloud's limit is. */
export function causeOf(
  error: SDKAssistantMessageError | undefined,
  planReached: boolean,
): AgentFailureCause | undefined {
  switch (error) {
    case "overloaded":
      return "overloaded";
    case "rate_limit":
      return planReached ? "usageLimit" : "rateLimited";
    case "authentication_failed":
      return "signedOut";
    default:
      return undefined;
  }
}

/** How a result ended its turn. A turn cut short (Stop, or a message that
 * preempted it) ends cancelled, whoever asked. `cause`: what the API failure
 * the turn met names (`causeOf`). */
/** Why a turn failed, as its end says it (`TurnEnd`). */
export type TurnFailure = Pick<
  Extract<TurnEnd, { outcome: "failed" }>,
  "cause" | "resetsAt" | "model" | "denied" | "said"
>;

export function turnEnd(
  result: SDKResultMessage,
  stopping: boolean,
  failure?: TurnFailure,
): TurnEnd {
  const usage = turnUsage(result.usage);
  const fast = result.fast_mode_state === "on" ? { fast: true as const } : {};
  const aborted =
    result.terminal_reason === "aborted_streaming" || result.terminal_reason === "aborted_tools";
  if (aborted || (stopping && result.subtype === "error_during_execution"))
    return { outcome: "cancelled", usage, ...fast };
  // A model's failure goes without the result's words: they are the API's, raw.
  const failed = (report: string): TurnEnd => ({ outcome: "failed", ...failure, report });
  if (result.subtype !== "success") return failed(result.errors.join("\n") || result.subtype);
  if (result.is_error) return failed(result.result || "The turn failed");
  if (result.stop_reason === "max_tokens")
    return { outcome: "completed", limit: "length", usage, ...fast };
  if (result.stop_reason === "refusal")
    return { outcome: "completed", limit: "refusal", usage, ...fast };
  return { outcome: "completed", usage, ...fast };
}

export const SUBAGENT_ENDS = { completed: "done", failed: "failed", stopped: "stopped" } as const;

/** What the engine's notifications say in words for here, by their keys; its own
 * name a key of its terminal, which does nothing in Matter. */
export const NOTIFICATIONS: Record<string, string> = {
  // The key covers a hook that failed and one that sent the agent back to work.
  "stop-hook-error": "A Stop hook from your Claude Code settings or a plugin reported an error.",
};

/** Why Fast mode went off, in words the person can act on; a reason missing
 * here (the start of every session, one still resolving, one unknown) says
 * nothing worth telling. */
export const FAST_OFF: Partial<Record<FastModeDisabledReason, string>> = {
  free: "not available on the free plan",
  extra_usage_disabled: "it needs extra usage turned on for this account",
  model_not_allowed: "not available for the selected model",
  not_first_party: "not available on this API provider",
  disabled_by_env: "turned off by the environment",
  network_error: "its availability couldn't be checked",
  preference: "turned off by your organization",
};
