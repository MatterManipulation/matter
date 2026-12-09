import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { MATTER_SERVER } from "../../sdk/matter-names.ts";
import { OWN_TOOLS_HEADER } from "../../sdk/tool-names.ts";
import {
  type ConfigOption,
  configured,
  done,
  elicitation,
  notification,
  type PermissionRequest,
  type PromptEnded,
  permissionRequest,
  promptEnded,
  READ_UPDATES,
  sessionOpened,
  sessionUpdate,
} from "./acp-schemas.ts";
import {
  AGY_MODES,
  type AgyMode,
  type AgyOffer,
  catalogueOf,
  currentChoices,
  isAgyMode,
  NATIVE_MODE,
} from "./antigravity-catalogue.ts";
import { agyGenerate } from "./antigravity-generate.ts";
import {
  type AgyDriverDeps,
  type AgyRuntime,
  launchAgy,
  madeFolders,
  signedOut,
} from "./antigravity-launch.ts";
import type { LimitsWhen } from "./antigravity-limits.ts";
import { classifyErrorText, type OutcomeCheck, watchPromptOutcome } from "./antigravity-outcome.ts";
import { approvalOptions, formOf, thinkingOption } from "./antigravity-protocol.ts";
import { copySkills } from "./antigravity-skills.ts";
import { endsOf, launchOf } from "./antigravity-subagents.ts";
import {
  type AgyTurns,
  asked,
  begin,
  childOf,
  childrenEnded,
  clearOutliving,
  ended,
  NO_TURN,
  presented,
  step,
  turnEnd,
} from "./antigravity-turns.ts";
import { parse } from "./codex-decode.ts";
import {
  CompactFailed,
  DEFAULT_CHOICE,
  type DriverHost,
  type DriverSession,
  EngineBusy,
  type EngineDriver,
  EngineEnded,
  type EngineEvent,
  EngineLauncher,
  EngineRefused,
  EngineSessionGone,
  EngineStartFailed,
  type InputPart,
  MODEL_OPTION,
  ModeRefused,
  OptionRefused,
  type SessionStart,
  type SteerOutcome,
  type TurnEnd,
} from "./engine.ts";
import type { PeerHandlers } from "./json-rpc.ts";

/**
 * Antigravity (`agy acp`, the Agent Client Protocol) as an engine, signed in
 * as the person's own `agy` is. Its limits:
 * - No fork, and so no side question: `agy` can't cut a conversation, and
 *   Matter never makes one by replaying its words.
 * - A form an MCP server asks it for, it cancels itself: only its own
 *   questions are cards.
 * - What its own permission settings let run unasked runs unasked, in
 *   "Read only" too, which declines only what `agy` asks about: its
 *   reads in the folder run, and its commands, which list and search folders, don't.
 * - Whose MCP tool a call is reads from its name (`mcp_<server>_<tool>`):
 *   only Matter's own server is told apart.
 * - Stop ends the commands its turn runs; a message sent meanwhile doesn't.
 * - A quark's card is a row of its own, under no call: `agy` gives Matter's
 *   endpoint no call identity.
 * - Quarks' skills are those its session started with: copies, in a folder of
 *   the session's own (`copySkills`).
 * - Reading what it offers, without a conversation, starts a conversation in
 *   its history that nothing is said in.
 * - Non-quota errors from Google's service arrive as `agy`'s own words in a
 *   reply that completes; quota / 429 / `RESOURCE_EXHAUSTED` errors and
 *   `stopReason: "refusal"` fail the turn as a usage limit.
 */
export type { AgyDriverDeps };

/** How long `agy` may take to start and open its session. */
const START_LIMIT = Duration.seconds(30);
/** Safety hold for non-daemon background commands that outlive `session/prompt`,
 * in case `agy` drops their terminal update or wake. */
const POST_SETTLE_COMMAND_HOLD = Duration.minutes(30);
/** The most events waiting for the session's reader: past them `agy`'s updates wait. */
const EVENTS_WAITING = 256;
/** What `agy` answers a session it doesn't have, to `session/resume`. */
const NO_SESSION = "Failed to read session";
const CANCELLED = { outcome: { outcome: "cancelled" } };
const FORM_CANCELLED = { action: "cancel" };
/** What `agy` hears of a form Matter doesn't show. */
const FORM_DECLINED = { action: "decline" };
const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });

