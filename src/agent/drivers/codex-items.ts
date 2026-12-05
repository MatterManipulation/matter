import * as Schema from "effect/Schema";
import type { AgentFailureCause, TurnUsage } from "../../sdk/agent-entries.ts";
import { parse } from "./codex-decode.ts";
import * as codex from "./codex-schemas.ts";
import type { ReportedImage, ToolReport, TurnEnd } from "./engine.ts";
import { shownPath } from "./shown-path.ts";
export const NO_TOKENS: codex.Tokens = {
  totalTokens: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0,
};
const TOOL_STATUS = {
  inProgress: "in_progress",
  completed: "completed",
  failed: "failed",
  declined: "declined",
  interrupted: "cancelled",
} as const satisfies Record<codex.ItemStatus, ToolReport["status"]>;
const AGENT_CALLS: Record<string, string> = {
  spawnAgent: "Start a subagent",
  sendInput: "Message a subagent",
  sendMessage: "Message a subagent",
  followupTask: "Give a subagent more work",
  resumeAgent: "Resume a subagent",
  wait: "Wait for subagents",
  interruptAgent: "Stop a subagent",
  closeAgent: "Close a subagent",
  listAgents: "List subagents",
};
/** A command as Codex parsed it: one action reads as itself, several as the
 * command whole. */
export function commandTitle(
  command: string,
  actions: readonly codex.CommandAction[],
  folder: string,
): string {
  const action = actions.length === 1 ? actions[0] : undefined;
  if (!action) return command;
  return action.path
    ? action.command.replaceAll(action.path, shownPath(action.path, folder))
    : action.command;
}
/** What a command does, from the actions Codex parsed it into. */
function commandKind(actions: readonly codex.CommandAction[]): ToolReport["toolKind"] {
  if (actions.length === 0) return "execute";
  if (actions.every((action) => action.type === "read")) return "read";
  if (actions.every((action) => action.type === "search" || action.type === "listFiles"))
    return "search";
  return "execute";
}
/** A tool call's item as Matter shows it: every field the item says now. */
export function toolReport(item: codex.Item, folder: string): ToolReport {
  switch (item.type) {
    case "commandExecution":
      return {
        title: commandTitle(item.command, item.commandActions, folder),
        status: TOOL_STATUS[item.status],
        toolKind: commandKind(item.commandActions),
        input: item.command,
        ...(item.aggregatedOutput !== null ? { output: item.aggregatedOutput } : {}),
        locations: item.commandActions.flatMap((action) =>
          action.type === "read" && action.path ? [{ path: action.path }] : [],
        ),
      };
    case "fileChange": {
      const paths = item.changes.map((change) =>
        change.kind.type === "update" && change.kind.move_path
          ? change.kind.move_path
          : change.path,
      );
      return {
        title: paths.map((path) => shownPath(path, folder)).join(", "),
        status: TOOL_STATUS[item.status],
        toolKind: item.changes.every((change) => change.kind.type === "delete")
          ? "delete"
          : item.changes.some((change) => change.kind.type === "update" && change.kind.move_path)
            ? "move"
            : "edit",
        locations: paths.map((path) => ({ path })),
        diffs: item.changes.flatMap(diffsOf),
      };
    }
    case "mcpToolCall": {
      return {
        title: item.tool,
        status: TOOL_STATUS[item.status],
        toolKind: "other",
        mcp: { server: item.server, tool: item.tool },
        input: JSON.stringify(item.arguments),
        ...(item.error
          ? { output: item.error.message }
          : item.result
            ? { output: textsOf(item.result.content) }
            : {}),
        ...(item.result && imagesOf(item.result.content)),
        // The server's result whole, for an app of its.
        ...(item.result
          ? {
              result: {
                content: item.result.content,
                ...(item.result.structuredContent == null
                  ? {}
                  : { structuredContent: item.result.structuredContent }),
                ...(item.result._meta == null ? {} : { _meta: item.result._meta }),
              },
            }
          : {}),
      };
    }
    case "collabAgentToolCall":
      return {
        title: AGENT_CALLS[item.tool] ?? item.tool,
        status: TOOL_STATUS[item.status],
        toolKind: "other",
        ...(item.tool === "wait" ? { waitsForSubagents: true as const } : {}),
        ...(item.prompt ? { input: item.prompt } : {}),
      };
    case "subAgentActivity":
      return { title: agentName(item.agentPath), toolKind: "other" };
    case "webSearch":
      return { title: item.query, toolKind: "fetch" };
    case "imageView":
      return {
        title: shownPath(item.path, folder),
        toolKind: "read",
        locations: [{ path: item.path }],
        images: [{ path: item.path }],
      };
    case "imageGeneration": {
      const failed = item.failure !== null || item.status === "failed";
      const image = item.result
        ? { base64: item.result, made: true as const }
        : item.savedPath
          ? { path: item.savedPath, made: true as const }
          : undefined;
      return {
        title: "Generate an image",
        toolKind: "other",
        ...(item.revisedPrompt ? { input: item.revisedPrompt } : {}),
        ...(failed ? { status: "failed" } : {}),
        ...(item.failure?.type === "usageLimitExceeded"
          ? { output: "The usage limit for generating images was reached." }
          : {}),
        ...(image ? { images: [image] } : {}),
      };
    }
    default:
      return {};
  }
}
/** A subagent's name: the last part of its path among the session's agents. */
export function agentName(path: string): string {
  const name = path
    .slice(path.lastIndexOf("/") + 1)
    .replace(/[_-]+/g, " ")
    .trim();
  return name.charAt(0).toUpperCase() + name.slice(1);
}
const imagePart = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.NonEmptyString,
});
/** The pictures among an MCP result's parts, in order. */
function imagesOf(parts: readonly unknown[]): {
  images?: ReportedImage[];
} {
  const images = parts.flatMap((part) => {
    const image = parse(imagePart, part);
    return image.success ? [{ base64: image.data.data }] : [];
  });
  return images.length ? { images } : {};
}
/** The texts among a tool result's parts, one after another. */
function textsOf(parts: readonly unknown[]): string {
  return parts
    .flatMap((part) =>
      part && typeof part === "object" && "text" in part && typeof part.text === "string"
        ? [part.text]
        : [],
    )
    .join("\n");
}
/** A file change as before-and-after texts: a new file's whole content, a
 * deleted file's, or each hunk of an update's unified diff. */
