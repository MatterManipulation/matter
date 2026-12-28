import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * What Matter reads of `codex app-server`'s protocol: only the fields it uses,
 * so one it doesn't read may change freely and one it reads fails loudly here.
 * The whole protocol of the version Matter was tried with (`triedWith`) prints with
 * `codex app-server generate-ts --experimental --out <dir>`; a Codex bump
 * compares against it.
 */
const id = Schema.NonEmptyString;
/** A JSON-RPC request's ID, which `serverRequest/resolved` names again. */
const requestId = Schema.Union([Schema.String, Schema.Finite]);
// Answers to Matter's requests.
/** `thread/start` and `thread/resume`. */
export const threadOpened = Schema.Struct({
  thread: Schema.Struct({ id }),
  model: Schema.NonEmptyString,
  reasoningEffort: Schema.NullOr(Schema.String),
  serviceTier: Schema.NullOr(Schema.String),
});
/** `thread/closed`: the app server unloaded a thread. */
export const threadClosed = Schema.Struct({ threadId: id });
/** `turn/start`. */
export const turnBegun = Schema.Struct({ turn: Schema.Struct({ id }) });
/** A thread as Codex reads it back: its configured model and effort, which
 * Matter reads for a subagent's row. */
export const threadRead = Schema.Struct({
  thread: Schema.Struct({
    model: Schema.optional(Schema.NullOr(Schema.String)),
    reasoningEffort: Schema.optional(Schema.NullOr(Schema.String)),
  }),
});
/** `turn/steer`: the turn that took the input. */
export const steered = Schema.Struct({ turnId: id });
/** An answer Matter only waits for. */
export const done = Schema.Unknown;
const model = Schema.Struct({
  id,
  displayName: Schema.String,
  description: Schema.String,
  hidden: Schema.Boolean,
  supportedReasoningEfforts: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        reasoningEffort: Schema.NonEmptyString,
        description: Schema.String,
      }),
    ),
  ),
  defaultReasoningEffort: Schema.NonEmptyString,
  inputModalities: Schema.mutable(Schema.Array(Schema.String)),
  serviceTiers: Schema.mutable(
    Schema.Array(Schema.Struct({ id, name: Schema.String, description: Schema.String })),
  ),
  /** The older names of its tiers, which the person's setup may still use ("fast"). */
  additionalSpeedTiers: Schema.mutable(Schema.Array(Schema.String)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  isDefault: Schema.Boolean,
});
export type Model = Schema.Schema.Type<typeof model>;
export const modelPage = Schema.Struct({
  data: Schema.mutable(Schema.Array(model)),
  nextCursor: Schema.NullOr(Schema.String),
});
const iconAssets = Schema.Struct({
  "256_square": Schema.optionalKey(Schema.Unknown),
  "256_circle": Schema.optionalKey(Schema.Unknown),
  original: Schema.optionalKey(Schema.Unknown),
});
export const readAppIcons = Schema.decodeUnknownOption(iconAssets);

/** Both plugin/installed and plugin/list report the engine's effective settings.
 * Paths identify a local marketplace to Codex and never leave the driver. */
const pluginText = Schema.optionalKey(Schema.NullOr(Schema.String));
export const pluginMarkets = Schema.Struct({
  marketplaceLoadErrors: Schema.Array(Schema.Unknown),
  marketplaces: Schema.Array(
    Schema.Struct({
      name: id,
      path: Schema.NullOr(id),
      plugins: Schema.Array(
        Schema.Struct({
          id,
          name: id,
          installed: Schema.Boolean,
          enabled: Schema.Boolean,
          installPolicy: Schema.String,
          availability: Schema.String,
          source: Schema.Struct({ type: Schema.String }),
          interface: Schema.NullOr(
            Schema.Struct({
              displayName: pluginText,
              shortDescription: pluginText,
              logoUrl: pluginText,
              logoDarkUrl: pluginText,
            }),
          ),
        }),
      ),
    }),
  ),
});

/** `app/list` includes the public directory. Only `app/installed` reports
 * whether a connector actually has a tool the model can call. */
