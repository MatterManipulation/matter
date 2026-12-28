import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ON_FIELD, onComputerField } from "../agent/subagents.ts";
import { Home } from "../home/home.ts";
import { toolSchemaProblem } from "../sdk/build/tool-json-schema.ts";
import { invalidInput, issuesText } from "../sdk/errors.ts";
import {
  ALWAYS_LOADED_TOOLS,
  ASKS_THE_PERSON,
  MATTER_TOOL_TITLES,
  MATTER_TOOLS,
  type MatterToolName,
} from "../sdk/matter-names.ts";
import { failureContent } from "../sdk/mcp-results.ts";
import { isThrown } from "../unmoved.ts";
import { boundedResult } from "./answer-size.ts";
import { makeDeadlineWheel } from "./deadline-wheel.ts";
import { JsonCheck } from "./json-check.ts";
import { appearanceTools } from "./matter-tools/appearance.ts";
import { askTools } from "./matter-tools/asks.ts";
import { computersTools } from "./matter-tools/computers.ts";
import { engineTools } from "./matter-tools/engines.ts";
import { installTools } from "./matter-tools/installs.ts";
import { AgentSkillsRoot } from "./matter-tools/personal-skills.ts";
import { quarkTools } from "./matter-tools/quarks.ts";
import { remoteAccessTools } from "./matter-tools/remote-access.ts";
import { scriptTools } from "./matter-tools/scripts.ts";
import { subagentTools } from "./matter-tools/subagents.ts";
import {
  type MatterTool,
  type McpRequest,
  type ToolKit,
  type ToolServices,
  toolSchema,
} from "./matter-tools/table.ts";
import { taskAndPageTools } from "./matter-tools/tasks-pages.ts";
import { windowTools } from "./matter-tools/windows.ts";
import { hopRefused } from "./one-hop.ts";
import { quarkGuide } from "./quark-guide.ts";

export type { ScheduleAsk, ScheduleAskReply, SecretAsk } from "./matter-tools/asks.ts";

/** Matter's own tools, one entry each, listed beside the quarks' on the MCP
 * endpoint, in the order agents have always seen them. */
