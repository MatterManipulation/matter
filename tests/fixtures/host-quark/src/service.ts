import * as Schema from "effect/Schema";
import { CodedError } from "../../../../src/sdk/coded-error.ts";
import type { JsonValue } from "../../../../src/sdk/json.ts";
import { publicInterface } from "../../../../src/sdk/public-interface.ts";
import { defineService } from "../../../../src/sdk/service.ts";
import { fixtureOptions as options } from "./options.ts";

export class Refused extends CodedError<Refused>()("FIXTURE_REFUSED", {
  fields: { limit: Schema.Finite },
  message: "Fixture refuses this request",
  guidance: "Ask for fewer rows.",
}) {}
export class SignIn extends CodedError<SignIn>()("SIGN_IN_REQUIRED", {
  message: "Sign in to continue.",
  agentGuidance: "Ask the person to sign in on its settings page.",
}) {}
export const Status = Schema.Struct({
  value: Schema.NullOr(Schema.Finite),
  pid: Schema.Finite,
  port: Schema.Finite,
  setting: Schema.String,
});
export const Snapshot = Schema.Struct({
  ...Status.fields,
  waiting: Schema.Finite,
  cancellations: Schema.Finite,
  marker: Schema.String,
  refused: Schema.optionalKey(Schema.String),
});
// A configured MCP answer has the exact shape the test supplied.
const resultSchema = (value: unknown): Schema.Codec<JsonValue> => {
  if (value === null || value === undefined) return Schema.Null;
  if (typeof value === "string") return Schema.String;
  if (typeof value === "number") return Schema.Finite;
  if (typeof value === "boolean") return Schema.Boolean;
  if (Array.isArray(value))
    return Schema.Array(value.length ? Schema.Union(value.map(resultSchema)) : Schema.Never);
  return Schema.Struct(
    Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resultSchema(item)])),
  );
};
const Decision = Schema.Struct({
  decision: Schema.Literals(["confirmed", "cancelled"]),
  note: Schema.optionalKey(Schema.String),
});
const CallAgent = Schema.NullOr(
  Schema.Union([
    Schema.Struct({
      id: Schema.String,
      access: Schema.Literals(["own", "decides", "asks"]),
      kind: Schema.Literal("matter"),
      name: Schema.String,
    }),
    Schema.Struct({
      id: Schema.String,
      access: Schema.Literals(["own", "decides", "asks"]),
      kind: Schema.Literal("quark"),
      quark: Schema.Struct({ id: Schema.String, title: Schema.String }),
      name: Schema.String,
    }),
    Schema.Struct({
      id: Schema.String,
      access: Schema.Literals(["own", "decides", "asks"]),
      kind: Schema.Literal("outside"),
      session: Schema.String,
      name: Schema.optionalKey(Schema.String),
    }),
  ]),
);
const AgentChanges = Schema.Array(
  Schema.Union([
    Schema.Struct({ agent: Schema.String, access: Schema.Literals(["own", "decides", "asks"]) }),
    Schema.Struct({ agent: Schema.String, gone: Schema.Literal(true) }),
  ]),
);
const Item = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  done: Schema.Boolean,
  count: Schema.Finite,
  tags: Schema.Array(Schema.String),
});
const List = Schema.Struct({ items: Schema.Array(Item) });
const ask = {
  title: Schema.String,
  rows: Schema.optionalKey(
    Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  ),
  confirmLabel: Schema.String,
};
const RawResult = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optionalKey(
    Schema.Struct({
      code: Schema.optionalKey(Schema.String),
      message: Schema.String,
      guidance: Schema.optionalKey(Schema.String),
      agentGuidance: Schema.optionalKey(Schema.String),
      detail: Schema.optionalKey(
        Schema.Struct({
          provider: Schema.optionalKey(Schema.String),
          mayHaveRun: Schema.optionalKey(Schema.Boolean),
        }),
      ),
    }),
  ),
});
const asking = { input: ask, output: Decision };
export const workspaceMembers = {
  sendRaw: { input: { message: Schema.String } },
  status: Status,
  getState: { output: Snapshot },
  awaitCalls: { input: { waiting: Schema.Finite, cancellations: Schema.Finite } },
  awaitAgentGone: { input: { agent: Schema.String }, output: AgentChanges },
  increment: { input: { amount: Schema.Finite }, output: Schema.Finite },
  saveSetting: { input: { value: Schema.String } },
  startChild: { output: Status },
  wait: {},
  getSecret: { input: { key: Schema.String }, output: Schema.NullOr(Schema.String) },
  setSecret: { input: { key: Schema.String, value: Schema.String } },
  deleteSecret: { input: { key: Schema.String } },
  heardSecrets: { output: Schema.Array(Schema.String) },
  spoofSecretScope: {
    output: Schema.Struct({ ok: Schema.Boolean, code: Schema.NullOr(Schema.String) }),
  },
  whoCalled: {
    output: Schema.NullOr(Schema.Struct({ quark: Schema.String, title: Schema.String })),
  },
  agentBehind: { output: CallAgent },
  callAuthority: {
    output: Schema.Struct({
      ownAgent: Schema.NullOr(Schema.String),
      caller: Schema.String,
      agent: CallAgent,
      // Every key the agent arrived with: the answer's schema would hide one more.
      heard: Schema.Array(Schema.String),
    }),
  },
  fail: { errors: [Refused] },
  crash: {},
  block: {},
  writeAndCrash: { input: { file: Schema.String } },
  burst: { input: { count: Schema.Finite }, output: Schema.Finite },
  sql: { output: Schema.Struct({ n: Schema.Finite }) },
  confirm: asking,
  confirmLater: { input: ask },
  lateConfirmation: {
    output: Schema.Struct({
      ok: Schema.Boolean,
      value: Schema.Struct({ decision: Schema.Literal("timeout") }),
    }),
  },
  confirmedIncrement: { input: { amount: Schema.Finite }, output: Schema.Finite },
  relayConfirmedIncrement: { input: { amount: Schema.Finite }, output: Schema.Finite },
  confirmIgnoringSignal: asking,
  confirmThenAllowed: {
    input: ask,
    output: Schema.Struct({ ...Decision.fields, allowed: Schema.Boolean }),
  },
  confirmWhenReleased: asking,
  confirmTwice: { output: Schema.Array(Decision) },
  dropOne: {},
  confirmAndReturn: { output: Schema.Null },
  release: {},
  open: { output: Schema.String },
  openLater: {},
  notify: {
    input: {
      title: Schema.String,
      body: Schema.optionalKey(Schema.String),
      key: Schema.optionalKey(Schema.String),
      place: Schema.optionalKey(
        Schema.Struct({
          view: Schema.String,
          params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
        }),
      ),
    },
    output: Schema.Null,
  },
  notifyAgent: { input: { text: Schema.String }, output: Schema.Literal("sent") },
  tellAgent: { input: { text: Schema.String }, output: Schema.Literal("sent") },
  heardAgents: { output: AgentChanges },
  heardLater: { output: Schema.Array(CallAgent) },
  log: {
    input: {
      level: Schema.String,
      message: Schema.String,
      fields: Schema.optionalKey(
        Schema.Struct({
          app: Schema.optionalKey(Schema.String),
          at: Schema.optionalKey(Schema.Finite),
        }),
      ),
      big: Schema.optionalKey(Schema.Boolean),
    },
  },
  flood: { input: { count: Schema.Finite } },
  list: List,
  listSeed: { input: { n: Schema.Finite } },
  listEdit: { input: { index: Schema.Finite } },
  listSet: { input: { index: Schema.Finite } },
  listAppend: {},
  listRead: { output: List },
  listRows: {
    input: { kind: Schema.Literals(["species", "subclass", "mapped", "hidden"]) },
    output: Schema.Struct({ rows: Schema.Array(Schema.Finite) }),
  },
};
const gatedMembers = Object.fromEntries(
  Object.entries(workspaceMembers).map(([name, spec]) => [
    name,
    name === options.gated?.member ? { ...spec, permission: options.permission } : spec,
  ]),
) as typeof workspaceMembers;
export const Workspace = defineService("workspace", gatedMembers);
const publicVersion = (provider: string, name: string, version: number) => {
  const versions = publicInterface({ provider, name }, { [`v${version}`]: gatedMembers });
  const token = Object.values(versions)[0];
  if (!token) throw new Error("No fixture contract version");
  return token;
};
export const Public = Object.entries(
  options.exports ?? { [`${options.id ?? "fixture"}.workspace`]: 1 },
).map(([address, version]) =>
  publicVersion(options.id ?? "fixture", address.split(".").slice(1).join("."), version),
);
export const Dependency = publicVersion(
  options.dependency?.quark ?? "provider",
  options.dependency?.service.split(".").slice(1).join(".") ?? "workspace",
  options.dependency?.version ?? 1,
);
export const agentMembers = {
  get: {
    output: options.mcp ? resultSchema(options.mcp.result) : Snapshot,
    tool: { title: "Read fixture", description: "Read fixture", read: true as const },
  },
  getState: { output: options.mcp ? resultSchema(options.mcp.result) : Snapshot },
  createProject: {
    input: { name: Schema.String },
    output: Schema.String,
    ...(options.twoWordTool
      ? { tool: { title: "Create a project", description: "Create the named project" } }
      : {}),
  },
  toolCall: { output: Schema.NullOr(Schema.String) },
  nothing: {},
  agentHere: { output: CallAgent },
  open: { output: Schema.String },
  confirmThenOpen: { output: Schema.String },
  authorityHere: workspaceMembers.callAuthority,
  wait: {},
  big: { output: Schema.Struct({ text: Schema.String }) },
  ship: { output: Schema.Struct({ shipped: Schema.Literal(true) }) },
  deploy: { output: Schema.Struct({ deployed: Schema.Literal("web-app") }) },
  declineThenTwo: { output: Schema.Array(Decision) },
  askFirst: { output: resultSchema(options.mcp?.result) },
  paced: { output: Schema.Finite },
  awaitPaced: { output: Schema.Finite },
  forkGets: { output: Schema.Array(Schema.String) },
  askWhoCalled: workspaceMembers.whoCalled,
  askAgentBehind: workspaceMembers.agentBehind,
  askAuthority: workspaceMembers.callAuthority,
  tellAgent: workspaceMembers.tellAgent,
  openDependency: { output: Schema.String },
  openDependencyLater: {},
  rawDependency: { output: RawResult },
  rawDependencyDuring: { output: RawResult },
  rawDependencyInCall: { output: RawResult },
  askAgentBehindLaterAsQuark: { output: Schema.String },
  writeDependency: { input: { file: Schema.String } },
  confirmTwiceThenWait: {},
  confirmAndReturnThenWait: {},
  confirmBesideDependency: { output: Schema.Null },
  tryConfirmedIncrementDependency: {
    output: Schema.Union([
      Schema.Finite,
      Schema.Struct({ code: Schema.String, message: Schema.String }),
    ]),
  },
  readDependency: { output: Snapshot },
  awaitDependency: { output: Snapshot },
  incrementDependency: { input: { amount: Schema.Finite }, output: Schema.Finite },
  confirmedIncrementDependency: { input: { amount: Schema.Finite }, output: Schema.Finite },
  relayDependency: { input: { amount: Schema.Finite }, output: Schema.Finite },
  waitDependency: {},
  /** Notes `ran <its input>` in its data folder's calls.txt. */
  record: {
    input: { name: Schema.String, token: Schema.optionalKey(Schema.String) },
    output: Schema.String,
  },
  /** Notes `started <name>` there as its handler starts, asks the person,
   * then notes `ran <its input>`. */
  recordAsking: { input: { name: Schema.String }, output: Schema.String },
  failDependency: {
    output: Schema.NullOr(
      Schema.Struct({
        code: Schema.Literal("FIXTURE_REFUSED"),
        message: Schema.String,
        guidance: Schema.String,
        detail: Schema.Struct({ limit: Schema.Finite }),
      }),
    ),
  },
};
for (const spec of Object.values(agentMembers))
  Object.assign(spec, {
    timeout: options.operationTimeoutMs,
    permission: options.permission,
  });
export const Agent = defineService("agent", agentMembers);