export function diffsOf(change: codex.FileChange): NonNullable<ToolReport["diffs"]> {
  if (change.kind.type === "add") return [{ path: change.path, before: null, after: change.diff }];
  if (change.kind.type === "delete") return [{ path: change.path, before: change.diff, after: "" }];
  const path = change.kind.move_path ?? change.path;
  const hunks: {
    before: string[];
    after: string[];
    last: string;
  }[] = [];
  for (const line of change.diff.split("\n")) {
    if (line.startsWith("@@")) {
      hunks.push({ before: [], after: [], last: " " });
      continue;
    }
    const hunk = hunks.at(-1);
    if (!hunk) continue;
    const sign = line[0];
    if (sign === "\\") {
      // "\ No newline at end of file": the line before it ends without one.
      if (hunk.last !== "+") unend(hunk.before);
      if (hunk.last !== "-") unend(hunk.after);
      continue;
    }
    if (sign !== " " && sign !== "-" && sign !== "+") continue;
    if (sign !== "+") hunk.before.push(`${line.slice(1)}\n`);
    if (sign !== "-") hunk.after.push(`${line.slice(1)}\n`);
    hunk.last = sign;
  }
  return hunks.map((hunk) => ({ path, before: hunk.before.join(""), after: hunk.after.join("") }));
}
/** Whether a notification is a user message sent under this client ID. */
export function sentUnder(params: unknown, clientId: string): boolean {
  const notice = parse(codex.itemNotice, params);
  return (
    notice.success &&
    notice.data.item.type === "userMessage" &&
    notice.data.item.clientId === clientId
  );
}
function unend(lines: string[]) {
  const last = lines.at(-1);
  if (last !== undefined) lines[lines.length - 1] = last.slice(0, -1);
}
export function sameTokens(a: codex.Tokens, b: codex.Tokens | undefined): boolean {
  return b !== undefined && (Object.keys(a) as (keyof codex.Tokens)[]).every((k) => a[k] === b[k]);
}
export function summed(a: codex.Tokens | undefined, b: codex.Tokens): codex.Tokens {
  if (!a) return { ...b };
  return Object.fromEntries(
    (Object.keys(b) as (keyof codex.Tokens)[]).map((key) => [key, a[key] + b[key]]),
  ) as codex.Tokens;
}
/** A turn's tokens as Matter records them: input without what the cache held. */
export function usageOf(spent: codex.Tokens): TurnUsage {
  return {
    totalTokens: spent.totalTokens,
    inputTokens: Math.max(
      0,
      spent.inputTokens - spent.cachedInputTokens - spent.cacheWriteInputTokens,
    ),
    outputTokens: spent.outputTokens,
    thoughtTokens: spent.reasoningOutputTokens,
    cachedReadTokens: spent.cachedInputTokens,
    cachedWriteTokens: spent.cacheWriteInputTokens,
  };
}
/** The cause Codex's own code for a turn's failure names, among those Matter names. */
function causeOf(info: unknown): AgentFailureCause | undefined {
  switch (info) {
    case "serverOverloaded":
      return "overloaded";
    case "usageLimitExceeded":
      return "usageLimit";
    case "rateLimitExceeded":
      return "rateLimited";
    case "contextWindowExceeded":
      return "contextFull";
    case "unauthorized":
      return "signedOut";
    default:
      return undefined;
  }
}
/** Codex's codes for a model it couldn't reach, or whose answer broke off. */
const MODEL_UNREACHED = [
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
] as const;
/** Whether Codex's code for a turn's failure says its model failed it. */
const modelFailed = (info: unknown) =>
  typeof info === "object" && info !== null && MODEL_UNREACHED.some((code) => code in info);
