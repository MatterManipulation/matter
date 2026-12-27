import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { CHECK_LIMITS, type Check, type CheckTool } from "../home/schedules.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { issuesText } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";
import { type AgentTool, AgentTools } from "./agent-tools.ts";
import { jsonBytes } from "./answer-size.ts";
import { type Caller, callerViewer } from "./callers.ts";
import { runScript, ScriptFailed } from "./script-sandbox.ts";
import { foundSchema, Scripts } from "./scripts.ts";

/** A script reads and nothing else: a tool its quark doesn't mark
 * `read: true` is refused, whatever the person allows. */
class ToolNotRead extends matterFailure<ToolNotRead>()("SCRIPT_TOOL_WRITES", {
  fields: { tool: Schema.String },
  unsent: ["tool"],
  message: "A check can only read.",
  agentGuidance: ({ tool }) =>
    `${tool} isn't marked read-only: leave it out of the script and call it yourself.`,
}) {}
class ToolNotNamed extends matterFailure<ToolNotNamed>()("SCRIPT_TOOL_NOT_NAMED", {
  fields: { tool: Schema.String },
  unsent: ["tool"],
  message: "It asked for something it wasn't set up to use.",
  agentGuidance: ({ tool }) => `Name ${tool} in uses.`,
}) {}
/** The tools a check uses aren't as they were when it was set. */
class CheckToolsChanged extends matterFailure<CheckToolsChanged>()("CHECK_TOOLS_CHANGED", {
  fields: { quark: Schema.String, tools: Schema.Array(Schema.String) },
  message: ({ quark }) => `${quark} changed.`,
  agentGuidance: ({ tools }) =>
    `${tools.join(", ")} changed since this check was set: its \`takes\` there is how it was. Read how it is now, fix the script if it needs it, and set the check again.`,
}) {}

/** `Scripts` over the quarks' tools (`AgentTools`). Apart from the service,
 * which Matter's own tools take: they load before those of quarks. */
export const scriptsLayer = Layer.effect(
  Scripts,
  Effect.gen(function* () {
    const agentTools = yield* AgentTools;
    const readTool = Effect.fnUntraced(function* (name: string, caller: Caller) {
      const tool = yield* agentTools.tool(name, callerViewer(caller));
      if (tool.operation.effect !== "read") return yield* new ToolNotRead({ tool: name });
      return tool;
    });
    const asUsed = ({ quark, operation }: AgentTool): CheckTool => ({
      name: operation.name,
      quark: quark.manifest.id,
      takes: operation.inputSchema as JsonValue,
      ...(operation.outputSchema ? { gives: operation.outputSchema as JsonValue } : {}),
    });
    return Scripts.of({
      run: (script, last, caller) =>
        runScript(script, last, (name, input) =>
          Effect.flatMap(readTool(name, caller), (tool) => agentTools.value(tool, input, caller)),
        ),
      tools: (names, caller) =>
        Effect.forEach(new Set(names), (name) => Effect.map(readTool(name, caller), asUsed)),
      check: Effect.fn("Scripts.check")(function* (check: Check, caller: Caller) {
        const tools = new Map<string, AgentTool>();
        for (const used of check.uses) {
          const tool = yield* readTool(used.name, caller);
          if (!isDeepStrictEqual(asUsed(tool), used))
            return yield* new CheckToolsChanged({
              quark: tool.quark.manifest.title,
              tools: [used.name],
            });
          tools.set(used.name, tool);
        }
        const returned = yield* runScript(check.script, check.last, (name, input) => {
          const tool = tools.get(name);
          return tool
            ? agentTools.value(tool, input, caller)
            : Effect.fail(new ToolNotNamed({ tool: name }));
        });
        const found = Schema.decodeUnknownResult(foundSchema)(returned ?? {}, {
          onExcessProperty: "error",
        });
        if (Result.isFailure(found))
          return yield* new ScriptFailed({
            problem: `A check returns { wake?: string, remember?: any JSON }. ${issuesText(found.failure)}`,
          });
        if (jsonBytes(found.success.remember) > CHECK_LIMITS.rememberBytes)
          return yield* new ScriptFailed({
            problem: `remember holds more than ${CHECK_LIMITS.rememberBytes / 1024} KB: keep IDs, not whole items.`,
          });
        return found.success;
      }),
    });
  }),
);
