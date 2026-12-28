import * as Schema from "effect/Schema";
import type { AgentEngine } from "../sdk/agents.ts";
import type { ConversationAddress } from "../sdk/conversations.ts";
import type { JsonValue } from "../sdk/json.ts";
import { CONNECTOR_ENGINES, type ConnectorEngine } from "../sdk/schedules.ts";

export const integrationEngine = Schema.Literals([
  "codex",
  "claude",
  "antigravity",
] as const satisfies readonly AgentEngine[]);
export type IntegrationEngine = typeof integrationEngine.Type;

/** The CLI marketplaces and hosted account connectors are separate lists. */
export const integrationList = Schema.Literals([
  ...integrationEngine.literals,
  "codex-directory",
  // Codex asked again, whatever is kept of its directory.
  "codex-directory-again",
  "codex-plugins",
  "claude-plugins",
  "codex-plugins-installed",
  "claude-plugins-installed",
] as const);
export type IntegrationSource = typeof integrationList.Type;

/** Only what Settings shows. Never forward a server's configuration, transport,
 * headers, tool definitions, sign-in reply or raw diagnostic. */
const connector = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  marketplace: Schema.optionalKey(Schema.String),
  /** The plugins that include this connector, as the engine names them. */
  plugins: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Codex installs this plugin on the account across devices. */
  accountInstall: Schema.optionalKey(Schema.Literal(true)),
  switchable: Schema.optionalKey(Schema.Boolean),
  /** The person installed this plugin and its engine can uninstall it here. */
  removable: Schema.optionalKey(Schema.Boolean),
  /** Artwork selected by the driver. A display name is never an identity. */
  icon: Schema.optionalKey(Schema.String),
  state: Schema.Literals([
    "available",
    "ready",
    "disabled",
    "needs-auth",
    "failed",
    "pending",
    "enabled",
  ]),
  /** Public setup link from the provider's directory. */
  url: Schema.optionalKey(Schema.String),
});
export type Connector = typeof connector.Type;
export const connectorList = Schema.Struct({
  items: Schema.Array(connector),
  /** The account the engine reported for this directory, never a service login. */
  accountEmail: Schema.optionalKey(Schema.String),
  /** Codex's account and workspace as one opaque value, to tell two apart. */
  account: Schema.optionalKey(Schema.String),
  /** Kept from an earlier read, and old enough to ask the engine again. */
  stale: Schema.optionalKey(Schema.Literal(true)),
  signedOut: Schema.optionalKey(Schema.Boolean),
  missing: Schema.optionalKey(Schema.Boolean),
  /** Only what is installed is listed: the directory couldn't be read. */
  directoryUnavailable: Schema.optionalKey(Schema.Boolean),
});
export type ConnectorList = typeof connectorList.Type;
/** Logo links by connector ID, which stay on the computer that read them. */
export const connectorLogos = Schema.Record(Schema.String, Schema.String);

/** Each piece of a CLI plugin ID must be a name, never a path or an option. */
export const validPluginName = (value: string) =>
  /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value) && !Object.hasOwn(Object.prototype, value);

const name = Schema.String.check(Schema.makeFilter(validPluginName));
/** Antigravity's plugins change in its own program. */
const changeable = Schema.Literals(["codex", "claude"]);
export const connectorAction = Schema.Union([
  Schema.Struct({
    engine: changeable,
    kind: Schema.Literal("install"),
    name,
    marketplace: name,
    accountInstall: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({
    engine: changeable,
    kind: Schema.Literals(["uninstall", "enable", "disable"]),
    name,
    marketplace: name,
  }),
  Schema.Struct({
    engine: Schema.Literal("codex"),
    kind: Schema.Literals(["enable-app", "disable-app"]),
    name,
    accountEmail: Schema.NonEmptyString,
  }),
]);
export type ConnectorAction = typeof connectorAction.Type;
/** The read-only tools of the account's connectors, for Matter's scripts:
 * each connector by the name the person knows it by. An engine that says
 * nothing of what a tool takes leaves it out. */
const connectorTools = Schema.Array(
  Schema.Struct({
    connector: Schema.String,
    name: Schema.String,
    description: Schema.optionalKey(Schema.String),
    takes: Schema.optionalKey(Schema.Json),
    gives: Schema.optionalKey(Schema.Json),
  }),
);
export type ConnectorTool = (typeof connectorTools.Type)[number];
/** The connectors an agent's scripts read: those of the account the engine it
 * runs on is signed in to. No `engine` where Matter reads none of its. */
export const ownConnectors = Schema.Struct({
  engine: Schema.optionalKey(Schema.Literals(CONNECTOR_ENGINES)),
  tools: connectorTools,
});
export type OwnConnectors = typeof ownConnectors.Type;
/** A conversation whose agent has Matter's tools: a side question's has none. */
export type AgentConversation = Exclude<ConversationAddress, { kind: "side" }>;
export type IntegrationRequest =
  | { kind: "list"; engine: IntegrationEngine; directory?: true; plugins?: true }
  /** Asked for `agent`, and answered for the engine it runs on at that moment. */
  | { kind: "tools"; agent: AgentConversation }
  | {
      kind: "call";
      agent: AgentConversation;
      engine: ConnectorEngine;
      connector: string;
      tool: string;
      input: Record<string, JsonValue>;
    }
  | { kind: "logos"; engine: "codex"; ids: readonly string[] }
  | ConnectorAction;

export interface IntegrationsBridge {
  list(source: IntegrationSource, signal: AbortSignal): Promise<ConnectorList>;
  icon(key: string, signal: AbortSignal): Promise<string | null>;
  change(action: ConnectorAction): Promise<void>;
}