const TOOLS = {
  [MATTER_TOOLS.windows]: windowTools[MATTER_TOOLS.windows],
  [MATTER_TOOLS.open]: windowTools[MATTER_TOOLS.open],
  [MATTER_TOOLS.close]: windowTools[MATTER_TOOLS.close],
  [MATTER_TOOLS.screenshot]: windowTools[MATTER_TOOLS.screenshot],
  [MATTER_TOOLS.record]: windowTools[MATTER_TOOLS.record],
  [MATTER_TOOLS.windowRead]: windowTools[MATTER_TOOLS.windowRead],
  [MATTER_TOOLS.quarkGuide]: quarkTools[MATTER_TOOLS.quarkGuide],
  [MATTER_TOOLS.quarks]: quarkTools[MATTER_TOOLS.quarks],
  [MATTER_TOOLS.log]: quarkTools[MATTER_TOOLS.log],
  [MATTER_TOOLS.marketplaces]: installTools[MATTER_TOOLS.marketplaces],
  [MATTER_TOOLS.marketplaceAdd]: installTools[MATTER_TOOLS.marketplaceAdd],
  [MATTER_TOOLS.marketplaceRemove]: installTools[MATTER_TOOLS.marketplaceRemove],
  [MATTER_TOOLS.quarkInstall]: installTools[MATTER_TOOLS.quarkInstall],
  [MATTER_TOOLS.quarkInstallFolder]: installTools[MATTER_TOOLS.quarkInstallFolder],
  [MATTER_TOOLS.quarkRemove]: installTools[MATTER_TOOLS.quarkRemove],
  [MATTER_TOOLS.quarkSwitch]: installTools[MATTER_TOOLS.quarkSwitch],
  [MATTER_TOOLS.quarkRestart]: installTools[MATTER_TOOLS.quarkRestart],
  [MATTER_TOOLS.quarkSource]: installTools[MATTER_TOOLS.quarkSource],
  [MATTER_TOOLS.quarkUpstream]: installTools[MATTER_TOOLS.quarkUpstream],
  [MATTER_TOOLS.quarkOperations]: quarkTools[MATTER_TOOLS.quarkOperations],
  [MATTER_TOOLS.quarkCall]: quarkTools[MATTER_TOOLS.quarkCall],
  [MATTER_TOOLS.skill]: quarkTools[MATTER_TOOLS.skill],
  [MATTER_TOOLS.task]: taskAndPageTools[MATTER_TOOLS.task],
  [MATTER_TOOLS.taskCancel]: taskAndPageTools[MATTER_TOOLS.taskCancel],
  [MATTER_TOOLS.gluons]: quarkTools[MATTER_TOOLS.gluons],
  [MATTER_TOOLS.secretRequest]: askTools[MATTER_TOOLS.secretRequest],
  [MATTER_TOOLS.schedules]: askTools[MATTER_TOOLS.schedules],
  [MATTER_TOOLS.scheduleSet]: askTools[MATTER_TOOLS.scheduleSet],
  [MATTER_TOOLS.scheduleRemove]: askTools[MATTER_TOOLS.scheduleRemove],
  [MATTER_TOOLS.scheduleRun]: askTools[MATTER_TOOLS.scheduleRun],
  [MATTER_TOOLS.script]: scriptTools[MATTER_TOOLS.script],
  [MATTER_TOOLS.htmlPreview]: taskAndPageTools[MATTER_TOOLS.htmlPreview],
  [MATTER_TOOLS.htmlRender]: taskAndPageTools[MATTER_TOOLS.htmlRender],
  [MATTER_TOOLS.engines]: engineTools[MATTER_TOOLS.engines],
  [MATTER_TOOLS.subagentStart]: subagentTools[MATTER_TOOLS.subagentStart],
  [MATTER_TOOLS.subagentSend]: subagentTools[MATTER_TOOLS.subagentSend],
  [MATTER_TOOLS.subagentStop]: subagentTools[MATTER_TOOLS.subagentStop],
  [MATTER_TOOLS.subagentAnswer]: subagentTools[MATTER_TOOLS.subagentAnswer],
  [MATTER_TOOLS.subagentRead]: subagentTools[MATTER_TOOLS.subagentRead],
  [MATTER_TOOLS.subagentWait]: subagentTools[MATTER_TOOLS.subagentWait],
  [MATTER_TOOLS.remoteAccess]: remoteAccessTools[MATTER_TOOLS.remoteAccess],
  [MATTER_TOOLS.remoteAccessSet]: remoteAccessTools[MATTER_TOOLS.remoteAccessSet],
  [MATTER_TOOLS.remoteAccessPair]: remoteAccessTools[MATTER_TOOLS.remoteAccessPair],
  [MATTER_TOOLS.computers]: computersTools[MATTER_TOOLS.computers],
  [MATTER_TOOLS.computerAdd]: computersTools[MATTER_TOOLS.computerAdd],
  [MATTER_TOOLS.computerRename]: computersTools[MATTER_TOOLS.computerRename],
  [MATTER_TOOLS.computerRemove]: computersTools[MATTER_TOOLS.computerRemove],
  [MATTER_TOOLS.computerUpdate]: computersTools[MATTER_TOOLS.computerUpdate],
  [MATTER_TOOLS.appearance]: appearanceTools[MATTER_TOOLS.appearance],
} satisfies Record<MatterToolName, { readonly description: string }>;

/** Any tool of the table, as the one way in reads it. */
type AnyTool = MatterTool<unknown, unknown>;
const isMatterTool = (name: string): name is MatterToolName => Object.hasOwn(TOOLS, name);
const toolNamed = (name: MatterToolName): AnyTool => TOOLS[name] as AnyTool;

/** The tools that take the computer they act on by the one shared field,
 * found by its declaration in their input, never by a key's name. */
const TAKES_ON: ReadonlySet<string> = new Set(
  Object.keys(TOOLS).filter((name) => {
    const { input } = toolNamed(name as MatterToolName);
    return (
      "fields" in input && (input.fields as Record<string, unknown>)[ON_FIELD] === onComputerField
    );
  }),
);
export const takesOn = (name: string) => TAKES_ON.has(name);