const modeRefused = (mode: string) =>
  new ModeRefused({ message: `Antigravity has no mode ${mode}` });

/** Matter's endpoint, as `agy` connects to an MCP server over HTTP. `agy`
 * keeps a server's tools smallest first up to a budget and drops the rest
 * unsaid, so it lists Matter's own alone (`OWN_TOOLS_HEADER`). */
const serversOf = (endpoint: SessionStart["endpoint"]) =>
  endpoint
    ? [
        {
          type: "http",
          name: MATTER_SERVER,
          url: endpoint.url,
          headers: [
            { name: "Authorization", value: `Bearer ${endpoint.token}` },
            { name: OWN_TOOLS_HEADER.name, value: OWN_TOOLS_HEADER.value },
          ],
        },
      ]
    : [];

const blocksOf = (input: readonly InputPart[]) =>
  input.flatMap((part): unknown[] =>
    part.kind === "text"
      ? [
          ...(part.holds
            ? [
                {
                  type: "resource",
                  resource: {
                    uri: pathToFileURL(part.holds.path).href,
                    mimeType: "text/plain",
                    text: part.holds.text,
                  },
                },
              ]
            : []),
          { type: "text", text: part.text },
        ]
      : [{ type: "image", data: part.data, mimeType: part.mimeType }],
  );

/** Handlers for an `agy` that runs no turn: it hears nothing and is granted nothing. */
const IGNORING: PeerHandlers = {
  notification: () => Effect.void,
  request: (method) => Effect.fail(new EngineRefused({ message: `Matter doesn't take ${method}` })),
};

/** An `agy` that answers what `use` asks and ends with it, in `folder`. */
const brief = <A, E>(
  deps: AgyRuntime,
  folder: string,
  use: (connection: Effect.Success<ReturnType<typeof launchAgy>>) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handlers = yield* Ref.make(IGNORING);
      return yield* use(yield* launchAgy(deps, { folder, quiet: true }, handlers));
    }).pipe(
      Effect.timeoutOrElse({
        duration: START_LIMIT,
        orElse: () =>
          Effect.fail(new EngineStartFailed({ message: "Antigravity didn't answer in time" })),
      }),
    ),
  );

export const antigravityDriver = Effect.fn("Antigravity.make")(function* (config: AgyDriverDeps) {
  const launcher = yield* EngineLauncher;
  const deps: AgyRuntime = { ...config, launcher };
  const driver: EngineDriver = {
    engine: "antigravity",
    modes: AGY_MODES.map((mode) => mode.id),
    declineNotes: false,
    questionNotes: false,
    // `agy acp` loads a folder's `.agents/` MCP servers, hooks and plugins
    // with nothing to turn them off: its ACP session checks no folder trust
    // and takes no trust setting (`agy acp --help` and its build, 1.5.17).
    untrustedFolders: false,
    generate: agyGenerate(deps),
    identity: brief(deps, tmpdir(), () => Effect.succeed({ signedIn: true })).pipe(
      Effect.catchTag("ENGINE_SIGNED_OUT", () => Effect.succeed({ signedIn: false })),
    ),
    catalogue: ({ folder, mode }) =>
      isAgyMode(mode)
        ? // Its session may make skills folders in the person's folder, as a conversation's does.
          Effect.scoped(
            Effect.andThen(
              madeFolders(folder),
              brief(deps, folder, ({ peer, images, files }) =>
                peer.request("session/new", { cwd: folder, mcpServers: [] }, sessionOpened).pipe(
                  Effect.map((opened) => {
                    const options = opened.configOptions ?? [];
                    const choices = { [MODEL_OPTION]: DEFAULT_CHOICE };
                    return catalogueOf(
                      { options, commands: [], images, files },
                      mode,
                      choices,
                      currentChoices(options),
                    );
                  }),
                ),
              ),
            ),
          )
        : Effect.fail(modeRefused(mode)),
    open: (start, host) =>
      Effect.gen(function* () {
        const scope = yield* Scope.fork(yield* Effect.scope);
        return yield* session(deps, start, host).pipe(
          Scope.provide(scope),
          Effect.onExit((exit) =>
            exit._tag === "Failure" ? Scope.close(scope, exit) : Effect.void,
          ),
        );
      }),
    fork: () =>
      Effect.fail(
        new EngineRefused({ message: "Antigravity can't start a chat from an earlier point" }),
      ),
  };
  return driver;
});

