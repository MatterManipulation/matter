import * as Schema from "effect/Schema";
import { agentStampSchema } from "./agent-stamp.ts";
import { attachmentsSchema, writtenAttachmentsSchema } from "./attachments-schema.ts";
import { CONTEXT_ITEMS_PER_MESSAGE } from "./context-items.ts";
import { contextItemSchema, writtenContextItemSchema } from "./context-items-schema.ts";
import { carriedGluonsSchema } from "./gluons-schema.ts";
import { QUARK_LIMITS } from "./limits.ts";
import { NAME_MAX } from "./naming.ts";

/** How freely an agent works, as the person chooses it in the first open,
 * or the message box’s picker: on its own, deciding when to ask, or
 * asking before each change. Each engine names its own mode for each. */
export const AGENT_ACCESS = ["own", "decides", "asks"] as const;

export type AgentAccess = (typeof AGENT_ACCESS)[number];

/** How much of an agent's work its conversations show, as the person chooses:
 * every step, all but those that went well, none, or only its answers, with
 * a line of what it does while it works (Zen). What waits for the person and
 * what failed show in each. */
export const TOOL_CALLS = ["showAll", "hideSuccessful", "hideAll", "zen"] as const;

export type ToolCalls = (typeof TOOL_CALLS)[number];

/** The engines Matter's agents run on. */
export const AGENT_ENGINES = ["claude", "codex", "opencode", "pi", "antigravity"] as const;

export const AgentEngine = Schema.Literals(AGENT_ENGINES);
export type AgentEngine = typeof AgentEngine.Type;

export const agentEngineSchema = Schema.make<typeof AgentEngine>(AgentEngine.ast);

/** Picker data, including limits where the person meets an engine. */
export const AgentEngineChoice = Schema.Struct({
  id: AgentEngine,
  name: Schema.String,
  /** Where it can start a chat from an earlier point: `none`, nowhere, as
   * an engine that can't cut a conversation (Antigravity). */
  fork: Schema.Literals(["anywhere", "same-folder", "none"]),
  /** It answers a side question: a throwaway copy of the conversation, asked
   * something and gone. */
  side: Schema.Boolean,
  /** Under Decides when to ask: every change still asks. */
  asksEveryTime: Schema.Boolean,
  signIn: Schema.Literals(["command", "external", "none"]),
  account: Schema.String,
  /** Its option for reasoning effort, by ID, which the picker shows beside the models. */
  effort: Schema.optionalKey(Schema.String),
});
export type AgentEngineChoice = typeof AgentEngineChoice.Type;

/** Each engine by the name the person knows it by. */
export const AGENT_ENGINE_NAMES = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  antigravity: "Antigravity",
} as const satisfies Record<AgentEngine, string>;

/** An engine by the name the person knows it by. */
export function agentEngineName(engine: AgentEngine): string {
  return AGENT_ENGINE_NAMES[engine];
}

/** Each engine's permission mode for every access level and its read-only
 * (plan) mode: the one mapping shared by session storage and the engine table.
 * Not re-exported from `@matter/sdk`'s public entry points. */
export const ENGINE_MODES = {
  claude: {
    modes: { own: "bypassPermissions", decides: "auto", asks: "default" },
    readOnlyMode: "plan",
  },
  codex: {
    modes: { own: "agent-full-access", decides: "agent", asks: "read-only" },
    // Plan mode, not the read-only preset: that one asks, and a yes would grant a write.
    readOnlyMode: "plan",
  },
  opencode: {
    modes: { own: "full-access", decides: "auto-edit", asks: "supervised" },
    readOnlyMode: "plan",
  },
  pi: {
    modes: { own: "own", decides: "decides", asks: "asks" },
    readOnlyMode: "read-only",
  },
  antigravity: {
    modes: { own: "own", decides: "decides", asks: "asks" },
    readOnlyMode: "read-only",
  },
} as const satisfies Record<
  AgentEngine,
  { readonly modes: Record<AgentAccess, string>; readonly readOnlyMode: string }
>;

/** The mode a conversation takes from `from` to `to` as it moves there:
 * never more access than it had. None stays none, so the person's access
 * applies; the read-only mode and the mode for each of the person's accesses
 * become the same on `to`; any other is kept as it is, for `to` to refuse,
 * which holds it at `needsChoice` until the person picks. */
export function carriedMode(
  from: AgentEngine,
  mode: string | undefined,
  to: AgentEngine,
): string | undefined {
  if (mode === undefined) return undefined;
  if (mode === ENGINE_MODES[from].readOnlyMode) return ENGINE_MODES[to].readOnlyMode;
  const access = AGENT_ACCESS.find((each) => ENGINE_MODES[from].modes[each] === mode);
  return access ? ENGINE_MODES[to].modes[access] : mode;
}

/** How long after a conversation's last turn its engine's prompt cache
 * typically still holds it, for both engines: a fork reads it from the cache
 * until then, and past it Matter suggests compacting a large context. Measured
 * 2026-11-03, minutes after the parent's turn: Claude's fork read 33,489 of
 * 33,543 input tokens cached, Codex's 28,544 of 31,234. Matter can't see the
 * cache, so this is what usually happens, never a promise. */
export const ENGINE_CACHE_MS = 60 * 60_000;

/** A quark's name for one of its agents, unique within its installation. */
export const agentKeySchema = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,127}$/));
export type AgentKey = typeof agentKeySchema.Type;

/** What a quark says an agent is. Its folder is fixed once recorded; its
 * model and other options can be chosen before its first connection. */
