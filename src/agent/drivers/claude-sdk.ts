import type {
  ModelInfo,
  Options,
  PermissionMode,
  PermissionResult,
  Query,
  SDKControlInterruptResponse,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type { Command } from "../../sdk/agent-commands.ts";
import { DEFAULT_CHOICE, MODEL_OPTION } from "../../sdk/agent-state.ts";
import { ACCESS_NAMES, ENGINES, PLAN_DESCRIPTION } from "../engines.ts";
import type { ClaudeStream } from "./claude-stream.ts";
import type {
  Catalogue,
  EngineMode,
  EngineStartFailed,
  InputPart,
  Speaker,
  Use,
} from "./engine.ts";
import { effortName } from "./engine.ts";

/** The functions of the SDK the driver calls, from the copy Matter fetched
 * (`src/agent/claude-sdk-fetch.ts`): Matter ships no SDK, and imports only
 * its types. */
export interface Sdk {
  query(params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }): Engine;
  /** Undefined when Claude Code keeps no such session for the folder. */
  getSessionInfo(id: string, options: { dir: string }): Promise<object | undefined>;
}
declare const signedIn: unique symbol;
/** That Claude said someone is signed in, read just before: only Claude's
 * driver makes one, from the answer it read (`claude.ts`). */
export interface SignedIn {
  readonly [signedIn]: true;
}

/** Where the driver gets the SDK (`makeClaudeSdk`). */
export interface SdkSource {
  /** The copy at hand, loaded; none where there isn't one. It never
   * downloads, nor waits for a download under way. */
  readonly here: Effect.Effect<Option.Option<Sdk>>;
  /** The one way the SDK is downloaded: the copy at hand, else the pinned
   * version downloaded, for the person's `use` and only once someone is
   * `signedIn`. The agent's view says what it does meanwhile. */
  readonly download: (use: Use, signedIn: SignedIn) => Effect.Effect<Sdk, EngineStartFailed>;
}

/** Where Claude Code reads the agent's token, as it expands in its MCP config:
 * the SDK passes that config on the command line, which `ps` shows to every
 * account on the computer, and a process's environment only to its own. */
export const TOKEN_VARIABLE = "MATTER_AGENT_TOKEN";

/** The interrupt as the SDK sends it: its request declares `cancel_queued`,
 * though `Query.interrupt`'s own type doesn't take the option yet. */
interface Interruptible {
  interrupt(options?: { cancelQueued?: boolean }): Promise<SDKControlInterruptResponse | undefined>;
}

/** What the driver uses of a running `query()`. */
export type Engine = AsyncIterable<SDKMessage> &
  Interruptible &
  Partial<McpCalls> &
  Pick<
    Query,
    | "initializationResult"
    | "stopTask"
    | "getContextUsage"
    | "setPermissionMode"
    | "setModel"
    | "applyFlagSettings"
    | "close"
    | "mcpServerStatus"
    | "reconnectMcpServer"
    | "readMcpResource"
  >;

/** Claude Code's `mcp_call`, one of its MCP servers' tools called without a
 * model turn: the SDK declares the request (`SDKControlMcpCallRequest`) and
 * sends it through `Query`'s own `request`, with no method of its own yet.
 * `result_not_for_model` asks for the server's result as it is, structured
 * content included, for a host that renders it. */
interface McpCalls {
  request(request: {
    subtype: "mcp_call";
    tool: string;
    arguments: Record<string, unknown>;
    result_not_for_model: true;
    /** The tool's own failure comes as its result, `isError`, in its words. */
    soft_error_result?: true;
  }): Promise<{ response?: unknown }>;
}

/** Claude Code's permission modes, most free first: Matter's three by the
 * names the person chose them by, and Claude's own two between. */
export const MODES = [
  { id: ENGINES.claude.modes.own, name: ACCESS_NAMES.own },
  { id: ENGINES.claude.modes.decides, name: ACCESS_NAMES.decides },
  { id: "acceptEdits", name: "Accept edits", description: "Edits files without asking" },
  { id: ENGINES.claude.modes.asks, name: ACCESS_NAMES.asks },
  { id: ENGINES.claude.readOnlyMode, name: "Plan", description: PLAN_DESCRIPTION },
] as const satisfies readonly (EngineMode & { id: PermissionMode })[];
export type Mode = (typeof MODES)[number]["id"];
export const isMode = (mode: string): mode is Mode => MODES.some((entry) => entry.id === mode);

/** A choice left to Claude Code: its own default model, or the model's own effort. */
export const DEFAULT = DEFAULT_CHOICE;