/** Matter's tools, as every session lists them. */
export const MATTER_TOOL_DEFINITIONS: Tool[] = Object.entries(TOOLS).map(
  // A deadline is the endpoint's to keep (`deadlineOf`), never a client's.
  ([name, { input, run: _run, asksThePerson, deadlineMs: _deadline, ...tool }]) => {
    const alwaysLoad = ALWAYS_LOADED_TOOLS.includes(name);
    const inputSchema = toolSchema(input, name);
    const problem = toolSchemaProblem(inputSchema, "input");
    if (problem) throw new Error(`${name}: ${problem}`);
    return {
      name,
      title: MATTER_TOOL_TITLES[name as MatterToolName],
      ...tool,
      inputSchema,
      ...(asksThePerson || alwaysLoad
        ? {
            _meta: {
              ...(asksThePerson ? { [ASKS_THE_PERSON]: true } : {}),
              ...(alwaysLoad ? { "anthropic/alwaysLoad": true } : {}),
            },
          }
        : {}),
    };
  },
);

/** Each Matter tool's listed `inputSchema`, returned on `INVALID_INPUT` so an
 * agent calling with outdated or malformed arguments sees the current fields. */
const MATTER_TOOL_SCHEMAS = new Map<MatterToolName, Tool["inputSchema"]>(
  MATTER_TOOL_DEFINITIONS.map((tool) => [tool.name as MatterToolName, tool.inputSchema]),
);

/** What a tool's failure says to the agent: what code not yet an Effect
 * threw, as it threw it. */
const said = (failure: unknown) => (isThrown(failure) ? failure.error : failure);

/**
 * Matter's own tools, served against the quarks the host runs now and what
 * main answers. Each tool's Effect declares its failures; a call's input is
 * checked against the tool's own before it runs, and whatever it fails with
 * is answered as the agent reads a failure.
 */
export class MatterTools extends Context.Service<
  MatterTools,
  {
    /** Whether `name` is one of Matter's own tools. */
    readonly handles: (name: string) => name is MatterToolName;
    /** How long a call of `name` may take, when longer than a quark call's. */
    readonly deadlineOf: (name: string) => number | undefined;
    /** One call of one of Matter's tools, the one way in. */
    readonly call: (
      name: MatterToolName,
      args: unknown,
      request: McpRequest,
    ) => Effect.Effect<CallToolResult>;
  }
>()("@matter/MatterTools") {
  static layer(skillsRoot: string) {
    return MatterTools.tools.pipe(Layer.provide(Layer.succeed(AgentSkillsRoot, skillsRoot)));
  }
  private static readonly tools: Layer.Layer<MatterTools, never, ToolServices> = Layer.effect(
    MatterTools,
    Effect.gen(function* () {
      const { path: home } = yield* Home;
      const context = yield* Effect.context<ToolServices>();
      const kit: ToolKit = {
        home,
        wheel: yield* makeDeadlineWheel,
        guide: quarkGuide({ home }),
        params: new JsonCheck(),
      };
      return MatterTools.of({
        handles: isMatterTool,
        deadlineOf: (name) => (isMatterTool(name) ? toolNamed(name).deadlineMs : undefined),
        call: (name, args, request) =>
          Effect.gen(function* () {
            // One hop: what came from another computer reaches no other.
            const hop = hopRefused(request.caller, name, args, takesOn);
            if (hop) return failureContent(hop);
            const tool = toolNamed(name);
            const parsed = Schema.decodeUnknownResult(tool.input, { onExcessProperty: "error" })(
              args ?? {},
            );
            if (Result.isFailure(parsed)) {
              const inputSchema = MATTER_TOOL_SCHEMAS.get(name);
              return failureContent(
                invalidInput(name, issuesText(parsed.failure), {
                  ...(inputSchema ? { detail: { inputSchema } } : {}),
                  guidance: tool.inputGuidance,
                }),
              );
            }
            // A declared failure is an answer too, bounded as one: it can echo its input.
            return yield* tool.run(parsed.success, request, kit).pipe(
              Effect.catch((failure) => Effect.succeed(failureContent(said(failure)))),
              Effect.map((result) =>
                boundedResult(name, tool.annotations?.readOnlyHint ? "read" : "write", result),
              ),
              Effect.provideContext(context),
            );
          }),
      });
    }),
  );
}
