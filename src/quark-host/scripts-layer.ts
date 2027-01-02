import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { CHECK_LIMITS, type Check, type CheckTool } from "../home/schedules.ts";
import { mapJsonSchema } from "../sdk/build/json-schema-walk.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { issuesText } from "../sdk/errors.ts";
import { isJsonObject, type JsonValue } from "../sdk/json.ts";
import { type AgentTool, AgentTools } from "./agent-tools.ts";
import { jsonBytes } from "./answer-size.ts";
import { type Caller, callerViewer } from "./callers.ts";
import { connectorNamed, connectorsFor } from "./connectors.ts";
import { OwnAgents } from "./ports.ts";
import { callProblem, inRunTime, runScript, ScriptFailed } from "./script-sandbox.ts";
import { foundSchema, Scripts } from "./scripts.ts";
import { pageAddress, readPage, unread } from "./web-page.ts";

/** A script reads and nothing else: a tool its quark doesn't mark
 * `read: true` is refused, whatever the person allows. */
class ToolNotRead extends matterFailure<ToolNotRead>()("SCRIPT_TOOL_WRITES", {
  fields: { tool: Schema.String },
  unsent: ["tool"],
  message: "It can only read.",
  agentGuidance: ({ tool }) =>
    `${tool} isn't marked read-only: leave it out of the script and call it yourself.`,
}) {}
class ToolNotNamed extends matterFailure<ToolNotNamed>()("SCRIPT_TOOL_NOT_NAMED", {
  fields: { tool: Schema.String },
  unsent: ["tool"],
  message: "It asked for something it wasn't set up to use.",
  agentGuidance: ({ tool }) => `Name ${tool} in uses.`,
}) {}
/** A check of pages reads nothing of the person's, so none of it can reach a site. */
class PagesAlone extends matterFailure<PagesAlone>()("CHECK_PAGES_ALONE", {
  message: "A check reads web pages or your quarks and connectors, never both.",
  agentGuidance: "Set one check for the pages and another for the tools.",
}) {}
/** A schema without its words, which may change and mean the same. */
const unworded = (schema: unknown) =>
  mapJsonSchema(
    schema,
    ({ title: _title, description: _description, ...rest }) => rest,
  ) as JsonValue;

/** The tools a check uses aren't as they were when it was set. */
class CheckToolsChanged extends matterFailure<CheckToolsChanged>()("CHECK_TOOLS_CHANGED", {
  fields: { quark: Schema.String, tools: Schema.Array(Schema.String) },
  message: ({ quark }) => `${quark} changed.`,
  agentGuidance: ({ tools }) =>
    `${tools.join(", ")} changed since this check was set: its \`takes\` there is how it was. Read how it is now, fix the script if it needs it, and set the check again.`,
}) {}

/** A tool as a script reaches it, a quark's or a connector's. */
interface ScriptTool {
  readonly used: CheckTool;
  /** Whose it is, as the person knows it. */
  readonly from: string;
  readonly read: (input: JsonValue) => Effect.Effect<JsonValue | undefined, Error>;
}
/** The one call of a script that is no tool: what connectors there are. */
const FIND = "tools";
const findInput = Schema.Struct({ find: Schema.optionalKey(Schema.String) });

/** `Scripts` over the quarks' tools (`AgentTools`) and the connectors of the
 * engines' accounts. Apart from the service, which Matter's own tools take:
 * they load before those of quarks. */