/** A model in Claude Code's list by the id the API answered with: its own
 * row, never "default", whose resolved id is the default model's too; its
 * name, and the efforts it runs at. */
export function modelOf(
  models: readonly ModelInfo[],
  id: string,
): { name: string; efforts: readonly string[] } | undefined {
  const row = models.find(
    (entry) => entry.value !== DEFAULT && (entry.resolvedModel === id || entry.value === id),
  );
  if (!row) return undefined;
  return {
    name: row.displayName,
    efforts: row.supportsEffort ? (row.supportedEffortLevels ?? []) : [],
  };
}
export const MODEL = MODEL_OPTION;
export const EFFORT = ENGINES.claude.effortOption;
/** The IDs saved sessions carry, as Claude's options were named before. */
export const FAST = "fast";
export const ON = "on";
export const OFF = "off";

/** A request the engine withdrew, or one past the session's close. */
export const WITHDRAWN: PermissionResult = {
  behavior: "deny",
  message: "The request was withdrawn.",
};

/** Matter's words and images, as one message, marked as the person's only when
 * they are: a report's data is never their word. Claude's engine (0.3.309) drops
 * `task-notification` from a local host, so it arrives unattributed, not stamped
 * as theirs and not framed as anyone else's; it is synthetic too, since Claude
 * Code 2.1.332 counts an unmarked message sent into a running turn as the
 * person's. `next` lets a steer join the running turn at its next step rather
 * than cut it short. */
export function userMessage(
  uuid: string,
  input: InputPart[],
  speaker: Speaker,
  priority?: "next",
): SDKUserMessage {
  return {
    type: "user",
    uuid: uuid as SDKUserMessage["uuid"],
    parent_tool_use_id: null,
    origin: speaker === "person" ? { kind: "human" } : { kind: "task-notification" },
    ...(speaker === "person" ? {} : { isSynthetic: true }),
    ...(priority ? { priority } : {}),
    message: {
      role: "user",
      content: input.map((part) =>
        part.kind === "text"
          ? { type: "text", text: part.text }
          : {
              type: "image",
              source: {
                type: "base64",
                media_type: part.mimeType as "image/png",
                data: part.data,
              },
            },
      ),
    },
  };
}

export function catalogueOf(
  models: ModelInfo[],
  modelId: string,
  effort: string,
  stream: ClaudeStream,
): Catalogue {
  // Claude Code's "default" row stands for a model of its own list, which it
  // names by id (`resolvedModel`): that row is the engine's own.
  const resolved = models.find((entry) => entry.value === DEFAULT)?.resolvedModel;
  const own = resolved
    ? models.find(
        (entry) =>
          entry.value !== DEFAULT && (entry.resolvedModel === resolved || entry.value === resolved),
      )?.value
    : undefined;
  const runs = modelId === DEFAULT ? own : modelId;
  const model =
    models.find((entry) => entry.value === runs) ?? models.find((entry) => entry.value === modelId);
  const efforts = model?.supportsEffort ? (model.supportedEffortLevels ?? []) : [];
  return {
    options: [
      {
        id: MODEL,
        name: "Model",
        current: modelId,
        values: models
          .filter((entry) => entry.value !== DEFAULT)
          .map((entry) => ({
            value: entry.value,
            name: entry.displayName,
            ...(entry.description ? { description: entry.description } : {}),
          })),
        ...(own ? { default: own } : {}),
      },
      ...(efforts.length
        ? [
            {
              id: EFFORT,
              name: "Effort",
              current: effort,
              // Claude Code names no model's default effort.
              values: efforts.map((level) => ({ value: level, name: effortName(level) })),
            },
          ]
        : []),
      // Offered for a model that has it; what it shows is what the engine does.
      ...(model?.supportsFastMode
        ? [
            {
              id: FAST,
              name: "Fast mode",
              current: stream.fast ? ON : OFF,
              values: [
                {
                  value: ON,
                  name: "On",
                  // Its cost is the person's to weigh before choosing it.
                  description: "Faster answers, charged to your account's extra usage",
                },
                { value: OFF, name: "Off" },
              ],
            },
          ]
        : []),
    ],
    modes: [...MODES],
    mode: stream.mode,
    commands: stream.commands.map(
      (command): Command => ({
        name: command.name,
        ...(command.description ? { description: command.description } : {}),
        ...(command.argumentHint ? { hint: command.argumentHint } : {}),
        // Claude Code runs a skill only as a message's leading command.
        ...(stream.isSkill(command.name) ? { skill: "leading" as const } : {}),
      }),
    ),
    images: true,
  };
}