export const agentDescriptorSchema = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(NAME_MAX)),
  /** Where a new agent starts, saved on creation only: `switchEngine` moves it. */
  engine: agentEngineSchema,
  /** Initial option values, saved on creation only; without them a new agent
   * starts on the person's last pick for its engine. Reopening an existing agent
   * with different choices never overrides its saved choices. Mode is person-only. */
  choices: Schema.optional(
    Schema.Record(
      Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(256)),
      Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(512)),
    ),
  ),
  /** Where it works, as chosen: never substituted. */
  folder: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(4_096)),
  /** Told before its first prompt, and again before the next one whenever they change. */
  instructions: Schema.optional(
    Schema.String.check(Schema.isMinCodePoints(1)).check(
      Schema.isMaxCodePoints(QUARK_LIMITS.agentResultBytes),
    ),
  ),
  /** Where it works, as the person knows it ("My quarks / Reading list"):
   * Matter's waiting and finished cards name its conversation with it. */
  place: Schema.optional(
    Schema.Trim.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(120)),
  ),
  /** `read` starts it in its engine's read-only mode (each engine's plan
   * mode), saved on creation only, as if the person chose it:
   * the person may change it. Without it, it starts as the person chose
   * agents work in Settings → Providers; a quark can only ask for less. The mode
   * covers the engine's own edits and commands and the person's other MCP
   * servers; Matter's tools, the quark's own among them, still run unasked. */
  access: Schema.optional(Schema.Literal("read")),
});
export type AgentDescriptor = typeof agentDescriptorSchema.Type;

/** The longest message a quark may send an agent, as the composer allows the person. */
export const AGENT_MESSAGE_MAX = 200_000;

/** Who a message is from, as a quark may say: the person, or the quark
 * itself, passing on, as `writer`, what the agent behind a call it serves
 * wrote, as Matter stamped that agent. Matter stamps its own and tasks' endings. */
const agentOriginSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("person") }),
  Schema.Struct({ kind: Schema.Literal("quark"), writer: Schema.optionalKey(agentStampSchema) }),
]);
export type AgentOrigin = typeof agentOriginSchema.Type;

/** A message's words, at most AGENT_MESSAGE_MAX characters (code points: an
 * emoji is one, though the browser counts two). The box, the window's send
 * and the journal all judge by this. */
export const agentMessageTextSchema = Schema.String.check(
  Schema.isMaxCodePoints(AGENT_MESSAGE_MAX),
);

/** How many characters `text` is past the limit, counted as the schema
 * counts them; 0 when it fits. */
export function charactersOver(text: string): number {
  return Schema.is(agentMessageTextSchema)(text) ? 0 : [...text].length - AGENT_MESSAGE_MAX;
}

const messageFields = {
  /** The same ID again is the same message: written once. */
  id: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(128)),
  text: agentMessageTextSchema,
  context: Schema.optional(
    Schema.mutable(Schema.Array(contextItemSchema)).check(
      Schema.isMaxLength(CONTEXT_ITEMS_PER_MESSAGE),
    ),
  ),
  /** Quarks' live items it carries, as their owners stamped them: the
   * agent reads a pointer to each in Matter's frame. */
  gluons: Schema.optional(carriedGluonsSchema),
  /** What the person attached, as Matter kept it (AgentControlsBridge.attach):
   * a record Matter's store made, sent as it was made. */
  attachments: Schema.optional(attachmentsSchema),
};
const saysSomething = Schema.makeFilter(
  (message: {
    readonly text: string;
    readonly context?: readonly unknown[] | undefined;
    readonly gluons?: readonly unknown[] | undefined;
    readonly attachments?: readonly unknown[] | undefined;
  }) =>
    message.text.trim() !== "" ||
    (message.context?.length ?? 0) > 0 ||
    (message.gluons?.length ?? 0) > 0 ||
    (message.attachments?.length ?? 0) > 0,
  { message: "A message has words, items, gluons or attachments" },
);

/** What the person wrote, as a quark's method takes it and its state keeps
 * it, to hand to an agent as theirs (`QuarkAgent.send`): its id makes a
 * repeat the same message. It is the message in its JSON form, with every
 * limit Matter holds a message to; Matter reads it as `agentMessageSchema`
 * when it is sent. */
export const personMessageSchema = Schema.Struct({
  id: messageFields.id,
  text: messageFields.text,
  context: Schema.optionalKey(
    Schema.Array(writtenContextItemSchema).check(Schema.isMaxLength(CONTEXT_ITEMS_PER_MESSAGE)),
  ),
  gluons: Schema.optionalKey(carriedGluonsSchema),
  attachments: Schema.optionalKey(writtenAttachmentsSchema),
}).check(saysSomething);
export type PersonMessage = typeof personMessageSchema.Type;

export const agentMessageSchema = Schema.Struct({
  id: messageFields.id,
  text: messageFields.text,
  from: agentOriginSchema,
  context: messageFields.context,
  gluons: messageFields.gluons,
  attachments: messageFields.attachments,
})
  .check(saysSomething)
  .check(
    Schema.makeFilter((message) => !message.attachments || message.from.kind === "person", {
      message: "Only the person's messages carry attachments",
    }),
  );
export type AgentMessage = typeof agentMessageSchema.Type;

/** The person's New chat from here on one of the quark's agents
 * (`QuarkDefinition.fork`): the agent it forks, and what the fork is called
 * unless the quark names it. `summary`: it starts from a compacted summary. */
export interface AgentForkRequest {
  from: AgentKey;
  name: string;
  summary: boolean;
}

/** Where the quark keeps the fork: its new key (unused), and its name and
 * place when they differ from what Matter suggested. Its engine, folder,
 * instructions and access are its parent's. */
export interface AgentForkPlace {
  key: AgentKey;
  name?: string;
  place?: string;
}
