import * as Schema from "effect/Schema";

/**
 * What Matter reads of OpenCode 2's server (`opencode serve`): only the
 * fields it uses, so one it doesn't read may change freely and one it reads
 * fails loudly here. The whole protocol of the binary Matter pins is its
 * OpenAPI document, served at `/openapi.json`; an OpenCode bump compares
 * against it.
 */

const Id = Schema.String.check(Schema.isMinLength(1));
const Count = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0));

/** What a step spent, as `session.step.ended` reports it. */
const Tokens = Schema.Struct({
  input: Count,
  output: Count,
  reasoning: Count,
  cache: Schema.Struct({ read: Count, write: Count }),
});
export type Tokens = typeof Tokens.Type;

/** A failure as OpenCode names it (`provider.auth`, `aborted`,
 * `permission.rejected`), its words, and the HTTP status its provider
 * answered, where it gave one. */
const Failure = Schema.Struct({
  type: Schema.String,
  message: Schema.String,
  status: Schema.optionalKey(Schema.Number.check(Schema.isFinite())),
});
export type Failure = typeof Failure.Type;

const Option = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  description: Schema.optionalKey(Schema.String),
});
const fieldBase = {
  key: Id,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  required: Schema.optionalKey(Schema.Boolean),
  hidden: Schema.optionalKey(Schema.Boolean),
  when: Schema.optionalKey(Schema.Array(Schema.Unknown)),
};
const Bound = Schema.optionalKey(Schema.Union([Schema.Number, Schema.String]));
/** One field of a form OpenCode asks the person to fill (its `question` tool). */
const FormField = Schema.Union([
  Schema.Struct({
    ...fieldBase,
    type: Schema.Literal("string"),
    format: Schema.optionalKey(Schema.Literals(["email", "uri", "date", "date-time"])),
    minLength: Schema.optionalKey(Count),
    maxLength: Schema.optionalKey(Count),
    pattern: Schema.optionalKey(Schema.String),
    default: Schema.optionalKey(Schema.String),
    options: Schema.optionalKey(Schema.Array(Option)),
    custom: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    ...fieldBase,
    type: Schema.Literals(["number", "integer"]),
    minimum: Bound,
    maximum: Bound,
    default: Bound,
  }),
  Schema.Struct({
    ...fieldBase,
    type: Schema.Literal("boolean"),
    default: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    ...fieldBase,
    type: Schema.Literal("multiselect"),
    options: Schema.Array(Option),
    minItems: Schema.optionalKey(Count),
    maxItems: Schema.optionalKey(Count),
    custom: Schema.optionalKey(Schema.Boolean),
    default: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({ ...fieldBase, type: Schema.Literal("external") }),
]);
export type FormField = typeof FormField.Type;

const session = { sessionID: Id };
const part = { ...session, assistantMessageID: Id, ordinal: Count };
const call = { ...session, assistantMessageID: Id, id: Id };
const Content = Schema.Array(
  Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
);

/** Who asked for a compaction: `manual`, a person or Matter; `auto`, OpenCode. */
const CompactionReason = Schema.Literals(["auto", "manual"]);

const event = <T extends string, F extends Schema.Struct.Fields>(type: T, data: F) =>
  Schema.Struct({ type: Schema.Literal(type), data: Schema.Struct(data) });

/** Every event Matter reads, by its `type`; the rest it lets pass. */
export const Event = Schema.Union([
  event("session.created", { ...session, parentID: Schema.optionalKey(Id) }),
  event("session.execution.started", session),
  event("session.execution.succeeded", session),
  event("session.execution.failed", { ...session, error: Failure }),
  event("session.execution.interrupted", { ...session, reason: Schema.String }),
  event("session.inbox.delivered", { ...session, inboxID: Id }),
  event("session.inbox.cancelled", { ...session, inboxID: Id }),
  event("session.step.started", {
    ...session,
    model: Schema.Struct({ id: Id, providerID: Id, variant: Schema.optionalKey(Schema.String) }),
  }),
  event("session.step.ended", { ...session, tokens: Tokens }),
  event("session.text.delta", { ...part, delta: Schema.String }),
  event("session.text.ended", { ...part, text: Schema.String }),
  event("session.reasoning.delta", { ...part, delta: Schema.String }),
  event("session.reasoning.ended", { ...part, text: Schema.String }),
  event("session.tool.input.started", { ...call, name: Schema.String }),
  event("session.tool.called", { ...call, input: Schema.Unknown }),
  event("session.tool.progress", {
    ...call,
    metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  event("session.tool.success", { ...call, content: Content }),
  event("session.tool.failed", { ...call, error: Failure }),
  event("session.compaction.started", { ...session, reason: CompactionReason }),
  event("session.compaction.ended", { ...session, reason: CompactionReason }),
  event("session.compaction.failed", { ...session, reason: CompactionReason, error: Failure }),
  event("session.retry.scheduled", { ...session, error: Schema.optionalKey(Failure) }),
  event("permission.asked", {
    ...session,
    id: Id,
    action: Schema.String,
    resources: Schema.Array(Schema.String),
    metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    source: Schema.optionalKey(Schema.Struct({ type: Schema.String, id: Schema.String })),
  }),
  event("permission.replied", { ...session, requestID: Id }),
  event("form.created", {
    form: Schema.Struct({
      id: Id,
      sessionID: Id,
      title: Schema.String,
      // Whose form it is, as its maker says: free-form, so read where it is used.
      metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
      fields: Schema.Array(FormField),
    }),
  }),
  event("form.replied", { ...session, id: Id }),
  event("form.cancelled", { ...session, id: Id }),
]);
export type Event = typeof Event.Type;

const READ: ReadonlySet<string> = new Set(
  Event.members.map((member) => member.fields.type.literal),
);
/** Whether Matter reads events of `type`: one it reads must decode. */
export const reads = (type: string) => READ.has(type);

/** The envelope every event comes in. */
export const Envelope = Schema.Struct({ type: Schema.String });

// Answers to Matter's requests.

/** A session as `session.create`, `session.get` and `session.fork` answer it. */
export const SessionInfo = Schema.Struct({
  data: Schema.Struct({
    id: Id,
    parentID: Schema.optionalKey(Id),
    location: Schema.Struct({ directory: Schema.String }),
    /** The model it names, if any; a fresh session may leave its default unnamed. */
    model: Schema.optionalKey(
      Schema.Struct({ id: Id, providerID: Id, variant: Schema.optionalKey(Schema.String) }),
    ),
  }),
});

/** One model `model.list` offers, which the session can run on now. */
const Model = Schema.Struct({
  id: Id,
  providerID: Id,
  name: Schema.String,
  capabilities: Schema.Struct({ input: Schema.Array(Schema.String) }),
  variants: Schema.Array(Schema.Struct({ id: Id })),
  limit: Schema.Struct({ context: Count }),
});
export type Model = typeof Model.Type;
export const Models = Schema.Struct({ data: Schema.Array(Model) });
export const DefaultModel = Schema.Struct({
  data: Schema.NullOr(Schema.Struct({ id: Id, providerID: Id })),
});

/** The agents in a folder, with the permission rules each has of its own. */
export const Agents = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Id,
      permissions: Schema.Array(
        Schema.Struct({
          action: Schema.String,
          resource: Schema.String,
          effect: Schema.Literals(["allow", "ask", "deny"]),
        }),
      ),
    }),
  ),
});

/** The integrations a person connected (`integration.list`): their names
 * are who OpenCode runs as. */
export const Integrations = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({ name: Schema.String, connections: Schema.Array(Schema.Unknown) }),
  ),
});

/** `mcp.list`: the servers a session's tools come from, by the names their
 * tools' permissions start with. */
export const McpServers = Schema.Struct({ data: Schema.Array(Schema.Struct({ name: Id })) });

/** A session's history, a page at a time (`session.message.list`). */
export const Messages = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Id, type: Schema.String })),
  cursor: Schema.Struct({ next: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
});

/** A refusal's body: its tag names why (`SessionNotFoundError`, `ConflictError`). */
export const Refusal = Schema.Struct({ _tag: Schema.String, message: Schema.String });
