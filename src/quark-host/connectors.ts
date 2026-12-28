import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ConnectorTool } from "../contract/integrations.ts";
import type { CheckTool } from "../home/schedules.ts";
import { AGENT_ENGINE_NAMES } from "../sdk/agents.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemOf } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";
import { CONNECTOR_ENGINES, type ConnectorEngine, type ScheduleView } from "../sdk/schedules.ts";
import type { Caller } from "./callers.ts";
import { type OwnAgents, type PortFailure, unthrown } from "./ports.ts";

/** Which connector a script's tool is: the engine whose account brings it,
 * and its name there, from `claude/Gmail/search_threads`. A quark's tool has
 * no slash. */
export interface ConnectorAddress {
  readonly engine: ConnectorEngine;
  readonly connector: string;
  readonly tool: string;
}
export const connectorNamed = (name: string): ConnectorAddress | undefined => {
  const [, given, connector, tool] = /^([a-z]+)\/(.+)\/([^/]+)$/.exec(name) ?? [];
  const engine = CONNECTOR_ENGINES.find((each) => each === given);
  return engine && connector && tool ? { engine, connector, tool } : undefined;
};

class ConnectorToolUnknown extends matterFailure<ConnectorToolUnknown>()("CONNECTOR_TOOL_UNKNOWN", {
  fields: { engine: Schema.String, connector: Schema.String, tool: Schema.String },
  unsent: ["tool"],
  message: ({ engine, connector }) =>
    `${connector} isn't connected in ${engine}, or can't do this.`,
  guidance: "Check it in Settings → Providers.",
  agentGuidance: ({ connector, tool }) =>
    `${connector} has no read-only tool ${tool} now: call("tools", { find: "…" }) lists those there are.`,
}) {}
/** An agent outside Matter, or anyone else, has no account of the person's. */
class ConnectorsNotYours extends matterFailure<ConnectorsNotYours>()("CONNECTORS_NOT_YOURS", {
  message: "Only an agent in Matter can use the person's connectors.",
}) {}

/** The engine or the connector's own server failed: its words are the agent's. */
class ConnectorFailed extends matterFailure<ConnectorFailed>()("CONNECTOR_FAILED", {
  fields: { from: Schema.String, problem: Schema.String },
  unsent: ["problem"],
  message: ({ from }) => `${from} couldn't be read.`,
  guidance: "Check it in Settings → Providers.",
  agentGuidance: ({ problem }) => problem,
}) {}
const failedAt = (from: string) => (error: PortFailure) =>
  new ConnectorFailed({ from, problem: problemOf(unthrown(error)).message });

/** The quarks and the connectors a check reads, each once. */
export const sourcesOf = (uses: readonly CheckTool[]): NonNullable<ScheduleView["check"]> => ({
  quarks: [...new Set(uses.flatMap(({ quark }) => quark ?? []))],
  connectors: [
    ...new Map(
      uses.flatMap(({ name }) => {
        const address = connectorNamed(name);
        return address
          ? [
              [
                `${address.engine}/${address.connector}`,
                { engine: address.engine, name: address.connector },
              ] as const,
            ]
          : [];
      }),
    ).values(),
  ],
});

/** What `call("tools", …)` answers at most: an agent narrows its words. */
const FOUND_MAX = 40;
const DESCRIPTION_MAX = 300;

/** The connectors of the engines' accounts as scripts reach them, by names
 * every engine's agents share. Each script run reads each engine's list once. */
export const connectorsFor = (agents: OwnAgents["Service"], caller: Caller) => {
  const lists = new Map<ConnectorEngine, readonly ConnectorTool[]>();
  const listed = Effect.fnUntraced(function* (engine: ConnectorEngine) {
    if (caller.kind !== "agent") return yield* new ConnectorsNotYours();
    const kept = lists.get(engine);
    if (kept) return kept;
    const tools = yield* agents
      .connectorTools(engine)
      .pipe(Effect.mapError(failedAt(AGENT_ENGINE_NAMES[engine])));
    lists.set(engine, tools);
    return tools;
  });
  return {
    tool: Effect.fnUntraced(function* ({ engine, connector, tool }: ConnectorAddress) {
      const found = (yield* listed(engine)).find(
        (each) => each.connector === connector && each.name === tool,
      );
      if (!found)
        return yield* new ConnectorToolUnknown({
          engine: AGENT_ENGINE_NAMES[engine],
          connector,
          tool,
        });
      return found;
    }),
    read: ({ engine, connector, tool }: ConnectorAddress, input: Record<string, JsonValue>) =>
      agents
        .callConnector({ engine, connector, tool, input })
        .pipe(Effect.mapError(failedAt(connector))),
    /** The tools whose name or words hold every word of `words`. An engine
     * that can't say, one nobody is signed in to for instance, says why. */
    find: Effect.fnUntraced(function* (words: string) {
      const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
      const read = yield* Effect.forEach(
        CONNECTOR_ENGINES,
        (engine) =>
          listed(engine).pipe(
            Effect.map((tools) => ({
              tools: tools.map(({ connector, name, description, takes }) => ({
                name: `${engine}/${connector}/${name}`,
                ...(description ? { description: description.slice(0, DESCRIPTION_MAX) } : {}),
                ...(takes === undefined ? {} : { takes }),
              })),
              missing: [],
            })),
            Effect.catchTag("CONNECTOR_FAILED", ({ problem }) =>
              Effect.succeed({
                tools: [],
                missing: [`${AGENT_ENGINE_NAMES[engine]}: ${problem}`],
              }),
            ),
          ),
        { concurrency: "unbounded" },
      );
      const found = read
        .flatMap(({ tools }) => tools)
        .filter(({ name, description }) => {
          const text = `${name} ${description ?? ""}`.toLowerCase();
          return wanted.every((word) => text.includes(word));
        });
      const missing = read.flatMap((each) => each.missing);
      return {
        tools: found.slice(0, FOUND_MAX),
        ...(found.length > FOUND_MAX ? { more: found.length - FOUND_MAX } : {}),
        ...(missing.length ? { missing } : {}),
      };
    }),
  };
};
