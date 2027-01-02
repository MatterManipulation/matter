import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { OwnConnectors } from "../contract/integrations.ts";
import type { CheckTool } from "../home/schedules.ts";
import { AGENT_ENGINE_NAMES } from "../sdk/agents.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { problemOf } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";
import { CONNECTOR_ENGINES, type ConnectorEngine, type ScheduleView } from "../sdk/schedules.ts";
import type { Caller } from "./callers.ts";
import type { OwnAgents, PortFailure } from "./ports.ts";
import { pageAddress } from "./web-page.ts";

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

/** Each agent reads the account of its own engine alone: what the person
 * connected to one provider isn't another's to see. */
class ConnectorElsewhere extends matterFailure<ConnectorElsewhere>()("CONNECTOR_ELSEWHERE", {
  fields: { engine: Schema.String },
  message: ({ engine }) => `Only an agent on ${engine} can read ${engine}'s connectors.`,
  agentGuidance: ({ engine }) =>
    `Don't reach them another way: tell the person, who can ask an agent on ${engine}.`,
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
  new ConnectorFailed({ from, problem: problemOf(error).message });

/** The quarks, the connectors and the pages a check reads, each once. */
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
  ...(uses.some(({ name }) => pageAddress(name))
    ? { pages: uses.flatMap(({ name }) => (pageAddress(name) ? name : [])) }
    : {}),
});

/** What `call("tools", …)` answers at most: an agent narrows its words. */
const FOUND_MAX = 40;
const DESCRIPTION_MAX = 300;

/** The connectors of the account `caller`'s own engine is signed in to, as
 * its scripts reach them. Each script run reads their list once; which engine
 * the agent runs on is asked again at each call, where it is made. */
export const connectorsFor = (agents: OwnAgents["Service"], caller: Caller) => {
  let kept: OwnConnectors | undefined;
  const asking = Effect.suspend(() =>
    caller.kind === "agent"
      ? Effect.succeed(caller.conversation)
      : Effect.fail(new ConnectorsNotYours()),
  );
  const listed = Effect.gen(function* () {
    kept ??= yield* agents
      .connectorTools(yield* asking)
      .pipe(Effect.mapError(failedAt("Connectors")));
    return kept;
  });
  return {
    tool: Effect.fnUntraced(function* ({ engine, connector, tool }: ConnectorAddress) {
      const own = yield* listed;
      if (own.engine !== engine)
        return yield* new ConnectorElsewhere({ engine: AGENT_ENGINE_NAMES[engine] });
      const found = own.tools.find((each) => each.connector === connector && each.name === tool);
      if (!found)
        return yield* new ConnectorToolUnknown({
          engine: AGENT_ENGINE_NAMES[engine],
          connector,
          tool,
        });
      return found;
    }),
    read: ({ engine, connector, tool }: ConnectorAddress, input: Record<string, JsonValue>) =>
      Effect.flatMap(asking, (agent) =>
        agents
          .callConnector({ agent, engine, connector, tool, input })
          .pipe(Effect.mapError(failedAt(connector))),
      ),
    /** Its engine's tools whose name or words hold every word of `words`. */
    find: Effect.fnUntraced(function* (words: string): Effect.fn.Return<JsonValue, CodedFailure> {
      const { engine, tools } = yield* listed;
      if (!engine)
        return {
          tools: [],
          missing: "A script can't read your engine's connectors: use any it has yourself.",
        };
      const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
      const found = tools
        .map(({ connector, name, description, takes }) => ({
          name: `${engine}/${connector}/${name}`,
          ...(description ? { description: description.slice(0, DESCRIPTION_MAX) } : {}),
          ...(takes === undefined ? {} : { takes }),
        }))
        .filter(({ name, description }) => {
          const text = `${name} ${description ?? ""}`.toLowerCase();
          return wanted.every((word) => text.includes(word));
        });
      return {
        tools: found.slice(0, FOUND_MAX),
        ...(found.length > FOUND_MAX ? { more: found.length - FOUND_MAX } : {}),
      };
    }),
  };
};
