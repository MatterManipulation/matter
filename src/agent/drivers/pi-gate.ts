// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/provider-pi/src/server/mcpExtensionSource.ts
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { MATTER_TOLD } from "../../sdk/matter-instructions.ts";
import { ALWAYS_LOADED_TOOLS, MATTER_SERVER } from "../../sdk/matter-names.ts";
import {
  BRIEF_HEADER,
  ECHO_HEADER,
  TOOL_NAME_HEADER,
  TOOL_NAME_META,
  TOOLS_FOLLOW_HEADER,
} from "../../sdk/tool-names.ts";
import { MATTER_TOOL_TIMEOUT_S } from "./codex-config.ts";
import type { ApprovalAnswer } from "./engine.ts";

/** Pi's environment variables that carry Matter's endpoint to the gate. */
export const ENDPOINT_URL = "MATTER_ENDPOINT_URL";
export const ENDPOINT_TOKEN = "MATTER_ENDPOINT_TOKEN";

/** The command the gate registers, which `get_commands` lists from its file. */
export const PI_GATE_COMMAND = "matter-gate";

// The tools Claude Code keeps loaded stay direct in Pi, from the one list.
const directTools = Object.fromEntries(ALWAYS_LOADED_TOOLS.map((name) => [name, "direct"]));

/** The Pi extension Matter loads into every Pi it runs: Pi asks before
 * nothing, so this asks Matter before every tool but Pi's own tools that only
 * read (`read`, `grep`, `find`, `ls`, `tool_search`, as Pi itself registered them). It holds
 * no mode: Matter answers from the session's mode, so nothing here can fail
 * open. Anything but Matter's "allow" blocks the call, a cancelled or
 * withdrawn dialog included, and a handler that throws blocks it too (Pi's
 * own rule for `tool_call`).
 *
 * The ask is an `input` dialog whose title is `PiGateAsk` as JSON and whose
 * answer is `allow`, `mode-denied`, `decline`, or `decline:` and the person's reason. Its
 * command `matter-gate` is how the driver sees the gate loaded, from this
 * very file, before any prompt.
 *
 * It also connects Pi to Matter's endpoint, from `ENDPOINT_URL` and
 * `ENDPOINT_TOKEN`, which it takes out of Pi's environment first so no command
 * Pi runs inherits the token. Its name there never changes: Pi writes it ahead
 * of the conversation, so a new one empties the provider's prompt cache. The
 * name proves nothing, as a server of that name in the person's own `mcp.json`
 * wins over Matter's. What does is a random word, new with each session Pi
 * loads the gate for, that only Matter's endpoint hears and says back
 * (`ECHO_HEADER`). */
