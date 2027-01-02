import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type {
  CanUseTool,
  EffortLevel,
  ModelInfo,
  OnElicitation,
  OnUserDialog,
  Options,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { Done } from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { matterFailure } from "../../sdk/coded-error.ts";
import { failureAccount, problemOf } from "../../sdk/errors.ts";
import type { JsonValue } from "../../sdk/json.ts";
import { MATTER_SERVER } from "../../sdk/matter-names.ts";
import { TOOLS_FOLLOW_HEADER } from "../../sdk/tool-names.ts";
import { ENGINES } from "../engines.ts";
import type { UnderCall } from "../protocol.ts";
import type { SdkCallbacks, SdkDependencies, SdkStart } from "./claude-adapter.ts";
import { claudePending } from "./claude-pending.ts";
import {
  approvalOf,
  elicitationOf,
  elicitationResult,
  permissionOf,
  questionsOf,
  REFUSAL_DIALOG,
  refusalOf,
} from "./claude-requests.ts";
import { ClaudeStream, type Owner } from "./claude-stream.ts";
import { claudeServerIdentity, claudeToolName, mcpToolOf } from "./claude-tools.ts";
import { MATTER_TOOL_TIMEOUT_S } from "./codex-config.ts";
import type {
  ApprovalAnswer,
  Catalogue,
  EngineEvent,
  InputPart,
  MatterTools,
  QuestionReply,
  Speaker,
} from "./engine.ts";
import {
  AppUnavailable,
  CompactFailed,
  EngineBusy,
  EngineEnded,
  EngineFailure,
  EngineRefused,
  EngineSessionGone,
  EngineSignedOut,
  EngineTooOld,
  EngineUnreadable,
  ModeRefused,
  OptionRefused,
  RequestFailed,
  SubagentNotStoppable,
} from "./engine.ts";

class UnknownTool extends matterFailure<UnknownTool>()("UNKNOWN_TOOL", {
  fields: { tool: Schema.String },
  unsent: ["tool"],
  message: "That tool isn't available.",
  agentGuidance: ({ tool }) => `MCP error -32602: Tool ${tool} not found`,
}) {}

/** The SDK start's rejection, classified by the driver without losing its cause. */
class SdkStartFailed extends Data.TaggedError("SdkStartFailed")<{ readonly cause: unknown }> {}

type EngineProcess = ReturnType<SdkDependencies["spawn"]>;

import {
  catalogueOf,
  DEFAULT,
  EFFORT,
  type Engine,
  FAST,
  isMode,
  MODEL,
  type Mode,
  modelOf,
  OFF,
  ON,
  TOKEN_VARIABLE,
  userMessage,
  WITHDRAWN,
} from "./claude-sdk.ts";
import {
  appCatalogue,
  appDocument,
  appUnavailable,
  type ServerState,
  toolResult,
  unanswered,
  untilStarted,
} from "./mcp-apps.ts";

export const unreadable = (cause: unknown) =>
  new EngineUnreadable({
    message:
      cause instanceof RequestFailed && cause.request === "set_model"
        ? "Claude Code couldn't select this model"
        : "Claude Code didn't answer this request",
    cause,
  });
const approvedFailure = Schema.Union([EngineEnded, EngineRefused, EngineUnreadable]);

const ERROR_RESULT_PREFIX = /^Claude Code returned an error result:\s*/;
const TRY_OR_SIGN_IN = "Try again, or sign in to Claude.";
const DIDNT_START = "Claude didn't start";
/** Plan mode's workflow for a session that does its task (`SessionStart.strictReadOnly`). */
const DOES_TASK =
  "Your task wants its result, not a plan. Do it now with what only reads, running none of the folder's own code, and end your turn with the result itself as your reply. Write no plan file and don't call ExitPlanMode. What would change something you don't do: say so in your reply.";
/** In plan mode Claude Code's own classifier decides each command, without
 * asking Matter, and lets one that writes through (seen on 2.1.358). This is
 * its rule for a session that is `strictReadOnly`; every command goes to it,
 * those the person always allows too. */
const READ_ONLY_COMMANDS = {
  classifyAllShell: true,
  hard_deny: [
    "$defaults",
    "Changing something by a shell command, in this read-only session: creating, editing, moving or deleting a file, changing a repository, installing, sending data out, starting or stopping a service, or running a script, build or test of the folder's own, which may do any of it, whoever asked for it. A command that only reads or prints is fine, and this says nothing about tools other than the shell.",
  ],
};

function claudeWords(cause: unknown): string | undefined {
  if (!(cause instanceof Error)) return undefined;
  const text = cause.message.replace(ERROR_RESULT_PREFIX, "").trim();
  return text.length > 0 ? text : undefined;
}

/** Classifies a startup SDK error from structured SDK fields only
 * (`startupFailureReason`, `errorClass`). Only `gateway_signin_required` maps
 * to signed out; `cli_version_too_old` maps to `ENGINE_TOO_OLD` with update
 * advice and no sign-in action; `org_config_refused` keeps Claude's words.
 * Any other refusal says Matter's words and the actions it offers (try again
 * or sign in to Claude), Claude's own, which name commands of its terminal
 * ("Please run /login"), kept for the log (`report`). */
function startupFailure(
  cause: unknown,
): EngineSignedOut | EngineTooOld | EngineRefused | undefined {
  if (typeof cause !== "object" || cause === null) return undefined;
  const { startupFailureReason: reason, errorClass } = cause as {
    readonly startupFailureReason?: unknown;
    readonly errorClass?: unknown;
  };
  const words = claudeWords(cause);
  if (reason === "gateway_signin_required")
    return new EngineSignedOut({ message: "Nobody is signed in to Claude", cause });
  if (reason === "cli_version_too_old")
    return new EngineTooOld({
      message: words ?? "This Claude Code version is too old",
      guidance: "Update Claude Code in Settings → Providers, or the way you installed it.",
      cause,
    });
  if (reason === "org_config_refused")
    return new EngineRefused({
      message: words ?? "Claude refused access for this account",
      guidance: "Sign in again or ask your admin.",
      cause,
    });
  if (words && (typeof reason === "string" || errorClass === "error_result"))
    return new EngineRefused({
      message: DIDNT_START,
      guidance: TRY_OR_SIGN_IN,
      detail: { report: words },
      cause,
    });
  return undefined;
}

/** Matter's tools as Claude Code reports its server for them: its status
 * union is `connected | pending | failed | needs-auth | disabled`, and a
 * server it doesn't list reaches nothing. */
const matterToolsOf = (servers: readonly { name: string; status: string }[]): MatterTools => {
  const status = servers.find((server) => server.name === MATTER_SERVER)?.status;
  return status === "connected" ? "connected" : status === "pending" ? "connecting" : "lost";
};
/** One of Claude Code's requests, `request` its name for the log. */
const operation = <A, E extends EngineFailure>(
  request: string,
  schema: Schema.Schema<E>,
  body: () => Promise<A>,
) =>
  Effect.tryPromise({
    try: body,
    catch: (cause) =>
      Schema.is(schema)(cause) ? cause : unreadable(new RequestFailed({ request, cause })),
  });
const native = <A>(request: string, body: () => Promise<A>) =>
  operation(request, approvedFailure, body);

/** How often a script looks again, a second apart, for connectors still starting. */
const CONNECTOR_LOOKS = 15;
/** The same while it lists none: the account may have none. */
const NO_CONNECTOR_LOOKS = 5;
/** A connector of the person's Claude account, as Claude Code says it. */
export interface AccountConnector {
  readonly name: string;
  readonly state: string;
  /** Its server's address: only a key to its directory entry, never fetched
   * or sent to a page. */
  readonly address?: string | undefined;
}

/**
 * One Claude session through the Claude Agent SDK: a `query()` fed by a
 * streaming input, its messages read in order into `ClaudeStream`, and its
 * callbacks answered through the host. In plan mode the plan arrives as a
 * `proposal` and its request waits: `implement` naming that plan answers it,
 * and the turn goes on into the work; `steer` answers it with the person's
 * words, and Claude keeps planning; Stop withdraws it, and a newer plan
 * replaces it. A mode change alone never answers it. So Matter's rule is the
 * same for both engines: Implement is `implement` with the person's mode
 * before plan mode, then a prompt carrying the plan when it doesn't carry
 * on; a reply while the card is open is a steer when a turn runs, else a
 * prompt.
 */
export const openClaudeSession = Effect.fn("ClaudeSession.open")(function* (
  deps: SdkDependencies,
  start: SdkStart,
  host: SdkCallbacks,
) {
  const scope = yield* Effect.scope;
  // The parser is synchronous: callbacks start at once in the session's task
  // map, which outlives the event queue's shutdown, so a blocked flush can end.
  const startCallback = deps.startCallback;
  const log = (text: string) => startCallback(Effect.logWarning(text));
  const pending = yield* claudePending();
  const input = yield* Effect.acquireRelease(
    Queue.bounded<SDKUserMessage, Done>(64),
    Queue.shutdown,
  );
  const sdkInput = yield* Stream.toAsyncIterableEffect(Stream.fromQueue(input));
  let engine: Engine;
  let process: EngineProcess | undefined;
  let models: ModelInfo[] = [];
  let model = start.choices[MODEL] ?? DEFAULT;
  let effort = start.choices[EFFORT] ?? DEFAULT;
  const modelId = (value: string) =>
    value === DEFAULT
      ? undefined
      : (models.find((entry) => entry.value === value)?.resolvedModel ?? value);
  let usageAsked = 0;
  let usageShown = 0;
  const fork = "from" in start ? start : undefined;
  /** The session it takes up again. */
  const resume = "from" in start ? undefined : start.resume;
  const id = resume || randomUUID();
  const apps = appCatalogue(
    () =>
      Effect.tryPromise({
        try: () => engine.mcpServerStatus(),
        catch: (cause) =>
          new AppUnavailable({
            message: "The engine couldn't list its MCP servers.",
            cause,
            guidance: "Try again once the conversation's engine runs.",
          }),
      }).pipe(
        Effect.map((servers) => ({
          tools: servers.flatMap((server) =>
            (server.tools ?? []).map((tool) => ({
              key: claudeToolName(server.name, tool.name),
              server: server.name,
              name: tool.name,
              meta: tool._meta,
              readOnly: tool.annotations?.readOnly === true,
            })),
          ),
          servers: new Map(
            servers.map((server) => [server.name, claudeServerIdentity(server, start.folder)]),
          ),
        })),
      ),
    startCallback,
  );
  const stream = new ClaudeStream(
    {
      event: (event) => {
        emit(event);
        if (event.kind !== "turn-started") return;
        startCallback(host.flush.pipe(Effect.andThen(pending.started(event.turn))));
      },
      promptDropped: (turn, code, reason) => {
        startCallback(
          pending.dropped(
            turn,
            code === "ENGINE_REFUSED"
              ? new EngineRefused({ message: reason })
              : new EngineEnded({ message: reason }),
          ),
        );
      },
      modelOf: (id) => modelOf(models, id),
      steerSettled: (message, kind) => {
        startCallback(host.flush.pipe(Effect.andThen(pending.steered(message, { kind }))));
      },
      commandEnded: (uuid, end) => {
        startCallback(pending.commanded(uuid, end));
      },
      log,
      appOf: (tool, found) => apps.appOf(tool, found),
    },
    start.folder,
    start.mode,
  );
  // Its init names this session until Claude begins another of its own.
  stream.session = id;

  function options(mode: Mode): Options {
    const { folder, endpoint, choices, skills = [] } = start;
    const model = choices[MODEL];
    const effort = choices[EFFORT];
    return {
      cwd: folder,
      // The person's own plugins, hooks, skills and MCP servers, as in Claude
      // Code, and each quark's package as a plugin of its skills, which its
      // build named after it (`matter-<quark>`). A model list
      // loads the same settings, so its list is the conversation's, and writes
      // no session; it starts no MCP server, the person's or a plugin's, as it
      // passes none and only those passed start (`strictMcpConfig`), unless
      // an organisation's MCP policy names its own: Claude exits on the flag
      // then, and the policy's servers are its to start.
      // Checking claude.ai connectors needs user servers. Leave hooks off
      // and use the same project isolation as in an untrusted folder.
      // In a folder it may not trust, the person's own alone: `project` and
      // `local` are where the folder's hooks, `.mcp.json` servers, plugins,
      // skills, commands, agents and CLAUDE.md come from (the SDK's
      // `settingSources`, 0.3.319), so none of them loads.
      settingSources: start.untrustedFolder ? ["user"] : ["user", "project", "local"],
      ...(start.catalogue
        ? {
            persistSession: false,
            ...(start.catalogue === "connectors"
              ? { settings: { disableAllHooks: true } }
              : start.catalogue.managed
                ? {}
                : { strictMcpConfig: true }),
          }
        : {}),
      ...(skills.length
        ? { plugins: skills.map((folder) => ({ type: "local" as const, path: dirname(folder) })) }
        : {}),
      ...(endpoint
        ? {
            mcpServers: {
              [MATTER_SERVER]: {
                type: "http",
                url: endpoint.url,
                // Over HTTP, Claude Code ends a call after 60 s unless told otherwise.
                timeout: MATTER_TOOL_TIMEOUT_S * 1_000,
                // Claude Code lists Matter's tools again on MCP's notification.
                headers: {
                  Authorization: `Bearer \${${TOKEN_VARIABLE}}`,
                  [TOOLS_FOLLOW_HEADER.name]: TOOLS_FOLLOW_HEADER.value,
                },
              },
            },
            // On the command line, as every Claude Code reads them: the SDK's
            // default (0.3.336), stdin, fails at start on one older than
            // 2.1.326. The token stays a variable there (`TOKEN_VARIABLE`).
            mcpServersDelivery: "argv" as const,
          }
        : {}),
      // Without Matter's endpoint, a server of the person's under Matter's
      // name (one they added for agents outside Matter) is refused whatever
      // their allow rules say: a side question reaches no tools of Matter's.
      // With it, Matter's schedules are the ones the person sees and stops:
      // Claude Code's own timers end with its process, unseen, and spend a
      // turn on every look.
      disallowedTools: endpoint
        ? ["CronCreate", "CronDelete", "CronList", "ScheduleWakeup"]
        : [`mcp__${MATTER_SERVER}`],
      // A fork is a new session that starts from the other's, up to its
      // checkpoint; an ephemeral one writes nothing of itself to disk.
      ...(fork
        ? {
            resume: fork.from.session,
            forkSession: true,
            resumeSessionAt: fork.from.at,
            sessionId: id,
            ...(fork.ephemeral ? { persistSession: false } : {}),
          }
        : resume
          ? { resume }
          : { sessionId: id }),
      permissionMode: mode,
      ...(start.strictReadOnly && endpoint ? { planModeInstructions: DOES_TASK } : {}),
      allowDangerouslySkipPermissions: true,
      ...(model && model !== DEFAULT ? { model } : {}),
      ...(effort && effort !== DEFAULT ? { effort: effort as EffortLevel } : {}),
      ...(!start.catalogue && start.autoCompactTarget !== undefined
        ? { settings: { autoCompactWindow: start.autoCompactTarget } }
        : {}),
      // Without it, recent models stream thinking blocks with no text.
      thinking: { type: "adaptive", display: "summarized" },
      includePartialMessages: true,
      forwardSubagentText: true,
      agentProgressSummaries: true,
      canUseTool: canUseTool,
      onElicitation: onElicitation,
      onUserDialog: onUserDialog,
      supportedDialogKinds: [REFUSAL_DIALOG],
      pathToClaudeCodeExecutable: deps.executable,
      spawnClaudeCodeProcess: (options) => {
        process = deps.spawn(options);
        return process;
      },
      // The echo of each message Matter writes is how the stream knows the
      // engine took it in; `session_state_changed` says when nothing runs.
      extraArgs: { "replay-user-messages": null },
      // Matter shows MCP Apps and reads structured startup failure results.
      env: {
        ...deps.env,
        CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
        CLAUDE_CODE_MCP_APPS_HOST: "1",
        CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1",
        ...(endpoint ? { [TOKEN_VARIABLE]: endpoint.token } : {}),
      },
    };
  }
  function emit(event: EngineEvent) {
    if (!Ref.getUnsafe(pending.closed)) {
      if (event.kind === "turn-ended" && Ref.getUnsafe(pending.proposal)?.turn === event.turn)
        startCallback(pending.answerPlan(WITHDRAWN));
      host.emit(event);
      startCallback(host.flush);
      if (event.kind === "mode") startCallback(holdCommands(event.mode));
      if (event.kind === "tool" || event.kind === "turn-ended") void process?.look();
    }
  }

  /** Ends Claude Code and every process it started, once, whoever comes
   * first: a start that failed, the engine ending on its own, or `close`. */
  const close = Effect.fn("ClaudeSession.close")(function* (reason: string) {
    if (!(yield* pending.close(reason))) return yield* Deferred.await(pending.ended);
    yield* Effect.gen(function* () {
      yield* pending.answerPlan({ behavior: "deny", message: reason });
      yield* Queue.end(input);
      engine?.close();
      const running = process;
      if (running) yield* Effect.promise(() => running.end());
    }).pipe(Effect.ensuring(Deferred.succeed(pending.ended, undefined)));
  });
  const unexpected = Effect.fn("ClaudeSession.unexpected")(function* (reason: string) {
    if (yield* Ref.get(pending.closed)) return;
    stream.gone(reason);
    yield* close(reason);
    yield* host.streamEnded(reason);
  });
  const read = Effect.suspend(() => {
    let compacted = false;
    return Stream.fromAsyncIterable(engine, (error) => error).pipe(
      Stream.runForEach((message) =>
        Effect.gen(function* () {
          if (yield* Ref.get(pending.closed)) return;
          const refused = matterRefused(message);
          stream.read(message);
          // Claude Code names its servers' state as each turn starts, and a
          // failed call of Matter's is news of it too: the session reads it.
          if (
            refused ||
            (start.endpoint && message.type === "system" && message.subtype === "init")
          )
            emit({ kind: "matter-tools" });
          yield* host.flush;
          if (message.type === "system" && message.subtype === "compact_boundary") {
            compacted = true;
            yield* usage("full", (used) => stream.compactedTo(used));
          }
          if (message.type === "result") {
            yield* usage(compacted ? "full" : "summary");
            compacted = false;
          }
        }),
      ),
      Effect.matchEffect({
        onFailure: (error) => unexpected(problemOf(error).message),
        onSuccess: () => unexpected("Claude Code ended"),
      }),
    );
  });

  /** Whether `message` returns a failed call of Matter's server: read before
   * the stream takes the call's result, and with it the call. A call refused
   * because the endpoint couldn't be reached still leaves Claude Code saying
   * `connected` (Claude Code 2.1.319): its tools stay listed, and its next
   * call dials again. */
  function matterRefused(message: SDKMessage): boolean {
    if (!start.endpoint || message.type !== "user") return false;
    const content = message.message.content;
    return (
      typeof content !== "string" &&
      content.some(
        (block) =>
          block.type === "tool_result" &&
          block.is_error === true &&
          mcpToolOf(stream.calls.get(block.tool_use_id)?.name ?? "")?.server === MATTER_SERVER,
      )
    );
  }
  /** Matter's tools as Claude Code says now. */
  const servers = Effect.suspend(() => native("mcp_status", () => engine.mcpServerStatus()));
  const matterTools = servers.pipe(Effect.map(matterToolsOf));
  // A local server can call itself "claude.ai Gmail". Only the engine knows
  // which connectors actually came from the person's Claude account.
  const ofAccount = (reported: Effect.Success<typeof servers>) =>
    reported.filter((server) => (server.source ?? server.scope) === "claudeai");
  const accountServers = servers.pipe(Effect.map(ofAccount));
  const settledServers = Effect.gen(function* () {
    const rows = yield* accountServers;
    // The SDK answers initialize before claude.ai discovery. Give it one
    // settling read, even when the first reply contains local servers only.
    if (rows.length && !rows.some((server) => server.status === "pending")) return rows;
    yield* Effect.sleep("2500 millis");
    return yield* accountServers;
  });
  /** The account's connectors' read-only tools. Claude Code says no more of
   * a tool than its name and marks: its own agents know what each takes. */
  const connectorTools = Effect.gen(function* () {
    // A connector not listed yet, or still starting, has no tools, which reads as gone.
    yield* settledServers;
    let all = yield* servers;
    let rows = ofAccount(all);
    for (
      let looks = 0;
      rows.length
        ? looks < CONNECTOR_LOOKS && rows.some(({ status }) => status === "pending")
        : looks < NO_CONNECTOR_LOOKS;
      looks++
    ) {
      yield* Effect.sleep("1 second");
      all = yield* servers;
      rows = ofAccount(all);
    }
    // Claude Code calls a tool by its server's name with some characters
    // changed: one that another server's comes to as well could be that one.
    const alone = ({ name }: { name: string }) =>
      all.filter((each) => claudeToolName(each.name, "") === claudeToolName(name, "")).length === 1;
    return rows.filter(alone).flatMap(({ name, tools }) =>
      (tools ?? [])
        .filter(({ annotations }) => annotations?.readOnly === true)
        .map((tool) => ({
          connector: name.replace(/^claude\.ai /, ""),
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          key: claudeToolName(name, tool.name),
        })),
    );
  });
  const connectors = Effect.gen(function* () {
    const rows = yield* settledServers;
    return {
      email: accountEmail,
      connectors: rows.map(
        ({ name, status, config }): AccountConnector => ({
          name,
          state: status,
          address: config?.type === "claudeai-proxy" ? config.url : undefined,
        }),
      ),
    };
  });
  const reconnectMatter = Effect.suspend(() =>
    Effect.tryPromise({
      try: () => engine.reconnectMcpServer(MATTER_SERVER),
      catch: (cause) =>
        new EngineRefused({ message: "Claude Code couldn't connect to Matter again", cause }),
    }),
  );

  /** How full the context is now, as Claude Code counts it; `read` hears
   * the count, or nothing when it couldn't be read. */
  const usage = (detail: "summary" | "full", read?: (used: number | undefined) => void) =>
    Effect.gen(function* () {
      const asked = ++usageAsked;
      yield* Effect.tryPromise(() => engine.getContextUsage({ detail })).pipe(
        Effect.matchEffect({
          onSuccess: (usage) =>
            Effect.sync(() => {
              read?.(usage.totalTokens);
              // A full count takes longer than a summary asked after it.
              if (asked < usageShown) return;
              usageShown = asked;
              emit({
                kind: "usage",
                used: usage.totalTokens,
                size: usage.maxTokens,
                ...(usage.autoCompactThreshold !== undefined
                  ? { autoCompactThreshold: usage.autoCompactThreshold }
                  : {}),
                ...(stream.cacheExpiresAt !== undefined
                  ? { cacheExpiresAt: stream.cacheExpiresAt }
                  : {}),
              });
            }),
          onFailure: ({ cause }) =>
            Effect.sync(() => {
              read?.(undefined);
              if (!Ref.getUnsafe(pending.closed)) log(`context usage: ${failureAccount(cause)}`);
            }),
        }),
      );
    }).pipe(Effect.forkIn(scope, { startImmediately: true }), Effect.asVoid);
  /** The model the session runs, as the catalogue offers it. */
  function modelInfo(): ModelInfo | undefined {
    return models.find((entry) => entry.value === model);
  }
  function catalogue(): Catalogue {
    return catalogueOf(models, model, effort, stream);
  }
  const prompt = Effect.fn("ClaudeSession.prompt")(function* (
    parts: InputPart[],
    turn: string,
    speaker: Speaker,
  ) {
    if (yield* Ref.get(pending.closed))
      return yield* new EngineEnded({ message: "The session is closed" });
    const uuid = randomUUID();
    const started = yield* pending.prompt(turn);
    stream.prompted(uuid, turn);
    yield* Queue.offer(input, userMessage(uuid, parts, speaker));
    yield* Deferred.await(started);
  });
  const underCall = (shown: UnderCall) =>
    Effect.gen(function* () {
      if (!(yield* Ref.get(pending.closed))) stream.underCall(shown);
    });
  /** Not async: the outcome settles as the engine says. */
  const steer = Effect.fn("ClaudeSession.steer")(function* (
    parts: InputPart[],
    message: string,
    speaker: Speaker,
    held?: Effect.Effect<void>,
  ) {
    if (yield* Ref.get(pending.closed)) return { kind: "not-taken" } as const;
    // The person's reply refines the plan; other messages join its turn.
    if ((yield* Ref.get(pending.proposal)) && speaker === "person") {
      const words = parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n");
      yield* pending.answerPlan({ behavior: "deny", message: words });
      return { kind: "joined" } as const;
    }
    const uuid = randomUUID();
    if (!stream.steered(uuid, message)) return { kind: "not-taken" } as const;
    const outcome = yield* pending.steer(message);
    yield* Queue.offer(input, userMessage(uuid, parts, speaker, "next"));
    if (held) yield* held;
    return yield* Deferred.await(outcome);
  });
  const interrupt = Effect.fn("ClaudeSession.interrupt")(function* () {
    if ((yield* Ref.get(pending.closed)) || !stream.interrupting()) return;
    // What it takes back from the engine's queue never runs: the steers
    // among it wait in Matter again.
    let cancelled: string[] = [];
    yield* native("interrupt", () => engine.interrupt({ cancelQueued: true })).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          cancelled = result?.cancelled ?? [];
        }),
      ),
      // Read even when the interrupt failed: the turns that ended meanwhile wait for it.
      Effect.ensuring(Effect.sync(() => stream.interrupted(cancelled))),
    );
  });
  const stopSubagent = Effect.fn("ClaudeSession.stopSubagent")(function* (call: string) {
    const task = stream.taskOfCall(call);
    if (!task)
      return yield* new SubagentNotStoppable({
        message: "This subagent can't be stopped yet",
        guidance: "Try again in a moment.",
      });
    yield* operation("stop_task", Schema.Union([SubagentNotStoppable, approvedFailure]), () =>
      engine.stopTask(task),
    );
    // Its task's notification reaches Claude, which starts a turn for it.
    return { told: true };
  });
  const stopCommand = Effect.fn("ClaudeSession.stopCommand")(function* (call: string) {
    const task = stream.shellOfCall(call);
    if (task === undefined) return { stopped: false };
    yield* native("stop_task", () => engine.stopTask(task));
    return { stopped: true };
  });
  const ruling = yield* Semaphore.make(1);
  let ruled = false;
  /** The rule for a read-only session's commands, on in plan mode alone,
   * whoever changed the mode (`emit`). Never among the options it starts with:
   * those outlast a mode. A Claude Code that refuses it goes on without; one
   * that keeps it past plan mode is said to the person. */
  const holdCommands = (mode: string) =>
    Effect.gen(function* () {
      const rules = start.strictReadOnly === true && mode === ENGINES.claude.readOnlyMode;
      if (rules === ruled) return;
      yield* native("apply_flag_settings", () =>
        engine.applyFlagSettings({ autoMode: rules ? READ_ONLY_COMMANDS : null }),
      );
      ruled = rules;
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          log(`its rule for commands didn't change: ${failureAccount(error)}`);
          if (ruled)
            emit({
              kind: "notice",
              severity: "warning",
              text: "Claude may still refuse commands that change something, as in Plan. Press Restart, among the agent's controls.",
            });
        }),
      ),
      Semaphore.withPermits(ruling, 1),
    );
  const setMode = Effect.fn("ClaudeSession.setMode")(function* (mode: string) {
    if (!isMode(mode))
      return yield* new ModeRefused({ message: `Claude has no permission mode ${mode}` });
    yield* operation("set_permission_mode", Schema.Union([ModeRefused, approvedFailure]), () =>
      engine.setPermissionMode(mode),
    );
    // Plan routes the Haiku alias to Sonnet; the catalogue's resolved ID
    // keeps the model the person selected.
    if (model !== DEFAULT)
      yield* operation("set_model", Schema.Union([ModeRefused, approvedFailure]), () =>
        engine.setModel(modelId(model)),
      );
    stream.modeIs(mode);
    yield* holdCommands(mode);
  });
  const implement = Effect.fn("ClaudeSession.implement")(function* (
    proposalId: string,
    mode: string,
  ) {
    if (!isMode(mode) || mode === ENGINES.claude.readOnlyMode)
      return yield* new ModeRefused({ message: `Implement can't leave plan mode for ${mode}` });
    // Off before the plan goes on: its first command may come at once.
    if (Ref.getUnsafe(pending.proposal)?.id === proposalId) yield* holdCommands(mode);
    // Answer only the plan the person reviewed, carrying its original input.
    const carriesOn = yield* pending.answerPlan(
      {
        behavior: "allow",
        updatedInput: {},
        updatedPermissions: [{ type: "setMode", mode, destination: "session" }],
      },
      proposalId,
    );
    if (!carriesOn)
      yield* setMode(mode).pipe(
        Effect.mapError((cause) => (cause instanceof EngineUnreadable ? cause : unreadable(cause))),
      );
    return { carriesOn };
  });
  const setOption = Effect.fn("ClaudeSession.setOption")(function* (id: string, value: string) {
    if (id === MODEL) {
      if (!models.some((entry) => entry.value === value))
        return yield* new OptionRefused({ message: `Claude has no model ${value}` });
      yield* operation("set_model", Schema.Union([OptionRefused, approvedFailure]), () =>
        engine.setModel(modelId(value)),
      );
      model = value;
    } else if (id === EFFORT) {
      if (
        value !== DEFAULT &&
        !modelOf(models, modelInfo()?.resolvedModel ?? model)?.efforts.includes(value)
      )
        return yield* new OptionRefused({ message: `Claude has no effort ${value}` });
      yield* operation("apply_flag_settings", Schema.Union([OptionRefused, approvedFailure]), () =>
        engine.applyFlagSettings({
          effortLevel: value === DEFAULT ? null : (value as EffortLevel),
        }),
      );
      effort = value;
    } else if (id === FAST) {
      if (!modelInfo()?.supportsFastMode || (value !== ON && value !== OFF))
        return yield* new OptionRefused({
          message: `Claude has no Fast mode ${value} for this model`,
        });
      // Live on the running query; the engine's next report says whether it serves.
      yield* operation("apply_flag_settings", Schema.Union([OptionRefused, approvedFailure]), () =>
        engine.applyFlagSettings({ fastMode: value === ON }),
      );
      stream.fastSet(value === ON);
    } else return yield* new OptionRefused({ message: `Claude has no option ${id}` });
    emit({ kind: "catalogue" });
  });
  const compact = Effect.fn("ClaudeSession.compact")(function* () {
    if (yield* Ref.get(pending.closed))
      return yield* new EngineEnded({ message: "The session is closed" });
    if (stream.busy) return yield* new EngineBusy({ message: "Claude compacts between turns" });
    const uuid = randomUUID();
    const done = yield* pending.command(uuid);
    stream.commanded(uuid);
    yield* Queue.offer(input, userMessage(uuid, [{ kind: "text", text: "/compact" }], "person"));
    const end = yield* Deferred.await(done);
    if (end.outcome === "failed")
      return yield* new CompactFailed({
        message: "Claude didn't compact the conversation",
        ...(end.report ? { detail: { report: end.report } } : {}),
      });
  });
  const readResource = Effect.fn("ClaudeSession.readResource")(function* (
    server: string,
    uri: string,
  ) {
    yield* untilStarted(server, () => serverState(server)).pipe(Effect.mapError(appUnavailable));
    const resource = yield* Effect.tryPromise({
      try: () => engine.readMcpResource(server, uri),
      catch: appUnavailable,
    });
    return yield* Effect.try({ try: () => appDocument(resource, uri), catch: appUnavailable });
  });
  /** Whether the session's server runs, as Claude Code says now. */
  const serverState = Effect.fn("ClaudeSession.serverState")(function* (
    server: string,
  ): Effect.fn.Return<ServerState, EngineEnded | EngineRefused | EngineUnreadable> {
    // Claude Code says no more than each server's state when asked.
    const status = (yield* native("mcp_status", () => engine.mcpServerStatus())).find(
      (each) => each.name === server,
    );
    if (!status) return { stopped: "Claude Code doesn't list it" };
    if (status.status === "connected") return "started";
    return status.status === "pending" ? "starting" : { stopped: status.error ?? status.status };
  });
  const callTool = Effect.fn("ClaudeSession.callTool")(function* (
    tool: string,
    args: Record<string, unknown>,
  ) {
    const request = engine.request;
    if (!request)
      return yield* new AppUnavailable({
        message: "This Claude Code can't call a tool for an app.",
      });
    const { response } = yield* Effect.tryPromise({
      try: () =>
        request.call(engine, {
          subtype: "mcp_call",
          tool,
          arguments: args,
          result_not_for_model: true,
        }),
      catch: unanswered,
    });
    return yield* Schema.decodeUnknownEffect(toolResult)(response).pipe(
      Effect.map((result) => result as JsonValue),
      Effect.mapError(unanswered),
    );
  });

  /** A connector's tool called for a script, whose agent reads why it failed. */
  const callConnector = Effect.fn("ClaudeSession.callConnector")(function* (
    tool: string,
    args: Record<string, unknown>,
  ) {
    const { response } = yield* Effect.tryPromise({
      try: async () => {
        if (!engine.request) throw new Error("This Claude Code can't call a connector for Matter.");
        return await engine.request({
          subtype: "mcp_call",
          tool,
          arguments: args,
          result_not_for_model: true,
          soft_error_result: true,
        });
      },
      catch: (cause) =>
        new EngineRefused({ message: cause instanceof Error ? cause.message : String(cause) }),
    });
    return yield* Schema.decodeUnknownEffect(toolResult)(response).pipe(
      Effect.mapError((cause) => unreadable(cause)),
    );
  });

  /** The engine withdrew a request, or the session closed, while it waited:
   * no answer reaches the engine. */
  function withdrawn(signal: AbortSignal): boolean {
    return Ref.getUnsafe(pending.closed) || signal.aborted;
  }
  /** Permissions, the plan-mode exit and Claude's own questions. One
   * withdrawn before it shows is refused unseen, and one withdrawn while it
   * waits gets no answer but a denial. */
  const canUseTool: CanUseTool = (name, input, options) =>
    deps
      .run(
        Effect.gen(function* (): Effect.fn.Return<PermissionResult, EngineEnded> {
          const { signal } = options;
          if (withdrawn(signal)) return WITHDRAWN;
          const owner = stream.asks(options.toolUseID, name, input, options.agentID);
          if (!owner)
            return { behavior: "deny", message: `No running subagent asked for ${name}.` };
          if (name === "ExitPlanMode") return yield* plan(options.toolUseID, owner, input);
          if (name === "AskUserQuestion") {
            const questions = questionsOf(options.requestId, options.toolUseID, input);
            if (!questions) return { behavior: "deny", message: "These questions can't be shown." };
            const reply = yield* ask(questions.request);
            return withdrawn(signal) ? WITHDRAWN : questions.answer(reply);
          }
          const request = approvalOf(options, name, input, start.folder);
          const answer: ApprovalAnswer = yield* host
            .approve(request)
            .pipe(Effect.catchCause(() => Effect.succeed({ cancelled: true } as const)));
          if (withdrawn(signal)) return WITHDRAWN;
          const result = permissionOf(answer, name, input, options);
          // Declined is the person's no; Matter's, from the mode, isn't theirs.
          if (result.behavior === "deny" && !("cancelled" in answer) && !answer.unasked)
            stream.declined(options.toolUseID);
          return result;
        }),
        options.signal,
      )
      .catch(() => WITHDRAWN);
  /** The plan, waiting for the person until `implement` or `steer` answers
   * it, the engine withdraws it, or a newer plan replaces it. */
  const plan = Effect.fn("ClaudeSession.plan")(function* (
    call: string,
    owner: Owner,
    input: Record<string, unknown>,
  ) {
    const answer = yield* Deferred.make<PermissionResult>();
    yield* pending.answerPlan({
      behavior: "deny",
      message: "A newer plan replaced this one.",
    });
    yield* Ref.set(pending.proposal, { id: call, turn: owner.turn, input, answer });
    emit({
      kind: "proposal",
      ...owner,
      id: call,
      text: typeof input.plan === "string" ? input.plan : "",
    });
    // A side question or a helper shows the plan but never carries it out.
    if (start.declinePlans)
      yield* pending.answerPlan({ behavior: "deny", message: start.declinePlans }, call);
    return yield* Deferred.await(answer).pipe(Effect.ensuring(pending.answerPlan(WITHDRAWN, call)));
  });
  const ask = (request: Parameters<SdkCallbacks["ask"]>[0]) =>
    host
      .ask(request)
      .pipe(Effect.catchCause(() => Effect.succeed({ action: "cancel" } as QuestionReply)));
  const onElicitation: OnElicitation = (request, { signal, requestId }) =>
    deps
      .run(
        Effect.gen(function* () {
          if (withdrawn(signal)) return { action: "cancel" as const };
          const question = elicitationOf(requestId, request);
          if (!question) return { action: "decline" as const };
          const reply = yield* ask(question);
          return withdrawn(signal) ? { action: "cancel" as const } : elicitationResult(reply);
        }),
        signal,
      )
      .catch(() => ({ action: "cancel" as const }));
  /** Only the kind Matter declared reaches here; any other is cancelled, as
   * the protocol asks, which applies the dialog's default. */
  const onUserDialog: OnUserDialog = (request, { signal, requestId }) =>
    deps
      .run(
        Effect.gen(function* () {
          const refusal =
            request.dialogKind === REFUSAL_DIALOG && !withdrawn(signal)
              ? refusalOf(requestId, request.payload)
              : undefined;
          if (!refusal) return { behavior: "cancelled" as const };
          const reply = yield* ask(refusal.request);
          if (reply.action === "cancel" || withdrawn(signal))
            return { behavior: "cancelled" as const };
          return { behavior: "completed" as const, result: refusal.answer(reply) };
        }),
        signal,
      )
      .catch(() => ({ behavior: "cancelled" as const }));
  yield* Effect.addFinalizer(() => close("The session ended"));
  /** As `operation`, for the session's start: what an engine failure is stays
   * it, and a refused sign-in becomes `EngineSignedOut` so the person sees the
   * sign-in step before sending a turn. */
  const startNative = <A>(request: string, step: () => Promise<A>) =>
    Effect.tryPromise({
      try: step,
      catch: (cause) =>
        new SdkStartFailed({
          cause: Schema.is(EngineFailure)(cause)
            ? cause
            : (startupFailure(cause) ?? new RequestFailed({ request, cause })),
        }),
    });
  const accountEmail = yield* Effect.gen(function* () {
    if (!isMode(start.mode))
      return yield* new ModeRefused({ message: `Claude has no permission mode ${start.mode}` });
    const prior = fork?.from.session ?? resume;
    const { sdk } = deps;
    const who = yield* deps.identity.pipe(
      // Not knowing who runs isn't a reason not to start.
      Effect.catch((error) =>
        Effect.logWarning(`sign-in status: ${failureAccount(error)}`).pipe(Effect.as(undefined)),
      ),
    );
    if (who) host.emit({ kind: "identity", ...who });
    if (who?.signedIn === false)
      return yield* new EngineSignedOut({ message: "Nobody is signed in to Claude" });
    // Claude Code keeps its sessions by folder: one it doesn't have is gone.
    // A resume that fails for any other reason is a failure, and the saved
    // session stays for the next start.
    if (
      prior &&
      !(yield* startNative("session_info", () => sdk.getSessionInfo(prior, { dir: start.folder })))
    )
      return yield* new EngineSessionGone({ message: "Claude no longer has this conversation" });
    yield* deps.linkSkills;
    engine = yield* Effect.try({
      try: () => sdk.query({ prompt: sdkInput, options: options(start.mode as Mode) }),
      catch: (cause) => new SdkStartFailed({ cause }),
    });
    const init = yield* startNative("initialize", () => engine.initializationResult());
    models = init.models;
    yield* holdCommands(start.mode);
    if (model !== DEFAULT && models.some((entry) => entry.value === model))
      yield* startNative("set_model", () => engine.setModel(modelId(model)));
    stream.allCommands = init.commands;
    stream.fastReported(init.fast_mode_state, init.fast_mode_disabled_reason);
    if (start.catalogue !== "connectors") {
      yield* usage("summary");
      yield* apps.read().pipe(Effect.forkIn(scope, { startImmediately: true }));
    }
    if (start.endpoint) emit({ kind: "matter-tools" });
    return init.account?.email;
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof SdkStartFailed ? cause : new SdkStartFailed({ cause }),
    ),
  );
  yield* read.pipe(Effect.forkScoped);
  return {
    id,
    fresh: !fork && !resume,
    catalogue,
    connectors,
    connectorTools,
    callConnector,
    prompt,
    underCall,
    steer,
    interrupt,
    stopSubagent,
    stopCommand,
    setMode,
    implement,
    setOption,
    compact,
    setAutoCompactTarget: Effect.fn("ClaudeSession.setAutoCompactTarget")(function* (
      tokens: number | undefined,
    ) {
      if (yield* Ref.get(pending.closed)) return;
      yield* Effect.tryPromise(() =>
        engine.applyFlagSettings({ autoCompactWindow: tokens ?? null }),
      ).pipe(
        Effect.andThen(() => usage("summary")),
        Effect.catch((error) =>
          Effect.sync(() => {
            if (!Ref.getUnsafe(pending.closed))
              log(`auto-compact target: ${failureAccount(error)}`);
          }),
        ),
      );
    }),
    readResource,
    serverIdentity: apps.identity,
    authorize: apps.authorize,
    callTool,
    ...(start.endpoint ? { matterTools: { read: matterTools, reconnect: reconnectMatter } } : {}),
    unexpected,
  };
});