export const appPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id,
      name: Schema.NonEmptyString,
      description: Schema.NullOr(Schema.String),
      installUrl: Schema.NullOr(Schema.String),
      iconAssets: Schema.optionalKey(Schema.Unknown),
      logoUrl: Schema.optionalKey(Schema.Unknown),
    }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
});
export const installedApps = Schema.Struct({
  apps: Schema.Array(
    Schema.Struct({
      id,
      runtimeName: Schema.NullOr(Schema.String),
      enabled: Schema.Boolean,
      callable: Schema.Boolean,
    }),
  ),
});
/** Optional display metadata for the exact IDs returned by app/installed. */
export const appDetails = Schema.Struct({
  apps: Schema.Array(
    Schema.Struct({
      id,
      name: Schema.String,
      description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      iconUrl: Schema.optionalKey(Schema.Unknown),
      iconUrlDark: Schema.optionalKey(Schema.Unknown),
      pluginDisplayNames: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
    }),
  ),
});
/** A page of the thread's MCP servers, each with its tools' `_meta`, where
 * an app is declared, and its plugin and web origin, when it has them. */
export const mcpServersPage = Schema.Struct({
  data: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        /** Whether the thread is connected to it now: `connected`, `starting`, or why not. */
        runtimeStatus: Schema.optional(Schema.NullOr(Schema.String)),
        pluginId: Schema.optional(Schema.NullOr(Schema.String)),
        httpOrigin: Schema.optional(Schema.NullOr(Schema.String)),
        tools: Schema.Record(
          Schema.String,
          Schema.UndefinedOr(
            Schema.Struct({
              name: Schema.String,
              title: Schema.optional(Schema.Unknown),
              description: Schema.optional(Schema.Unknown),
              inputSchema: Schema.optional(Schema.Unknown),
              outputSchema: Schema.optional(Schema.Unknown),
              _meta: Schema.optional(Schema.Unknown),
              annotations: Schema.optional(Schema.Unknown),
            }),
          ),
        ),
      }),
    ),
  ),
  nextCursor: Schema.NullOr(Schema.String),
});
/** `skills/list`: the skills of each folder asked about. */
export const skillsList = Schema.Struct({
  data: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        skills: Schema.mutable(
          Schema.Array(
            Schema.Struct({
              name: Schema.NonEmptyString,
              description: Schema.String,
              shortDescription: Schema.optional(Schema.NullOr(Schema.String)),
              interface: Schema.optional(
                Schema.NullOr(
                  Schema.Struct({
                    shortDescription: Schema.optional(Schema.NullOr(Schema.String)),
                  }),
                ),
              ),
              path: Schema.NonEmptyString,
              enabled: Schema.Boolean,
            }),
          ),
        ),
      }),
    ),
  ),
});
/** `account/read`: no account is signed out, when the provider needs one. */
export const accountRead = Schema.Struct({
  account: Schema.NullOr(
    Schema.Struct({
      type: Schema.String,
      email: Schema.optional(Schema.NullOr(Schema.String)),
      planType: Schema.optional(Schema.NullOr(Schema.String)),
      workspaceName: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  requiresOpenaiAuth: Schema.Boolean,
});
/** `config/read`: the person's own setup, as it holds in a folder. */
export const configRead = Schema.Struct({
  config: Schema.StructWithRest(
    Schema.Struct({
      model: Schema.optional(Schema.NullOr(Schema.String)),
      model_reasoning_effort: Schema.optional(Schema.NullOr(Schema.String)),
      service_tier: Schema.optional(Schema.NullOr(Schema.String)),
    }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
});
/** `mcpServer/startupStatus/updated`: one of the thread's servers started, or
 * didn't (`status`: `starting`, `ready`, `failed` or `cancelled`). */
export const serverStartup = Schema.Struct({
  name: Schema.String,
  status: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
/** `config/read` for its MCP servers: how each is reached, and the layer,
 * the person's file or a project's, each of its keys came from. */
export const mcpServersConfig = Schema.Struct({
  config: Schema.StructWithRest(
    Schema.Struct({
      mcp_servers: Schema.optional(
        Schema.NullOr(
          Schema.Record(
            Schema.String,
            Schema.StructWithRest(
              Schema.Struct({
                command: Schema.optional(Schema.NullOr(Schema.String)),
                args: Schema.optional(Schema.NullOr(Schema.mutable(Schema.Array(Schema.String)))),
                cwd: Schema.optional(Schema.NullOr(Schema.String)),
                url: Schema.optional(Schema.NullOr(Schema.String)),
              }),
              [Schema.Record(Schema.String, Schema.Unknown)],
            ),
          ),
        ),
      ),
    }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
  origins: Schema.Record(Schema.String, Schema.UndefinedOr(Schema.Struct({ name: Schema.Json }))),
});
export type McpServersConfig = Schema.Schema.Type<typeof mcpServersConfig>;
/** A configuration layer's source, as far as Matter names it to the person. */
export const configLayer = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    dotCodexFolder: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
/** One plan limit, kept whole: `quota.ts` reads its windows, and a sparse
 * update merges into it field by field. */
const rateLimit = Schema.StructWithRest(Schema.Struct({ limitId: Schema.NullOr(Schema.String) }), [
  Schema.Record(Schema.String, Schema.Unknown),
]);
export type RateLimit = Schema.Schema.Type<typeof rateLimit>;
/** `account/rateLimits/read`. */
export const rateLimitsRead = Schema.Struct({
  rateLimits: rateLimit,
  rateLimitsByLimitId: Schema.NullOr(Schema.Record(Schema.String, rateLimit)),
});
// Notifications.
/** Why a turn failed: Codex's words, and its own code for the cause
 * (`codexErrorInfo`), read only for the causes Matter names, so a shape it
 * adds later is none of them rather than a turn's end Matter can't read. */
const turnError = Schema.Struct({
  message: Schema.String,
  codexErrorInfo: Schema.optional(Schema.Unknown),
  additionalDetails: Schema.optional(Schema.NullOr(Schema.String)),
});
export type TurnError = Schema.Schema.Type<typeof turnError>;
const failedConnection = Schema.Struct({
  httpStatusCode: Schema.optional(Schema.NullOr(Schema.Number)),
});
/** A turn error's `codexErrorInfo` when a connection to Codex's service failed. */
export const connectionFailure = Schema.Union([
  Schema.Struct({ httpConnectionFailed: failedConnection }),
  Schema.Struct({ responseStreamConnectionFailed: failedConnection }),
  Schema.Struct({ responseStreamDisconnected: failedConnection }),
]);
export const turnNotice = Schema.Struct({
  threadId: id,
  turn: Schema.Struct({
    id,
    status: Schema.Literals(["completed", "interrupted", "failed", "inProgress"]),
    error: Schema.NullOr(turnError),
  }),
});
/** What turn a notification belongs to, read before what it says. */
export const turnRef = Schema.Struct({ threadId: id, turn: Schema.Struct({ id }) });
export const turnScoped = Schema.Struct({ threadId: id, turnId: id });
export const itemNotice = Schema.Struct({
  threadId: id,
  turnId: id,
  item: Schema.StructWithRest(Schema.Struct({ type: Schema.String, id }), [
    Schema.Record(Schema.String, Schema.Unknown),
  ]),
});
const itemRef = { threadId: id, turnId: id, itemId: id };
/** An agent message's text, or a command's output. */
export const delta = Schema.Struct({ ...itemRef, delta: Schema.String });
export const summaryDelta = Schema.Struct({
  ...itemRef,
  delta: Schema.String,
  summaryIndex: Schema.Finite.check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
});
const fileChange = Schema.Struct({
  path: Schema.NonEmptyString,
  kind: Schema.Union([
    Schema.Struct({ type: Schema.Literal("add") }),
    Schema.Struct({ type: Schema.Literal("delete") }),
    Schema.Struct({ type: Schema.Literal("update"), move_path: Schema.NullOr(Schema.String) }),
  ]),
  diff: Schema.String,
});
export type FileChange = Schema.Schema.Type<typeof fileChange>;
export const patchUpdated = Schema.Struct({
  ...itemRef,
  changes: Schema.mutable(Schema.Array(fileChange)),
});
export const planUpdated = Schema.Struct({
  threadId: id,
  turnId: id,
  plan: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        step: Schema.String,
        status: Schema.Literals(["pending", "inProgress", "completed"]),
      }),
    ),
  ),
});
const tokens = Schema.Struct({
  totalTokens: Schema.Finite.check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
  inputTokens: Schema.Finite.check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
  cachedInputTokens: Schema.Finite.check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
  cacheWriteInputTokens: Schema.Finite.check(Schema.isInt()).check(
    Schema.isGreaterThanOrEqualTo(0),
  ),
  outputTokens: Schema.Finite.check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
  reasoningOutputTokens: Schema.Finite.check(Schema.isInt()).check(
    Schema.isGreaterThanOrEqualTo(0),
  ),
});
export type Tokens = Schema.Schema.Type<typeof tokens>;
export const tokenUsage = Schema.Struct({
  threadId: id,
  turnId: id,
  tokenUsage: Schema.Struct({
    total: tokens,
    /** The latest request's own, which is also what the context holds now. */
    last: tokens,
    modelContextWindow: Schema.NullOr(
      Schema.Finite.check(Schema.isInt()).check(Schema.isGreaterThan(0)),
    ),
  }),
});
export const rateLimitsUpdated = Schema.Struct({ rateLimits: rateLimit });
export const resolved = Schema.Struct({ threadId: id, requestId });
export const warning = Schema.Struct({
  threadId: Schema.NullOr(Schema.String),
  message: Schema.NonEmptyString,
});
/** A deprecation notice, or a problem with the person's setup. */
export const advisory = Schema.Struct({
  summary: Schema.NonEmptyString,
  details: Schema.optional(Schema.NullOr(Schema.String)),
});
export const rerouted = Schema.Struct({
  threadId: id,
  fromModel: Schema.String,
  toModel: Schema.String,
});
export const errorNotice = Schema.Struct({
  threadId: id,
  turnId: id,
  willRetry: Schema.Boolean,
  error: turnError,
});
// Items, by `type`: each read once its notification's own shape has been.
const status = Schema.Literals(["inProgress", "completed", "failed", "declined", "interrupted"]);
export type ItemStatus = Schema.Schema.Type<typeof status>;
const commandAction = Schema.Struct({
  type: Schema.String,
  command: Schema.String,
  path: Schema.optional(Schema.NullOr(Schema.String)),
});
export type CommandAction = Schema.Schema.Type<typeof commandAction>;
export const items = {
  userMessage: Schema.Struct({
    id,
    clientId: Schema.NullOr(Schema.String),
    content: Schema.mutable(
      Schema.Array(
        Schema.StructWithRest(
          Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
          [Schema.Record(Schema.String, Schema.Unknown)],
        ),
      ),
    ),
  }),
  agentMessage: Schema.Struct({
    id,
    text: Schema.String,
    phase: Schema.NullOr(Schema.Literals(["commentary", "final_answer"])),
    /** `async` for questions asked without waiting (`request_user_input_async`),
     * whose answer is the next input. */
    delivery: Schema.optional(Schema.NullOr(Schema.String)),
    questions: Schema.optional(
      Schema.NullOr(
        Schema.Array(
          Schema.Struct({
            title: Schema.String,
            options: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
          }),
        ),
      ),
    ),
  }),
  reasoning: Schema.Struct({ id, summary: Schema.mutable(Schema.Array(Schema.String)) }),
  /** A plan proposed in plan mode, as Markdown. */
  plan: Schema.Struct({ id, text: Schema.String }),
  commandExecution: Schema.Struct({
    id,
    command: Schema.String,
    status,
    commandActions: Schema.mutable(Schema.Array(commandAction)),
    aggregatedOutput: Schema.NullOr(Schema.String),
  }),
  fileChange: Schema.Struct({ id, changes: Schema.mutable(Schema.Array(fileChange)), status }),
  mcpToolCall: Schema.Struct({
    id,
    server: Schema.String,
    tool: Schema.String,
    status,
    arguments: Schema.Unknown,
    result: Schema.NullOr(
      Schema.Struct({
        content: Schema.mutable(Schema.Array(Schema.Json)),
        structuredContent: Schema.optional(Schema.NullOr(Schema.Json)),
        _meta: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
      }),
    ),
    error: Schema.NullOr(Schema.Struct({ message: Schema.String })),
  }),
  /** A call on a subagent (spawn, message, wait): its status is the call's. */
  collabAgentToolCall: Schema.Struct({
    id,
    tool: Schema.String,
    status,
    receiverThreadIds: Schema.mutable(Schema.Array(Schema.String)),
    prompt: Schema.NullOr(Schema.String),
    model: Schema.NullOr(Schema.String),
    reasoningEffort: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  /** A subagent's life, reported in its parent's thread. */
  subAgentActivity: Schema.Struct({
    id,
    kind: Schema.Literals(["started", "interacted", "interrupted", "completed"]),
    agentThreadId: id,
    agentPath: Schema.String,
  }),
  webSearch: Schema.Struct({ id, query: Schema.String }),
  imageView: Schema.Struct({ id, path: Schema.String }),
  /** A picture the engine generated: its bytes in base64 once made (empty
   * before), where it saved them, and why it couldn't. */
  imageGeneration: Schema.Struct({
    id,
    status: Schema.String,
    revisedPrompt: Schema.NullOr(Schema.String),
    result: Schema.String,
    failure: Schema.NullOr(
      Schema.StructWithRest(Schema.Struct({ type: Schema.String }), [
        Schema.Record(Schema.String, Schema.Unknown),
      ]),
    ),
    savedPath: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  contextCompaction: Schema.Struct({ id }),
};
export type Items = {
  [K in keyof typeof items]: Schema.Schema.Type<(typeof items)[K]> & {
    type: K;
  };
};
export type Item = Items[keyof Items];
// Requests Codex makes of Matter.
/** One of the choices a command approval offers; one Matter can't carry back
 * isn't offered. */
export const commandDecision = Schema.Union([
  Schema.Literals(["accept", "acceptForSession", "decline", "cancel"]),
  Schema.Struct({
    acceptWithExecpolicyAmendment: Schema.Struct({
      execpolicy_amendment: Schema.mutable(Schema.Array(Schema.String)),
    }),
  }),
  Schema.Struct({
    applyNetworkPolicyAmendment: Schema.Struct({
      network_policy_amendment: Schema.Struct({
        host: Schema.String,
        action: Schema.Literals(["allow", "deny"]),
      }),
    }),
  }),
]);
export type CommandDecision = Schema.Schema.Type<typeof commandDecision>;
const asked = { threadId: id, turnId: id, itemId: id };
export const commandApproval = Schema.Struct({
  ...asked,
  reason: Schema.optional(Schema.NullOr(Schema.String)),
  command: Schema.optional(Schema.NullOr(Schema.String)),
  commandActions: Schema.optional(Schema.NullOr(Schema.mutable(Schema.Array(commandAction)))),
  availableDecisions: Schema.optional(Schema.NullOr(Schema.mutable(Schema.Array(Schema.Unknown)))),
});
export const fileChangeApproval = Schema.Struct({
  ...asked,
  reason: Schema.optional(Schema.NullOr(Schema.String)),
});
/** A file system entry's path, kept whole to grant back as it came. */
export const fileSystemEntry = Schema.Struct({
  path: Schema.Union([
    Schema.Struct({ type: Schema.Literal("path"), path: Schema.String }),
    Schema.Struct({ type: Schema.Literal("glob_pattern"), pattern: Schema.String }),
    Schema.Struct({
      type: Schema.Literal("special"),
      value: Schema.StructWithRest(Schema.Struct({ kind: Schema.String }), [
        Schema.Record(Schema.String, Schema.Unknown),
      ]),
    }),
  ]),
  access: Schema.Literals(["read", "write", "deny"]),
});
export const permissionsApproval = Schema.Struct({
  ...asked,
  reason: Schema.NullOr(Schema.String),
  permissions: Schema.Struct({
    network: Schema.NullOr(Schema.Struct({ enabled: Schema.NullOr(Schema.Boolean) })),
    fileSystem: Schema.NullOr(
      Schema.Struct({
        read: Schema.NullOr(Schema.mutable(Schema.Array(Schema.String))),
        write: Schema.NullOr(Schema.mutable(Schema.Array(Schema.String))),
        entries: Schema.optional(Schema.mutable(Schema.Array(Schema.Unknown))),
      }),
    ),
  }),
});
export const userInput = Schema.Struct({
  ...asked,
  isBlocking: Schema.Boolean,
  questions: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        id,
        header: Schema.String,
        question: Schema.String,
        isOther: Schema.Boolean,
        isSecret: Schema.Boolean,
        options: Schema.NullOr(
          Schema.mutable(
            Schema.Array(
              Schema.Struct({
                label: Schema.NonEmptyString,
                description: Schema.String,
              }),
            ),
          ),
        ),
      }),
    ),
  ).check(Schema.isMinLength(1)),
});
export const elicitation = Schema.Struct({
  threadId: id,
  turnId: Schema.NullOr(Schema.String),
  serverName: Schema.String,
  mode: Schema.String,
  message: Schema.optional(Schema.String),
  requestedSchema: Schema.optional(Schema.Unknown),
  _meta: Schema.optional(Schema.Unknown),
});