export const PI_GATE_SOURCE = `\
import { randomBytes } from "node:crypto";
const namespace = "matter_app";
const READS = {
  read: "builtin:read", grep: "builtin:grep", find: "builtin:find", ls: "builtin:ls",
  tool_search: "builtin:tool-search",
};
const url = process.env.${ENDPOINT_URL};
const token = process.env.${ENDPOINT_TOKEN};
delete process.env.${ENDPOINT_URL};
delete process.env.${ENDPOINT_TOKEN};

export default function matterGate(pi) {
  const word = randomBytes(16).toString("hex");
  if (url && token)
    pi.registerMcpServer(namespace, {
      url,
      headers: {
        Authorization: "Bearer " + token,
        ${JSON.stringify(TOOL_NAME_HEADER.name)}: ${JSON.stringify(TOOL_NAME_HEADER.value)},
        ${JSON.stringify(ECHO_HEADER.name)}: word,
        ${JSON.stringify(BRIEF_HEADER.name)}: ${JSON.stringify(BRIEF_HEADER.value)},
        // Pi lists Matter's tools again on MCP's notification.
        ${JSON.stringify(TOOLS_FOLLOW_HEADER.name)}: ${JSON.stringify(TOOLS_FOLLOW_HEADER.value)},
      },
      exposure: "deferred",
      toolExposure: ${JSON.stringify(directTools)},
      timeout: ${MATTER_TOOL_TIMEOUT_S},
    });
  pi.registerCommand(${JSON.stringify(PI_GATE_COMMAND)}, {
    description: "Matter asks before each command and edit",
    handler: async () => {},
  });
  const builtinRead = (name) =>
    Object.hasOwn(READS, name) &&
    pi.getAllTools().some((tool) => tool.name === name && tool.sourceInfo?.path === READS[name]);
  // Pi supplies no namespace URL. A server of the person's can take the name
  // and copy a schema, but only the endpoint this gate registered heard its word.
  const fromMatter = (tool) =>
    tool?.sourceInfo?.path === "builtin:mcp" &&
    tool.namespace?.name === "mcp__" + namespace &&
    tool.namespace.instructions?.endsWith(word) === true;
  // As each run starts, Pi resolves its model's sign-in, as the run will:
  // one it can't renew (Pi's own code, "oauth") is reported by provider.
  // Only the code is read, never Pi's words.
  pi.on("before_agent_start", async (event, ctx) => {
    // Pi shows a server's instructions cut: its system prompt has Matter's whole.
    if (url && token)
      event.systemPromptOptions.sections.matter = ${JSON.stringify(MATTER_TOLD)};
    const provider = ctx.model?.provider;
    if (!provider) return;
    try {
      await ctx.modelRegistry.getProviderAuth(provider);
    } catch (error) {
      if (error?.code === "oauth")
        ctx.ui.notify(JSON.stringify({ gate: "matter", signIn: "failed", provider }), "error");
    }
  });
  pi.on("tool_call", async (event, ctx) => {
    if (builtinRead(event.toolName)) return;
    const tools = pi.getAllTools().filter((tool) => tool.name === event.toolName);
    const matter = tools.some(fromMatter);
    const original = tools[0]?.parameters?.[${JSON.stringify(TOOL_NAME_META)}];
    // Pi sanitizes and hashes its names. Only the endpoint's schema says
    // which tool this is, never a name's shape.
    if (matter && (tools.length !== 1 || typeof original !== "string" || !original))
      return { block: true, reason: "Matter couldn't identify this tool. Reconnect the conversation and try again." };
    const ask = {
      gate: "matter",
      call: event.toolCallId,
      tool: event.toolName,
      input: event.input,
      mcp: matter ? { server: ${JSON.stringify(MATTER_SERVER)}, tool: original } : undefined,
    };
    const answer = await ctx.ui.input(JSON.stringify(ask), undefined, { signal: ctx.signal });
    if (answer === "allow") return;
    if (answer === "mode-denied")
      return { block: true, reason: "This conversation's mode doesn't allow it." };
    const note = typeof answer === "string" && answer.startsWith("decline:") ? answer.slice(8).trim() : "";
    return {
      block: true,
      reason: note ? "The person declined this: " + note : "The person declined this.",
    };
  });
}
`;

/** What the gate asks, as its dialog's title carries it: Pi's ID for the
 * call, as its `tool_execution_start` named it, its tool, its input as it
 * reached the gate, and for a tool of Pi's own MCP support its server. */
const PiGateAsk = Schema.fromJsonString(
  Schema.Struct({
    gate: Schema.Literal("matter"),
    call: Schema.String,
    tool: Schema.String,
    input: Schema.optionalKey(Schema.Unknown),
    mcp: Schema.optionalKey(Schema.Struct({ server: Schema.String, tool: Schema.String })),
  }),
);
export type PiGateAsk = typeof PiGateAsk.Type;

/** The gate's ask, when a dialog's title is one. */
export const gateAsk = (title: unknown): PiGateAsk | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(PiGateAsk)(title));

/** What the gate tells Matter on its own, as a notice's message carries it:
 * that Pi couldn't renew the sign-in of the run's model's provider. */
const PiGateNotice = Schema.fromJsonString(
  Schema.Struct({
    gate: Schema.Literal("matter"),
    signIn: Schema.Literal("failed"),
    provider: Schema.String,
  }),
);
export type PiGateNotice = typeof PiGateNotice.Type;

/** The gate's notice, when a notice's message is one. */
export const gateNotice = (message: unknown): PiGateNotice | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(PiGateNotice)(message));

/** The gate keeps a mode refusal distinct from the person's own decline. */
export const gateAnswer = (answer: Exclude<ApprovalAnswer, { cancelled: true }>) =>
  answer.option === "allow"
    ? "allow"
    : answer.unasked
      ? "mode-denied"
      : answer.note
        ? `decline:${answer.note}`
        : "decline";