export const scriptsLayer = Layer.effect(
  Scripts,
  Effect.gen(function* () {
    const agentTools = yield* AgentTools;
    const agents = yield* OwnAgents;
    /** One check of pages looks at a time, which reads them one by one: what
     * sites send never adds up. Its wait for its turn isn't in its time. */
    const turn = yield* Semaphore.make(1);
    /** What one script reaches, for `caller`: only what reads. */
    const reaching = (caller: Caller) => {
      const connectors = connectorsFor(agents, caller);
      const tool = Effect.fnUntraced(function* (name: string) {
        const page = pageAddress(name);
        if (page) {
          if (page.href.length > CHECK_LIMITS.page)
            return yield* unread(`A page's address is at most ${CHECK_LIMITS.page} characters.`);
          return {
            used: { name: page.href, takes: null },
            from: page.host,
            read: () => readPage(page),
          } satisfies ScriptTool;
        }
        const address = connectorNamed(name);
        if (address) {
          const { takes, gives } = yield* connectors.tool(address);
          return {
            used: {
              name,
              takes: takes === undefined ? null : unworded(takes),
              ...(gives === undefined ? {} : { gives: unworded(gives) }),
            },
            from: address.connector,
            read: (input) =>
              isJsonObject(input)
                ? connectors.read(address, input)
                : Effect.fail(new ScriptFailed({ problem: `${name} takes an object.` })),
          } satisfies ScriptTool;
        }
        const found: AgentTool = yield* agentTools.tool(name, callerViewer(caller));
        const { quark, operation } = found;
        if (operation.effect !== "read") return yield* new ToolNotRead({ tool: name });
        return {
          used: {
            name: operation.name,
            quark: quark.manifest.id,
            takes: unworded(operation.inputSchema),
            ...(operation.outputSchema ? { gives: unworded(operation.outputSchema) } : {}),
          },
          from: quark.manifest.title,
          read: (input) => agentTools.value(found, input, caller),
        } satisfies ScriptTool;
      });
      return { tool, find: connectors.find };
    };
    const look = Effect.fn("Scripts.check")(function* (check: Check, caller: Caller) {
      const reach = reaching(caller);
      const tools = new Map<string, ScriptTool["read"]>();
      for (const used of check.uses) {
        const tool = yield* reach.tool(used.name);
        if (!isDeepStrictEqual(tool.used, used))
          return yield* new CheckToolsChanged({ quark: tool.from, tools: [used.name] });
        if (!pageAddress(used.name)) {
          tools.set(used.name, tool.read);
          continue;
        }
        // Each page is asked once a look, before the script runs: nothing the
        // script does tells a site anything.
        const answer = yield* tool
          .read({})
          .pipe(
            Effect.mapError(
              (error) => new ScriptFailed({ problem: `${used.name}: ${callProblem(error)}` }),
            ),
          );
        tools.set(used.name, () => Effect.succeed(answer));
      }
      // A script may catch a failed call and go on, which would read as
      // nothing found: the check fails with it all the same.
      let missed: string | undefined;
      const returned = yield* runScript(check.script, check.last, (name, input) => {
        const read = tools.get(pageAddress(name)?.href ?? name);
        return (read ? read(input) : Effect.fail(new ToolNotNamed({ tool: name }))).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => {
              missed ??= `${name}: ${callProblem(error)}`;
            }),
          ),
        );
      });
      if (missed !== undefined) return yield* new ScriptFailed({ problem: missed });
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
      // An engine that starts first, to list its connectors, is in its time too.
    }, inRunTime);
    return Scripts.of({
      run: (script, last, caller) => {
        const reach = reaching(caller);
        return runScript(script, last, (name, input) =>
          name === FIND
            ? Schema.decodeUnknownEffect(findInput)(input).pipe(
                Effect.flatMap(({ find = "" }) => reach.find(find)),
              )
            : pageAddress(name)
              ? Effect.fail(unread("Only a check reads a page, once the person approves it."))
              : Effect.flatMap(reach.tool(name), ({ read }) => read(input)),
        );
      },
      tools: (names, caller) => {
        // An address written two ways is one page.
        const each = [...new Set(names.map((name) => pageAddress(name)?.href ?? name))];
        const pages = each.filter((name) => pageAddress(name)).length;
        if (pages > 0 && pages < each.length) return Effect.fail(new PagesAlone({}));
        const reach = reaching(caller);
        return Effect.forEach(each, (name) =>
          Effect.map(reach.tool(name), ({ used }) => used),
        ).pipe(inRunTime);
      },
      check: (check, caller) => {
        const looked = look(check, caller);
        return check.uses.some(({ name }) => pageAddress(name)) ? turn.withPermit(looked) : looked;
      },
    });
  }),
);