/** A prompt `agy` is answering: Matter's own, or a steer sent into its turn. */
interface Asked {
  readonly id: number;
  readonly steer?: Deferred.Deferred<SteerOutcome>;
}

/** One session, live for the scope it opens in. */
const session = Effect.fn("Antigravity.session")(function* (
  deps: AgyRuntime,
  start: SessionStart,
  host: DriverHost,
) {
  if (!isAgyMode(start.mode)) return yield* modeRefused(start.mode);
  yield* madeFolders(start.folder);
  const handlers = yield* Ref.make(IGNORING);
  const mcpServers = serversOf(start.endpoint);
  const { peer, images, files, opened, sessionId, launched, carriedInstructions } =
    yield* Effect.gen(function* () {
      const connection = yield* launchAgy(deps, { folder: start.folder, quiet: false }, handlers);
      const skills =
        connection.folders && start.skills?.length
          ? [yield* copySkills(connection.temp, start.skills)]
          : [];
      const carriedInstructions =
        connection.systemPromptAppend && start.instructions ? start.instructions : undefined;
      const params = {
        cwd: start.folder,
        mcpServers,
        ...(skills.length ? { additionalDirectories: skills } : {}),
        ...(carriedInstructions
          ? { _meta: { antigravity: { systemPrompt: { append: carriedInstructions } } } }
          : {}),
      };
      const opened = start.resume
        ? yield* connection.peer
            .request("session/resume", { sessionId: start.resume, ...params }, sessionOpened)
            .pipe(
              Effect.catchTag("ENGINE_REFUSED", (refused) =>
                Effect.fail(
                  refused.message.includes(NO_SESSION)
                    ? new EngineSessionGone({
                        message: "Antigravity no longer has this conversation",
                      })
                    : refused,
                ),
              ),
            )
        : yield* connection.peer.request("session/new", params, sessionOpened);
      const sessionId = start.resume ?? opened.sessionId;
      if (!sessionId)
        return yield* new EngineStartFailed({
          message: "Antigravity didn't name its conversation",
        });
      return { ...connection, opened, sessionId, carriedInstructions };
    }).pipe(
      Effect.timeoutOrElse({
        duration: START_LIMIT,
        orElse: () =>
          Effect.fail(new EngineStartFailed({ message: "Antigravity didn't answer in time" })),
      }),
    );
  const scope = yield* Effect.scope;
  const offer = yield* Ref.make<AgyOffer>({
    options: opened.configOptions ?? [],
    commands: [],
    images,
    files,
  });
  /** What `agy` ran before the person's choices: its own default model and level. */
  const baseline = currentChoices(opened.configOptions ?? []);
  const choices = yield* Ref.make<Record<string, string>>({});
  const mode = yield* Ref.make<AgyMode>(start.mode);
  const native = yield* Ref.make(opened.modes?.currentModeId);
  const catalogue = Effect.gen(function* () {
    return catalogueOf(
      yield* Ref.get(offer),
      yield* Ref.get(mode),
      yield* Ref.get(choices),
      baseline,
    );
  });

  const setOptions = (options: readonly ConfigOption[]) =>
    Ref.update(offer, (now) => ({ ...now, options }));
  const choose = Effect.fn("Antigravity.choose")(function* (id: string, value: string) {
    const refused = (report?: string) =>
      new OptionRefused({
        message: `Antigravity can't use ${value}`,
        ...(report ? { detail: { report } } : {}),
      });
    const { options } = yield* Ref.get(offer);
    const known = id === MODEL_OPTION || id === thinkingOption(options)?.id;
    const target = value === DEFAULT_CHOICE ? baseline[id] : value;
    if (!known || target === undefined) return yield* refused();
    const answer = yield* peer
      .request("session/set_config_option", { sessionId, configId: id, value: target }, configured)
      .pipe(Effect.catchTag("ENGINE_REFUSED", (failure) => Effect.fail(refused(failure.message))));
    yield* setOptions(answer.configOptions);
    yield* Ref.update(choices, (all) => ({ ...all, [id]: value }));
  });
  const availableModes = new Set(opened.modes?.availableModes?.map((entry) => entry.id) ?? []);
  const setNative = Effect.fn("Antigravity.setNative")(function* (next: AgyMode) {
    const wanted = NATIVE_MODE[next];
    // On Windows builds without sandbox support or enterprise accounts, `agy`
    // omits `auto` from `availableModes`; fall back safely to `default`
    // (asks before edits and commands) rather than failing to open.
    const modeId =
      wanted !== "default" && availableModes.size > 0 && !availableModes.has(wanted)
        ? "default"
        : wanted;
    if ((yield* Ref.get(native)) === modeId) return;
    yield* peer
      .request("session/set_mode", { sessionId, modeId }, done)
      .pipe(
        Effect.catchTag("ENGINE_REFUSED", (failure) =>
          Effect.fail(new ModeRefused({ message: failure.message })),
        ),
      );
    yield* Ref.set(native, modeId);
  });

  yield* setNative(start.mode);
  // A cold resume runs `agy`'s default model: the person's saved choices
  // apply again, the model first, as its thinking levels follow it. One
  // `agy` no longer has keeps the session from opening, never swapped.
  const saved = Object.entries(start.choices).sort(([one]) => (one === MODEL_OPTION ? -1 : 1));
  for (const [id, value] of saved)
    if (value !== DEFAULT_CHOICE)
      yield* choose(id, value).pipe(
        Effect.catchTag("OPTION_REFUSED", (failure) =>
          Effect.fail(
            new EngineRefused({
              message: failure.message,
              ...(failure.detail ? { detail: failure.detail } : {}),
            }),
          ),
        ),
      );

  // Everything below runs once the session is open.
  const events = yield* Effect.acquireRelease(
    Queue.bounded<EngineEvent, EngineEnded>(EVENTS_WAITING),
    Queue.shutdown,
  );
  const emit = (each: readonly EngineEvent[]) => Queue.offerAll(events, each);
  /** Usage's limits read behind the session, as it opens and as a turn
   * ends: what was read, if anything, arrives as a quota event. */
  const readLimits = (when: LimitsWhen) =>
    deps.limits(when).pipe(
      Effect.flatMap((reading) => (reading ? emit([{ kind: "quota", reading }]) : Effect.void)),
      Effect.forkIn(scope),
    );
  const turns = yield* Ref.make<AgyTurns>(NO_TURN);
  /** The prompts `agy` is answering in the running turn, in the order sent. */
  const prompts = yield* Ref.make<readonly Asked[]>([]);
  /** Where `agy` keeps its native session databases, beside `brain`. */
  const conversations = join(dirname(deps.brain), "conversations");
  /** Baseline snapshot of this session's native database for the running turn. */
  const outcome = yield* Ref.make<OutcomeCheck | null>(null);
  let promptsSent = 0;
  /** Done while no turn runs and no compaction: a prompt waits for it. */
  const idle = yield* Ref.make(yield* Deferred.make<void>());
  yield* Deferred.succeed(yield* Ref.get(idle), undefined);
  /** The prompt waiting for `agy`'s own turn to end before it goes: Stop takes it back. */
  const unsent = yield* Ref.make<Deferred.Deferred<void> | null>(null);
  /** Done to withdraw every request waiting now: Stop, or its turn's end. */
  const withdraw = yield* Ref.make(yield* Deferred.make<void>());
  const compacting = yield* Ref.make(false);
  /** Safety timer clearing held background commands if `agy` drops their end. */
  const commandHold = yield* Ref.make<Fiber.Fiber<void> | null>(null);
  const cancelHold = Effect.gen(function* () {
    const fiber = yield* Ref.getAndSet(commandHold, null);
    if (fiber) yield* Fiber.interrupt(fiber);
  });
  const syncHold = Effect.gen(function* () {
    yield* cancelHold;
    const now = yield* Ref.get(turns);
    if (now.turn || ![...now.outliving.values()].some((entry) => entry.kind === "command")) return;
    const fiber = yield* Effect.sleep(POST_SETTLE_COMMAND_HOLD).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          yield* Ref.set(commandHold, null);
          const latest = yield* Ref.get(turns);
          if (latest.turn) return;
          yield* settle(clearOutliving(latest, "commands"));
        }),
      ),
      Effect.forkIn(scope),
    );
    yield* Ref.set(commandHold, fiber);
  });

  const withdrawAll = Effect.gen(function* () {
    yield* Deferred.succeed(
      yield* Ref.getAndSet(withdraw, yield* Deferred.make<void>()),
      undefined,
    );
  });
  const settle = (step: { turns: AgyTurns; events: readonly EngineEvent[] }) =>
    Effect.andThen(Ref.set(turns, step.turns), emit(step.events));
  const busy = Effect.gen(function* () {
    yield* Ref.set(idle, yield* Deferred.make<void>());
  });
  /** Where a child's launching call wasn't found in this turn: each call and
   * the turn's end look at most once. */
  const missed = yield* Ref.make<ReadonlySet<string>>(new Set());
  const rest = Effect.gen(function* () {
    yield* withdrawAll;
    yield* Ref.set(missed, new Set());
    yield* Deferred.succeed(yield* Ref.get(idle), undefined);
  });
  /** Told once: what `agy`'s records don't say of its subagents isn't shown. */
  const unrecorded = yield* Ref.make(false);
  const noRecord = Effect.gen(function* () {
    if (yield* Ref.getAndSet(unrecorded, true)) return;
    yield* Effect.logInfo(
      "Antigravity's records don't say of a subagent what Matter reads there: its row ends with its turn, and its steps may show outside it",
    );
  });
  /** A subagent's launching call, found before its call or end is told. */
  const known = Effect.fn("Antigravity.known")(function* (child: string | undefined, at: string) {
    if (child === undefined || (yield* Ref.get(turns)).children.has(child)) return;
    if ((yield* Ref.get(missed)).has(at)) return;
    const launch = yield* launchOf(deps.brain, sessionId, child);
    if (launch === undefined) {
      yield* Ref.update(missed, (all) => new Set(all).add(at));
      return yield* noRecord;
    }
    yield* Ref.update(turns, (all) => ({
      ...all,
      children: new Map(all.children).set(child, launch),
    }));
  });
  /** Reports the subagents that ended, where any still reads as working. */
  const readEnds = Effect.gen(function* () {
    if (![...(yield* Ref.get(turns)).launched.values()].some((each) => each.running)) return;
    const ends = yield* endsOf(deps.brain, sessionId);
    for (const { child } of ends) yield* known(child, `end:${child}`);
    yield* settle(childrenEnded(yield* Ref.get(turns), ends));
  });
  const endTurn = Effect.fn("Antigravity.endTurn")(function* (end: TurnEnd) {
    // What the turn's tools started is recorded before its end is told.
    yield* launched.track;
    yield* readEnds;
    if (
      end.outcome === "completed" &&
      [...(yield* Ref.get(turns)).launched.values()].some((each) => each.running)
    )
      yield* noRecord;
    yield* settle(ended(yield* Ref.get(turns), end));
    yield* Ref.set(prompts, []);
    yield* Ref.set(outcome, null);
    yield* rest;
    yield* syncHold;
    yield* readLimits("turn");
  });

  /** A request, answered `agy`'s way, or `cancelled` once withdrawn. */
  const answering = <A>(
    ask: Effect.Effect<A>,
    answer: (reply: A) => unknown,
    cancelled: unknown = CANCELLED,
  ) =>
    Effect.gen(function* () {
      const gone = yield* Ref.get(withdraw);
      return yield* Effect.raceFirst(
        Effect.map(ask, answer),
        Effect.as(Deferred.await(gone), cancelled),
      );
    });
  /** Its questions, as a card: a form of a call that isn't its question
   * tool's, or that Matter can't draw, is declined whole. */
  const form = Effect.fn("Antigravity.form")(function* (id: string | number, params: unknown) {
    const read = parse(elicitation, params);
    const now = yield* Ref.get(turns);
    const call = read.success ? now.calls.get(read.data.toolCallId) : undefined;
    const asks =
      read.success && call !== undefined && now.questions.has(read.data.toolCallId)
        ? formOf(String(id), call, read.data)
        : undefined;
    if (!asks) {
      yield* Effect.logInfo("Antigravity asked with a form Matter doesn't show, declined");
      return FORM_DECLINED;
    }
    return yield* answering(host.ask(asks.request), asks.answer, FORM_CANCELLED);
  });
  const permission = Effect.fn("Antigravity.permission")(function* (
    id: string | number,
    request: PermissionRequest,
  ) {
    const reported = asked(yield* Ref.get(turns), request.toolCall, start.folder);
    yield* settle(reported);
    const report = presented(request.toolCall, start.folder);
    const mcp = report.mcp;
    const title = report.title ?? request.toolCall.name ?? "Antigravity asks";
    return yield* answering(
      host
        .approve({
          id: String(id),
          ...(reported.call ? { call: reported.call } : {}),
          title,
          ...(mcp ? { server: mcp.server, mcp } : {}),
          ...(report.toolKind ? { toolKind: report.toolKind } : {}),
          ...(report.input ? { input: report.input } : {}),
          ...(report.diffs ? { diffs: report.diffs } : {}),
          options: approvalOptions(request),
        })
        .pipe(
          // Matter declines unasked only in Read only, which `agy` can't be
          // told of: the turn's end names the step.
          Effect.tap((answer) =>
            "option" in answer &&
            answer.unasked &&
            request.options.some(
              (each) => each.optionId === answer.option && each.kind === "reject_once",
            )
              ? Ref.update(turns, (all) => ({ ...all, declined: title }))
              : Effect.void,
          ),
        ),
      (answer) => ("option" in answer ? selected(answer.option) : CANCELLED),
    );
  });

  const update = Effect.fn("Antigravity.update")(function* (params: unknown) {
    const note = parse(notification, params);
    if (!note.success || note.data.sessionId !== sessionId) return;
    if (!READ_UPDATES.has(note.data.update.sessionUpdate)) return;
    const read = parse(sessionUpdate, (params as { update: unknown }).update);
    if (!read.success)
      return yield* Effect.logInfo(
        `Antigravity sent a ${note.data.update.sessionUpdate} Matter can't read, dropped`,
      );
    const change = read.data;
    if (change.sessionUpdate === "available_commands_update") {
      const commands = change.availableCommands.map((command) => ({
        name: command.name,
        ...(command.description ? { description: command.description } : {}),
      }));
      yield* Ref.update(offer, (now) => ({ ...now, commands }));
      return yield* emit([{ kind: "catalogue" }]);
    }
    if (change.sessionUpdate === "config_option_update") {
      yield* setOptions(change.configOptions);
      return yield* emit([{ kind: "catalogue" }]);
    }
    if (change.sessionUpdate === "tool_call" || change.sessionUpdate === "tool_call_update")
      yield* known(childOf(change.toolCallId), `call:${change.toolCallId}`);
    if (change.sessionUpdate === "usage_update") yield* readEnds;
    const now = yield* Ref.get(turns);
    const outlivingUpdate =
      change.sessionUpdate === "tool_call_update" && now.outliving.has(change.toolCallId);
    // What a compaction says is not a turn of `agy`'s own, but late updates
    // for already-outliving background commands/schedules still land.
    if (
      !now.turn &&
      change.sessionUpdate !== "usage_update" &&
      !outlivingUpdate &&
      (yield* Ref.get(compacting))
    )
      return;
    // A thought frame with no turn open never starts a synthetic turn.
    if (
      !now.turn &&
      change.sessionUpdate === "agent_thought_chunk" &&
      change.content.type === "text" &&
      change.content.text
    )
      return yield* Effect.logDebug(
        "Antigravity sent an agent_thought_chunk with no turn open, dropped",
      );
    const next = step(now, change, start.folder);
    if (!now.turn && next.turns.turn) {
      yield* cancelHold;
      yield* busy;
    }
    // Held at once, before anything waits, so a prompt finds the turn begun.
    yield* Ref.set(turns, next.turns);
    // A call running now may have started a process, as a turn of `agy`'s own
    // ending may have left one: the launcher looks for them before it is told.
    const running =
      (change.sessionUpdate === "tool_call" || change.sessionUpdate === "tool_call_update") &&
      change.status === "in_progress";
    if (running || (now.turn && !next.turns.turn)) yield* launched.track;
    yield* emit(next.events);
    if (now.turn && !next.turns.turn) {
      yield* rest;
      yield* syncHold;
      yield* readLimits("turn");
    } else if (!now.turn && !next.turns.turn && outlivingUpdate) {
      yield* syncHold;
    }
  });

  yield* Ref.set(handlers, {
    notification: (method, params) => (method === "session/update" ? update(params) : Effect.void),
    request: (method, params, id) => {
      if (method === "elicitation/create") return form(id, params);
      const read = parse(permissionRequest, params);
      if (method !== "session/request_permission")
        return Effect.fail(new EngineRefused({ message: `Matter doesn't take ${method}` }));
      if (!read.success)
        return Effect.fail(new EngineRefused({ message: "Matter can't read this request" }));
      return permission(id, read.data);
    },
  });

  /** `agy`'s answer to one prompt of the running turn: the turn ends with the
   * last prompt's, and an earlier prompt answered while a later one runs
   * means `agy` took the later one into the turn. */
  const answered = Effect.fn("Antigravity.answered")(function* (
    prompt: Asked,
    result:
      | { readonly answer: PromptEnded }
      | { readonly failed: Extract<TurnEnd, { outcome: "failed" }>; readonly refused?: true },
  ) {
    const left = (yield* Ref.get(prompts)).filter((each) => each.id !== prompt.id);
    yield* Ref.set(prompts, left);
    if (left.length > 0) {
      for (const later of left)
        if (later.steer) yield* Deferred.succeed(later.steer, { kind: "joined" } as const);
      if (prompt.steer && "failed" in result && result.refused)
        yield* Deferred.succeed(prompt.steer, { kind: "not-taken" } as const);
      return;
    }
    if (prompt.steer) yield* Deferred.succeed(prompt.steer, { kind: "joined" } as const);
    const check = yield* Ref.getAndSet(outcome, null);
    if ("failed" in result) {
      let end = result.failed;
      if (!end.cause) {
        const fromDb = check ? yield* check("error") : undefined;
        const fromText = end.report
          ? classifyErrorText(end.report, yield* Clock.currentTimeMillis)?.end
          : undefined;
        const specific = (candidate: Extract<TurnEnd, { outcome: "failed" }> | undefined) =>
          Boolean(
            candidate &&
              (candidate.cause || candidate.sessionBroken || candidate.said || candidate.model),
          );
        const classified = specific(fromDb)
          ? fromDb
          : specific(fromText)
            ? fromText
            : (fromDb ?? fromText);
        if (classified) end = classified;
        if (end.cause === "signedOut") yield* emit([{ kind: "identity", signedIn: false }]);
      }
      return yield* endTurn(end);
    }
    const now = yield* Ref.get(turns);
    const quotaFailure = check ? yield* check(result.answer.stopReason) : undefined;
    if (quotaFailure?.cause === "signedOut") yield* emit([{ kind: "identity", signedIn: false }]);
    yield* endTurn(turnEnd(result.answer, now.refused, now.declined, quotaFailure));
  });
  const send = Effect.fn("Antigravity.send")(function* (
    input: readonly InputPart[],
    prompt: Asked,
  ) {
    if ((yield* Ref.get(prompts)).length === 0)
      yield* Ref.set(outcome, yield* watchPromptOutcome(conversations, sessionId));
    yield* Ref.update(prompts, (all) => [...all, prompt]);
    yield* peer.request("session/prompt", { sessionId, prompt: blocksOf(input) }, promptEnded).pipe(
      Effect.matchEffect({
        onSuccess: (answer) => answered(prompt, { answer }),
        onFailure: (failure) =>
          Effect.gen(function* () {
            if (failure._tag === "ENGINE_REFUSED") {
              if (signedOut(failure)) {
                yield* emit([{ kind: "identity", signedIn: false }]);
                return yield* answered(prompt, {
                  failed: { outcome: "failed", cause: "signedOut", report: failure.message },
                  refused: true,
                });
              }
              return yield* answered(prompt, {
                failed: { outcome: "failed", report: failure.message },
                refused: true,
              });
            }
            // A valid RPC reply whose result failed schema decode leaves the peer open:
            // settle the turn as failed here; a broken wire frame closed the peer so `stopped` handles it.
            if (failure._tag === "ENGINE_UNREADABLE" && !(yield* peer.closed))
              return yield* answered(prompt, {
                failed: { outcome: "failed", report: failure.message },
              });
          }),
      }),
      Effect.forkIn(scope),
    );
  });

  // `agy` ending on its own: the turn it cut short fails, then the events.
  const stopped = Effect.fn("Antigravity.stopped")(function* (failure: EngineEnded) {
    yield* cancelHold;
    yield* withdrawAll;
    yield* Ref.set(outcome, null);
    const report = failure.detail?.report;
    yield* settle(
      ended(yield* Ref.get(turns), {
        outcome: "failed",
        ended: true,
        ...(typeof report === "string" ? { report } : {}),
      }),
    );
    for (const each of yield* Ref.getAndSet(prompts, []))
      if (each.steer) yield* Deferred.succeed(each.steer, { kind: "unknown" } as const);
    yield* Deferred.succeed(yield* Ref.get(idle), undefined);
    yield* Queue.fail(events, failure);
  });
  yield* readLimits("open");
  yield* peer.ended.pipe(
    Effect.catch((failure) =>
      stopped(
        failure._tag === "ENGINE_ENDED"
          ? failure
          : new EngineEnded({ message: failure.message, detail: { report: failure.message } }),
      ),
    ),
    Effect.forkIn(scope),
  );

  const live: DriverSession = {
    id: sessionId,
    fresh: start.resume === undefined,
    ...(carriedInstructions ? { carriesInstructions: carriedInstructions } : {}),
    events: Stream.fromQueue(events),
    catalogue,
    prompt: Effect.fn("Antigravity.prompt")(function* ({ input, turn }) {
      yield* cancelHold;
      const stop = yield* Deferred.make<void>();
      yield* Ref.set(unsent, stop);
      // A turn of `agy`'s own that began as the last one ended is waited for too.
      const begun = yield* Effect.gen(function* () {
        for (;;) {
          const goes = yield* Effect.raceFirst(
            Effect.as(Deferred.await(yield* Ref.get(idle)), true),
            Effect.as(Deferred.await(stop), false),
          );
          if (!goes) return undefined;
          const took = yield* Ref.modify(turns, (now) => {
            if (now.turn) return [undefined, now] as const;
            const next = begin(now, turn);
            return [next.events, next.turns] as const;
          });
          if (took) return took;
        }
      }).pipe(Effect.ensuring(Ref.set(unsent, null)));
      if (!begun)
        return yield* new EngineRefused({ message: "Stopped before Antigravity took the message" });
      yield* busy;
      yield* emit(begun);
      yield* send(input, { id: ++promptsSent });
    }),
    interrupt: Effect.gen(function* () {
      const held = yield* Ref.getAndSet(unsent, null);
      if (held) yield* Deferred.succeed(held, undefined);
      const now = yield* Ref.get(turns);
      if (!now.turn) return;
      yield* cancelHold;
      yield* withdrawAll;
      yield* peer.notify("session/cancel", { sessionId });
      // A turn of `agy`'s own has no prompt whose answer would end it.
      if (now.own) yield* endTurn({ outcome: "cancelled" });
    }),
    steer: Effect.fn("Antigravity.steer")(function* ({ input }) {
      const now = yield* Ref.get(turns);
      if (!now.turn || now.own || (yield* Ref.get(prompts)).length === 0)
        return { kind: "not-taken" } as const;
      const outcome = yield* Deferred.make<SteerOutcome>();
      yield* send(input, { id: ++promptsSent, steer: outcome });
      return yield* Deferred.await(outcome);
    }),
    setMode: (next) =>
      isAgyMode(next)
        ? setNative(next).pipe(
            Effect.andThen(Ref.set(mode, next)),
            Effect.andThen(emit([{ kind: "mode", mode: next }])),
          )
        : Effect.fail(modeRefused(next)),
    setOption: ({ id, value }) =>
      choose(id, value).pipe(Effect.andThen(emit([{ kind: "catalogue" }]))),
    compact: Effect.gen(function* () {
      if ((yield* Ref.get(turns)).turn || !(yield* Deferred.isDone(yield* Ref.get(idle))))
        return yield* new EngineBusy({ message: "Antigravity is working; compact once it's done" });
      yield* busy;
      yield* Ref.set(compacting, true);
      yield* emit([{ kind: "compaction", turn: null, state: "running", trigger: "manual" }]);
      const compacted = yield* peer
        .request(
          "session/prompt",
          { sessionId, prompt: [{ type: "text", text: "/compact" }] },
          promptEnded,
        )
        .pipe(Effect.ensuring(Effect.andThen(Ref.set(compacting, false), rest)), Effect.result);
      if (compacted._tag === "Success" && compacted.success.stopReason !== "cancelled")
        return yield* emit([{ kind: "compaction", turn: null, state: "done", trigger: "manual" }]);
      yield* emit([{ kind: "compaction", turn: null, state: "failed", trigger: "manual" }]);
      if (compacted._tag === "Failure" && compacted.failure._tag !== "ENGINE_REFUSED")
        return yield* compacted.failure;
      return yield* new CompactFailed({
        message: "Antigravity couldn't compact",
        ...(compacted._tag === "Failure" ? { detail: { report: compacted.failure.message } } : {}),
      });
    }),
  };
  return live;
});
