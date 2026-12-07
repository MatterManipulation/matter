import * as Schema from "effect/Schema";

/**
 * What Matter reads of the Agent Client Protocol as `agy acp` speaks it: only
 * the messages Antigravity's driver uses and only their fields it reads, so
 * one it doesn't read may change freely and one it reads fails loudly here.
 * Recorded from `agy` 1.5.15 (`tests/fixtures/antigravity`): `agy` adds
 * fields of its own (a call's `name` and `args`), which Matter reads where it
 * says so and drops elsewhere.
 */
const optionalText = Schema.optional(Schema.NullOr(Schema.String));

/** `initialize`: who answered, whether a prompt may carry images and
 * files' text, and whether a session may be given more folders than its own. */
export const initialized = Schema.Struct({
  agentInfo: Schema.optional(Schema.NullOr(Schema.Struct({ version: Schema.String }))),
  agentCapabilities: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        promptCapabilities: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              image: Schema.optional(Schema.Boolean),
              embeddedContext: Schema.optional(Schema.Boolean),
            }),
          ),
        ),
        sessionCapabilities: Schema.optional(
          Schema.NullOr(Schema.Struct({ additionalDirectories: Schema.optional(Schema.Unknown) })),
        ),
        _meta: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
      }),
    ),
  ),
});

/** An answer Matter only waits for. */
export const done = Schema.Unknown;

const choice = Schema.Struct({
  value: Schema.String,
  name: Schema.String,
  description: optionalText,
});
/** One of a session's options, as `session/new`, `session/resume`,
 * `session/set_config_option` and `config_option_update` list them: a select
 * whose values may come in groups. */
const configOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  category: optionalText,
  type: Schema.String,
  currentValue: Schema.optional(Schema.String),
  options: Schema.optional(
    Schema.Array(
      Schema.Union([
        choice,
        Schema.Struct({ group: Schema.String, name: Schema.String, options: Schema.Array(choice) }),
      ]),
    ),
  ),
});
export type ConfigOption = typeof configOption.Type;

/** `session/new` and `session/resume`. */
export const sessionOpened = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  modes: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        currentModeId: Schema.String,
        availableModes: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
      }),
    ),
  ),
  configOptions: Schema.optional(Schema.NullOr(Schema.Array(configOption))),
});

/** `session/set_config_option`: every option as it stands after. */
export const configured = Schema.Struct({ configOptions: Schema.Array(configOption) });

const count = Schema.optional(Schema.NullOr(Schema.Finite));
/** `session/prompt`: why the prompt's turn stopped, and what it used. */
export const promptEnded = Schema.Struct({
  stopReason: Schema.String,
  usage: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        inputTokens: count,
        outputTokens: count,
        totalTokens: count,
        thoughtTokens: count,
        cachedReadTokens: count,
        cachedWriteTokens: count,
      }),
    ),
  ),
});
export type PromptEnded = typeof promptEnded.Type;

/** A tool call as `tool_call`, `tool_call_update` and a permission request
 * carry it. `name` is `agy`'s own: its tool (`run_command`, `write_file`,
 * `mcp_<server>_<tool>`). */
const toolCallFields = {
  toolCallId: Schema.String,
  name: Schema.optional(Schema.String),
  title: optionalText,
  kind: optionalText,
  status: optionalText,
  locations: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({ path: Schema.String, line: Schema.optional(Schema.NullOr(Schema.Finite)) }),
      ),
    ),
  ),
  rawInput: Schema.optional(Schema.Unknown),
  rawOutput: Schema.optional(Schema.Unknown),
  content: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
};
const toolCall = Schema.Struct(toolCallFields);
export type ToolCall = typeof toolCall.Type;

/** One part of a call's `content`: a diff, or a block of words or an image
 * (`data`, its bytes in base64). */
export const toolContent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("diff"),
    path: Schema.String,
    oldText: optionalText,
    newText: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("content"),
    content: Schema.Struct({
      type: Schema.String,
      text: Schema.optional(Schema.String),
      data: Schema.optional(Schema.String),
    }),
  }),
]);

/** `session/update`'s `update`, of the kinds Matter reads. */
export const sessionUpdate = Schema.Union([
  Schema.Struct({
    sessionUpdate: Schema.Literals(["agent_message_chunk", "agent_thought_chunk"]),
    content: Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
  }),
  Schema.Struct({
    sessionUpdate: Schema.Literals(["tool_call", "tool_call_update"]),
    ...toolCallFields,
  }),
  Schema.Struct({
    sessionUpdate: Schema.Literal("usage_update"),
    used: Schema.Finite,
    size: Schema.Finite,
  }),
  Schema.Struct({
    sessionUpdate: Schema.Literal("available_commands_update"),
    availableCommands: Schema.Array(
      Schema.Struct({ name: Schema.String, description: optionalText }),
    ),
  }),
  Schema.Struct({
    sessionUpdate: Schema.Literal("config_option_update"),
    configOptions: Schema.Array(configOption),
  }),
]);
export type SessionUpdate = typeof sessionUpdate.Type;
/** The kinds `sessionUpdate` reads: any other is one Matter shows nothing of. */
export const READ_UPDATES: ReadonlySet<string> = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "usage_update",
  "available_commands_update",
  "config_option_update",
]);

export const notification = Schema.Struct({
  sessionId: Schema.String,
  update: Schema.Struct({ sessionUpdate: Schema.String }),
});

/** `session/request_permission`. */
export const permissionRequest = Schema.Struct({
  sessionId: Schema.String,
  toolCall,
  options: Schema.Array(
    Schema.Struct({
      optionId: Schema.String,
      name: Schema.String,
      kind: Schema.String,
    }),
  ),
});
export type PermissionRequest = typeof permissionRequest.Type;

/** The most questions one form asks, each a field and its words beside it,
 * and the options one offers; a form past them is declined whole. */
const FORM_FIELDS = 40;
const formOptions = Schema.Array(Schema.Struct({ const: Schema.String, title: Schema.String }))
  .check(Schema.isMinLength(1))
  .check(Schema.isMaxLength(50));
const formField = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("array"),
    title: Schema.String,
    items: Schema.Struct({ anyOf: formOptions }),
  }),
  Schema.Struct({ type: Schema.Literal("string"), title: Schema.String, oneOf: formOptions }),
  Schema.Struct({
    type: Schema.Literal("string"),
    title: Schema.String,
    oneOf: Schema.optionalKey(Schema.Never),
  }),
]);

/** `elicitation/create`, as `agy` asks its `ask_question` tool's questions
 * once a client says it shows forms: each a choice (`q1`) or several, with
 * the person's own words in a field beside it (`q1_other`). */
export const elicitation = Schema.Struct({
  toolCallId: Schema.String,
  mode: Schema.Literal("form"),
  requestedSchema: Schema.Struct({
    properties: Schema.Record(Schema.String, formField).check(
      Schema.makeFilter((all) => Object.keys(all).length <= FORM_FIELDS),
    ),
  }),
});
export type Elicitation = typeof elicitation.Type;