/** HTTP's status for too many requests. */
const TOO_MANY_REQUESTS = 429;
/** Codex's code for retries spent, whose last answer was HTTP 429. */
const spentOn429 = Schema.is(
  Schema.Struct({
    responseTooManyFailedAttempts: Schema.Struct({
      httpStatusCode: Schema.Literal(TOO_MANY_REQUESTS),
    }),
  }),
);
/** OpenAI's refusal of a model for a ChatGPT account. Codex has no code of
 * its own for it (`other`) and passes OpenAI's answer on whole as its words,
 * `{"detail":"The '<model>' model is not supported when using Codex with a
 * ChatGPT account."}`: those words are the one sign of it. */
const REFUSED_FOR_ACCOUNT = /model is not supported when using Codex with a ChatGPT account/;
/** What Codex said of an error, with its own code, for the log. */
export function saidOf(error: codex.TurnError): string {
  const info = error.codexErrorInfo === undefined ? [] : [JSON.stringify(error.codexErrorInfo)];
  return [error.message, error.additionalDetails, ...info].filter(Boolean).join("\n");
}
/** A turn Codex ended as failed: the cause its code names, a usage limit
 * with when the plan's limit resets (`planReset`), and its words for the log.
 * Retries spent on HTTP 429 are the plan's usage limit while its limit reads
 * reached (`planReached`), and too many requests for now otherwise. */
export function failedTurn(
  error: codex.TurnError | null,
  planReset?: number,
  planReached = false,
): TurnEnd {
  const info = error?.codexErrorInfo;
  const cause =
    causeOf(info) ?? (spentOn429(info) ? (planReached ? "usageLimit" : "rateLimited") : undefined);
  const refused = !cause && error !== null && REFUSED_FOR_ACCOUNT.test(error.message);
  const model = refused || (!cause && error !== null && modelFailed(error.codexErrorInfo));
  // Its words, where the person acts on them: the model's failure, a sign-in,
  // or a failure whose code Matter doesn't name, which only its words explain.
  // OpenAI's answer refusing the model is no words for the person.
  const said =
    !refused && (model || cause === "signedOut" || cause === undefined) && error?.message
      ? error.message
      : undefined;
  return {
    outcome: "failed",
    ...(cause ? { cause } : {}),
    ...(model ? { model: true as const } : {}),
    ...(refused ? { denied: true as const } : {}),
    ...(said ? { said } : {}),
    ...(cause === "usageLimit" && planReset !== undefined ? { resetsAt: planReset } : {}),
    report: (error && saidOf(error)) || "Codex ended the turn as failed",
  };
}
