import { tmpdir } from "node:os";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { MATTER_SERVER, MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { TOOLS_FOLLOW_HEADER } from "../../sdk/tool-names.ts";
import { codexApps } from "./codex-apps.ts";
import { commandIn, mentionedSkills, type Skill, skillsOf } from "./codex-commands.ts";
import {
  catalogue,
  choose,
  isFast,
  MATTER_TOOL_TIMEOUT_S,
  MODES,
  MODES_ON_CODEX,
  requireMode,
  type Settings,
  turnSettings,
} from "./codex-config.ts";
import { parse } from "./codex-decode.ts";
import { CodexEvents, type Taken } from "./codex-events.ts";
import { codexGenerate } from "./codex-generate.ts";
import {
  codexConnectors,
  codexDirectory,
  codexIntegrations,
  codexLogos,
  setCodexIntegration,
} from "./codex-integrations.ts";
import { codexPlugins, setCodexPlugin } from "./codex-plugins.ts";
import { askedOf } from "./codex-requests.ts";
import * as codex from "./codex-schemas.ts";
import { layerFolders, untrustedProjectArgs } from "./codex-trust.ts";
import {
  type CallFailure,
  CompactFailed,
  type DriverHost,
  type DriverSession,
  EngineBusy,
  type EngineDriver,
  EngineEnded,
  type EngineEvent,
  EngineLauncher,
  EngineRefused,
  EngineSessionGone,
  EngineSignedOut,
  EngineStartFailed,
  EngineUnreadable,
  endedReport,
  type ForkStart,
  type InputPart,
  type MatterTools,
  OptionRefused,
  type SessionStart,
  SubagentNotStoppable,
} from "./engine.ts";
import { type JsonRpcPeer, jsonRpcPeer } from "./json-rpc.ts";

export interface CodexConfig {
  readonly binary: string;
  /** The version of the program it runs, as that program said it. */
  readonly version: string;
  readonly env: Readonly<Record<string, string>>;
}
/** Matter's tools by how Codex's startup of its `matter` server went: a
 * closed set, so a status Matter doesn't know says nothing. */
const MATTER_STARTUP: ReadonlyMap<string, MatterTools> = new Map([
  ["starting", "connecting"],
  ["ready", "connected"],
  ["failed", "lost"],
  ["cancelled", "lost"],
]);

/** How long a thread let go of may take to unload before `relist` takes it up again anyway. */
const UNLOAD_MS = 5_000;

/** Notifications Matter never reads: whole diffs, raw reasoning and status chatter. */
const UNREAD = [
  // Integrations reads the final app/list reply. Interim copies include the whole directory.
  "app/list/updated",
  "turn/diff/updated",
  "turn/moderationMetadata",
  "item/reasoning/textDelta",
  "item/plan/delta",
  "remoteControl/status/changed",
];
const inputOf = (parts: readonly InputPart[]) =>
  parts.map((part) =>
    part.kind === "text"
      ? { type: "text", text: part.text, text_elements: [] }
      : { type: "image", url: `data:${part.mimeType};base64,${part.data}` },
  );
const stringify = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const RETIRED_TOOLS = `This thread's own subagent tools are gone. Start a subagent with ${MATTER_TOOLS.subagentStart}, and send to, stop, answer or read one with ${MATTER_TOOLS.subagentSend}, ${MATTER_TOOLS.subagentStop}, ${MATTER_TOOLS.subagentAnswer} or ${MATTER_TOOLS.subagentRead}.`;
const UNHEARD: DriverHost = {
  approve: () => Effect.succeed({ cancelled: true }),
  ask: () => Effect.succeed({ action: "cancel" }),
  askAsync: () => Effect.void,
};
interface Running {
  turn: string;
  stop: boolean;
  starting?: Deferred.Deferred<void, CallFailure>;
}

/** Codex's app server, whose process, reader and every request live in one scope. */
export const codexDriver = Effect.fn("codexDriver.make")(function* (config: CodexConfig) {
  const launcher = yield* EngineLauncher;
  const connect = Effect.fn("Codex.connect")(function* (
    folder: string,
    host: DriverHost,
    untrustedFolder?: true,
  ) {
    const scope = yield* Effect.scope;
    const processScope = yield* Scope.fork(scope);
    const trust = untrustedFolder
      ? untrustedProjectArgs(
          yield* Effect.tryPromise({
            try: () => layerFolders(folder),
            catch: (cause) =>
              new EngineStartFailed({ message: "Codex's folder isn't available", cause }),
          }),
        )
      : [];
    const launched = yield* launcher
      .launch({
        command: config.binary,
        args: ["app-server", ...trust],
        cwd: folder,
        env: config.env,
      })
      .pipe(Scope.provide(processScope));
    const events = yield* Effect.acquireRelease(
      Queue.bounded<EngineEvent, EngineEnded>(64),
      Queue.shutdown,
    );
    const cards = yield* FiberMap.make<string>();
    const cardTurns = new Map<string, string>();
    const logs: string[] = [];
    const jobs: Effect.Effect<void>[] = [];
    let table: CodexEvents | undefined;
    let id = "";
    /** How the thread was opened, to take it up again as it was (`relist`). */
    let reopen: Record<string, unknown> | undefined;
    /** Codex has the thread on disk, where only it can be taken up again
     * from: one taken up again, or one that ran a turn here; never an
     * ephemeral fork's. */
    let onDisk = false;
    let ephemeral = false;
    /** The thread's unload, while `relist` waits for it. */
    let unloading: Deferred.Deferred<void> | undefined;
    /** The thread was given Matter's endpoint, as Codex's `matter` server. */
    let withMatter = false;
    /** Matter's tools as Codex last said of its start of that server. */
    let matterTools: MatterTools | undefined;
    const readMatterTools = { read: Effect.sync(() => matterTools) };
    let fresh = true;
    const models: codex.Model[] = [];
    let skills: Skill[] = [];
    let settings: Settings;
    let running: Running | undefined;
    let compacting: Deferred.Deferred<void, CompactFailed | EngineEnded> | undefined;
    const held = new Set<Deferred.Deferred<boolean>>();
    const ended = yield* Deferred.make<never, EngineEnded>();
    const emit = (event: EngineEvent) => Queue.offer(events, event).pipe(Effect.asVoid);
    const background = (effect: Effect.Effect<void>) =>
      effect.pipe(Effect.forkIn(scope), Effect.asVoid);
    const flush: () => Effect.Effect<void> = Effect.fn("Codex.flush")(function* () {
      for (const log of logs.splice(0)) yield* Effect.logWarning(log);
      for (const job of jobs.splice(0)) yield* background(job.pipe(Effect.andThen(flush())));
    });
    const ran = Effect.fn("Codex.ran")(function* () {
      running = undefined;
      for (const wait of held) yield* Deferred.succeed(wait, false);
    });
    const took = Effect.fn("Codex.events")(function* ({
      events: news,
      closed = [],
      compacted,
    }: Taken) {
      for (const event of news) {
        if (event.kind === "turn-started" && !ephemeral) onDisk = true;
        if (event.kind === "turn-started" && running?.turn !== event.turn) {
          if (running)
            yield* Effect.logWarning(`Codex began turn ${event.turn} while ${running.turn} runs`);
          else running = { turn: event.turn, stop: false };
        }
        yield* emit(event);
        if (event.kind === "turn-started" && running?.turn === event.turn && running.starting) {
          yield* Deferred.succeed(running.starting, undefined);
          running.starting = undefined;
          if (running.stop)
            yield* background(
              interrupt.pipe(Effect.catch((error) => Effect.logWarning(error.message))),
            );
        }
        if (event.kind === "tool" || event.kind === "turn-ended") yield* launched.track;
        if (event.kind === "turn-ended" && running?.turn === event.turn) yield* ran();
      }
      // A compaction's turn begins with no event: a Stop that came before it goes now.
      if (running?.stop && !running.starting && table?.compactionTurn()) {
        running.stop = false;
        yield* background(
          interrupt.pipe(Effect.catch((error) => Effect.logWarning(error.message))),
        );
      }
      if (compacted && compacting) {
        if (compacted.outcome === "done") yield* Deferred.succeed(compacting, undefined);
        else
          yield* Deferred.fail(
            compacting,
            new CompactFailed({
              message: "Codex didn't compact the conversation",
              detail: { report: compacted.reason },
            }),
          );
        compacting = undefined;
      }
      // A card can't outlive the turn that waits on it, a subagent's included.
      for (const [key, turn] of cardTurns)
        if (closed.includes(turn)) yield* FiberMap.remove(cards, key);
      // One asked without waiting has no request: its card is the host's.
      for (const question of table?.questionsAsked() ?? []) yield* host.askAsync(question);
      yield* flush();
    });
    // Who is signed in is shared across folders; repeat notices may say it unchanged.
    const identify = Effect.fn("Codex.identity")(function* () {
      const { account, requiresOpenaiAuth } = yield* peer.request(
        "account/read",
        {},
        codex.accountRead,
      );
      const who = {
        signedIn: account !== null || !requiresOpenaiAuth,
        ...(account?.email ? { label: account.email } : {}),
      };
      const said = yield* stringify(who).pipe(Effect.orDie);
      if (said !== identity) {
        identity = said;
        yield* emit({ kind: "identity", ...who });
      }
      return who;
    });
    let identity: string | undefined;
    const readSkills = Effect.fn("Codex.skills")(function* () {
      const read = yield* peer.request("skills/list", { cwds: [folder] }, codex.skillsList);
      const next = skillsOf(read);
      const changed =
        (yield* stringify(next).pipe(Effect.orDie)) !==
        (yield* stringify(skills).pipe(Effect.orDie));
      skills = next;
      if (changed) yield* emit({ kind: "catalogue" });
    });
    const requested = Effect.fn("Codex.requested")(function* (
      method: string,
      params: unknown,
      key: string,
    ) {
      if (!table)
        return yield* Effect.fail(new EngineRefused({ message: "Codex's session isn't open" }));
      // A thread started before keeps the subagent tools Matter gave it then,
      // which are gone: it is told what replaced them, and nothing runs.
      if (method === "item/tool/call")
        return {
          contentItems: [{ type: "inputText", text: RETIRED_TOOLS }],
          success: false,
        };
      const asked = askedOf(method, params, key, table);
      if (!asked)
        return yield* Effect.fail(
          new EngineRefused({ message: `Matter doesn't answer ${method}` }),
        );
      if (asked.kind === "answered") {
        yield* Effect.logInfo(`answered ${method} at once: ${asked.why}`);
        return asked.answer;
      }
      if (asked.turn) cardTurns.set(key, asked.turn);
      return asked.kind === "approval"
        ? asked.reply(yield* host.approve(asked.card))
        : asked.reply(yield* host.ask(asked.card));
    });
    const peer: JsonRpcPeer = yield* jsonRpcPeer(launched, {
      notification: Effect.fn("Codex.notification")(function* (method, params) {
        if (method === "serverRequest/resolved") {
          const resolved = parse(codex.resolved, params);
          if (resolved.success) yield* FiberMap.remove(cards, String(resolved.data.requestId));
        } else if (method === "skills/changed")
          yield* background(
            readSkills().pipe(Effect.catch((error) => Effect.logWarning(error.message))),
          );
        else if (method === "mcpServer/startupStatus/updated") {
          const startup = parse(codex.serverStartup, params);
          if (startup.success) {
            yield* apps.updated;
            // Matter's server as this thread started it; Codex says nothing
            // of it after, and has no reconnect of it in place.
            const { name, status, threadId } = startup.data;
            const state = status === undefined ? undefined : MATTER_STARTUP.get(status);
            if (
              withMatter &&
              name === MATTER_SERVER &&
              state &&
              (!threadId || !id || threadId === id)
            ) {
              matterTools = state;
              yield* emit({ kind: "matter-tools" });
            }
          }
        } else if (method === "thread/closed") {
          const closed = parse(codex.threadClosed, params);
          if (closed.success && closed.data.threadId === id && unloading)
            yield* Deferred.succeed(unloading, undefined);
        } else if (method === "account/updated")
          yield* background(
            identify().pipe(
              Effect.asVoid,
              Effect.catch((error) => Effect.logWarning(error.message)),
            ),
          );
        else if (table) yield* took(table.take(method, params));
      }),
      request: Effect.fn("Codex.request")(function* (method, params, requestId) {
        const key = String(requestId);
        const fiber = yield* FiberMap.run(
          cards,
          key,
          requested(method, params, key).pipe(
            Effect.ensuring(Effect.sync(() => cardTurns.delete(key))),
          ),
          { startImmediately: false },
        );
        return yield* Fiber.join(fiber);
      }),
    });
    const apps = codexApps(
      peer,
      folder,
      () => id,
      (job) => jobs.push(job),
    );
    const finish = Effect.fn("Codex.ended")(function* (report: string) {
      const error = new EngineEnded({ message: "Codex's session ended", detail: { report } });
      if (!(yield* Deferred.fail(ended, error))) return;
      if (running?.starting) yield* Deferred.fail(running.starting, error);
      else if (running)
        yield* emit({
          kind: "turn-ended",
          turn: running.turn,
          end: { outcome: "failed", ended: true },
        });
      yield* ran();
      if (compacting) yield* Deferred.fail(compacting, error);
      compacting = undefined;

      yield* FiberMap.clear(cards);

      yield* Queue.fail(events, error);
      yield* peer.end(report);
      yield* Scope.close(processScope, Exit.void);
    });
    yield* background(
      Effect.raceFirst(
        launched.exited.pipe(Effect.map(endedReport)),
        peer.ended.pipe(
          Effect.catch((error) =>
            Effect.raceFirst(
              launched.exited.pipe(Effect.map(endedReport)),
              Effect.sleep(250).pipe(Effect.as(error.message)),
            ),
          ),
        ),
      ).pipe(Effect.flatMap(finish)),
    );
    yield* peer
      .request(
        "initialize",
        {
          clientInfo: { name: "matter", title: "Matter", version: "1" },
          capabilities: {
            experimentalApi: true,
            requestAttestation: false,
            optOutNotificationMethods: UNREAD,
          },
        },
        codex.done,
      )
      .pipe(
        Effect.timeoutOrElse({
          duration: 60_000,
          orElse: () =>
            Effect.fail(new EngineEnded({ message: "Codex didn't answer within 60 s" })),
        }),
      );
    yield* peer.notify("initialized", undefined);
    const interrupt = Effect.gen(function* () {
      for (const wait of held) yield* Deferred.succeed(wait, true);
      if (!running) return;
      const turnId =
        table?.codexTurnOf(running.turn) ??
        (running.starting ? undefined : table?.compactionTurn());
      if (!turnId) running.stop = true;
      else yield* peer.request("turn/interrupt", { threadId: id, turnId }, codex.done);
    });
    const compact = Effect.gen(function* () {
      if (compacting)
        return yield* Effect.fail(
          new EngineBusy({ message: "Codex is already compacting the conversation" }),
        );
      const done = yield* Deferred.make<void, CompactFailed | EngineEnded>();
      compacting = done;
      table?.compacting(true);
      yield* peer.request("thread/compact/start", { threadId: id }, codex.done).pipe(
        Effect.catch((error) => {
          table?.compacting(false);
          compacting = undefined;
          return Effect.fail(
            error._tag === "ENGINE_ENDED"
              ? error
              : new CompactFailed({
                  message: "Codex didn't compact the conversation",
                  detail: { report: error.message },
                }),
          );
        }),
      );
      yield* Deferred.await(done);
    }).pipe(Effect.tapError((error) => Effect.logWarning(`couldn't compact: ${error.message}`)));
    const prompt: DriverSession["prompt"] = Effect.fn("Codex.prompt")(function* ({ input, turn }) {
      // Matter's queue may start a turn just as Codex begins one of its own.
      while (running) {
        const wait = yield* Deferred.make<boolean>();
        held.add(wait);
        const stopped = yield* Deferred.await(wait).pipe(
          Effect.ensuring(Effect.sync(() => held.delete(wait))),
        );
        if (stopped)
          return yield* Effect.fail(new EngineRefused({ message: "Stopped before it ran" }));
      }
      const command = commandIn(input, skills);
      if (command?.kind === "incomplete")
        return yield* Effect.fail(new EngineRefused({ message: command.reason }));
      if (command?.kind === "compact") {
        running = { turn, stop: false };
        yield* emit({ kind: "turn-started", turn });
        yield* background(
          compact.pipe(
            Effect.matchEffect({
              onSuccess: () => emit({ kind: "turn-ended", turn, end: { outcome: "completed" } }),
              onFailure: () => emit({ kind: "turn-ended", turn, end: { outcome: "failed" } }),
            }),
            Effect.andThen(ran()),
          ),
        );
        return;
      }
      const started = yield* Deferred.make<void, CallFailure>();
      const active: Running = { turn, stop: false, starting: started };
      running = active;
      table?.starting(turn, command?.kind === "review" ? "codex's" : "matter's");
      const request =
        command?.kind === "review"
          ? Effect.gen(function* () {
              yield* peer.request(
                "thread/settings/update",
                { threadId: id, ...turnSettings(settings, models) },
                codex.done,
              );
              return yield* peer.request(
                "review/start",
                { threadId: id, target: command.target, delivery: "inline" },
                codex.turnBegun,
              );
            })
          : peer.request(
              "turn/start",
              {
                threadId: id,
                clientUserMessageId: turn,
                input:
                  command?.kind === "skill"
                    ? command.input
                    : [...inputOf(input), ...mentionedSkills(input, skills)],
                ...turnSettings(settings, models),
              },
              codex.turnBegun,
            );
      const begun = yield* request.pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            if (running === active) yield* ran();
            if (table) yield* took(table.notStarting(turn));
            return yield* Effect.fail(
              error._tag === "ENGINE_REFUSED"
                ? new EngineRefused({
                    message: "Codex didn't take this message",
                    detail: { report: error.message },
                  })
                : error,
            );
          }),
        ),
      );
      if (table) yield* took(table.begun(turn, begun.turn.id));
      yield* Deferred.await(started);
    });
    const begin = Effect.fn("Codex.begin")(function* (
      start: SessionStart | ForkStart,
      onlyCatalogue = false,
    ) {
      const mode = yield* requireMode(start.mode);
      let cursor: string | null = null;
      for (let page = 0; page < 20; page++) {
        const read: typeof codex.modelPage.Type = yield* peer.request(
          "model/list",
          { cursor, limit: null },
          codex.modelPage,
        );
        models.push(...read.data);
        cursor = read.nextCursor;
        if (!cursor) break;
      }
      let from: { model: string; effort: string | null; tier: string | null };
      const { config: setup } = yield* peer.request(
        "config/read",
        { includeLayers: false, cwd: folder },
        codex.configRead,
      );
      // What Codex runs with no choice: its configuration's model, else its list's default.
      const ownModel = setup.model ?? models.find((each) => each.isDefault)?.id;
      if (onlyCatalogue) {
        const model = ownModel;
        if (!model)
          return yield* Effect.fail(new EngineRefused({ message: "Codex offers no model" }));
        from = {
          model,
          effort: setup.model_reasoning_effort ?? null,
          tier: setup.service_tier ?? null,
        };
      } else {
        const endpoint = start.endpoint;
        withMatter = endpoint !== undefined;
        // A side question reaches no Matter tools, even a server the person
        // configured under Matter's name for outside agents.
        const theirs = endpoint
          ? undefined
          : (yield* peer.request(
              "config/read",
              { includeLayers: false, cwd: folder },
              codex.mcpServersConfig,
            )).config.mcp_servers?.[MATTER_SERVER];
        const policy = MODES_ON_CODEX[mode];
        const thread = {
          cwd: folder,
          config: endpoint
            ? {
                mcp_servers: {
                  [MATTER_SERVER]: {
                    url: endpoint.url,
                    // Matter has it list them again (`relist`).
                    http_headers: {
                      Authorization: `Bearer ${endpoint.token}`,
                      [TOOLS_FOLLOW_HEADER.name]: TOOLS_FOLLOW_HEADER.value,
                    },
                    // Codex asks before each of Matter's tools not marked
                    // read-only, and the turn's approval policy says who
                    // answers: nobody in Works on its own, Codex's reviewer
                    // in Decides when to ask, the person in Asks before
                    // each change. One setting, so a mode changed mid-thread
                    // holds.
                    default_tools_approval_mode: "writes",
                    tool_timeout_sec: MATTER_TOOL_TIMEOUT_S,
                  },
                },
                // Unloaded as soon as Matter lets go of it, so `relist`
                // takes it up again at once.
                thread_unload_delay_secs: 0,
              }
            : theirs
              ? { mcp_servers: { [MATTER_SERVER]: { enabled_tools: [] } } }
              : {},
          approvalPolicy: policy.approvalPolicy,
          approvalsReviewer: policy.approvalsReviewer,
          sandbox: policy.sandbox,
        };
        // Each installed quark's skills join this app server alone, beside
        // the person's: Codex names them by the package's plugin manifest.
        if (start.skills?.length)
          yield* peer.request("skills/extraRoots/set", { extraRoots: start.skills }, codex.done);
        const method =
          "from" in start ? "thread/fork" : start.resume ? "thread/resume" : "thread/start";
        // Fork the saved thread at this exact checkpoint, in the requested
        // folder; an ephemeral fork is kept by this app server alone.
        const opened = yield* peer
          .request(
            method,
            {
              ...thread,
              ...("from" in start
                ? {
                    threadId: start.from.session,
                    lastTurnId: start.from.at,
                    ephemeral: start.ephemeral === true,
                    excludeTurns: true,
                  }
                : start.resume
                  ? { threadId: start.resume, excludeTurns: true }
                  : {}),
            },
            codex.threadOpened,
          )
          .pipe(
            Effect.catchTag("ENGINE_REFUSED", (error) =>
              Effect.fail<EngineRefused | EngineSessionGone>(
                method === "thread/start"
                  ? error
                  : new EngineSessionGone({
                      message:
                        method === "thread/fork"
                          ? "Codex can't fork this conversation"
                          : "Codex no longer has this conversation",
                      detail: { report: error.message },
                    }),
              ),
            ),
          );
        id = opened.thread.id;
        fresh = !("from" in start) && !start.resume;
        reopen = thread;
        ephemeral = "from" in start && start.ephemeral === true;
        onDisk = method === "thread/resume";
        table = new CodexEvents(
          id,
          folder,
          !("resume" in start && start.resume),
          (text) => logs.push(text),
          {
            appOf: apps.appOf,
            readThread: (thread, receive) =>
              jobs.push(
                peer.request("thread/read", { threadId: thread }, codex.threadRead).pipe(
                  Effect.flatMap((read) => took({ events: receive(read.thread) })),
                  Effect.catch((error) => Effect.logWarning(error.message)),
                ),
              ),
            modelName: (model) => models.find((each) => each.id === model)?.displayName,
            late: (event) => jobs.push(emit(event)),
          },
        );
        from = { model: opened.model, effort: opened.reasoningEffort, tier: opened.serviceTier };
      }
      // A fork has spent nothing of its own: count from its first turn.
      settings = {
        model: from.model,
        defaultModel: ownModel ?? from.model,
        configuredEffort: setup.model_reasoning_effort ?? undefined,
        effort:
          from.effort ?? models.find((each) => each.id === from.model)?.defaultReasoningEffort,
        fast: undefined,
        fastAtStart: isFast(
          models.find((each) => each.id === from.model),
          from.tier,
        ),
        mode,
      };
      // The model first: the efforts on offer are its own. Refused saved
      // choices leave the engine's actual choices visible in the catalogue.
      for (const [option, value] of Object.entries(start.choices).sort(([a], [b]) =>
        a === "model" ? -1 : b === "model" ? 1 : 0,
      ))
        yield* select(option, value).pipe(
          Effect.catch((error) =>
            Effect.logWarning(`kept Codex's own ${option}: ${error.message}`),
          ),
        );
      if (table) {
        yield* background(apps.read().pipe(Effect.asVoid));
        yield* background(
          peer.request("account/rateLimits/read", undefined, codex.rateLimitsRead).pipe(
            Effect.flatMap((read) => Effect.forEach(table?.limitsRead(read) ?? [], emit)),
            Effect.asVoid,
            Effect.catch((error) => Effect.logWarning(error.message)),
          ),
        );
        yield* readSkills().pipe(Effect.catch((error) => Effect.logWarning(error.message)));
      }
    });
    /**
     * Codex keeps the tools a thread loaded with, whatever its MCP client
     * hears after: Matter's move only once the thread is taken up again. So
     * between turns it is let go of, unloaded, and taken up again in this app
     * server as it was opened, its turns kept. A thread not on disk yet, or
     * running a turn, waits for the next prompt. An app server that lost the
     * thread it let go of ends, and Matter takes the thread up in a new one.
     */
    const relist = Effect.gen(function* () {
      if (!withMatter || running || !onDisk || !reopen) return false;
      const unloaded = yield* Deferred.make<void>();
      unloading = unloaded;
      yield* peer.request("thread/unsubscribe", { threadId: id }, codex.done).pipe(
        Effect.andThen(Deferred.await(unloaded).pipe(Effect.timeoutOption(UNLOAD_MS))),
        Effect.ensuring(
          Effect.sync(() => {
            unloading = undefined;
          }),
        ),
      );
      yield* peer
        .request(
          "thread/resume",
          { ...reopen, threadId: id, excludeTurns: true },
          codex.threadOpened,
        )
        .pipe(
          Effect.tapError((error) =>
            finish(`it lost its thread taking it up again: ${error.message}`),
          ),
        );
      return true;
    });
    const select = (option: string, value: string) =>
      Effect.try({
        try: () => choose(settings, models, option, value),
        catch: (error) => {
          if (error instanceof OptionRefused) return error;
          throw error;
        },
      });
    const session: DriverSession = {
      get id() {
        return id;
      },
      get fresh() {
        return fresh;
      },
      events: Stream.fromQueue(events),
      catalogue: Effect.sync(() => catalogue(settings, models, skills)),
      prompt,
      interrupt,
      relist,
      mcpApps: apps.apps,
      // Known once its thread starts, which this object is made before.
      get matterTools() {
        return withMatter ? readMatterTools : undefined;
      },
      setMode: (mode) =>
        requireMode(mode).pipe(
          Effect.tap((chosen) =>
            Effect.sync(() => {
              settings.mode = chosen;
            }),
          ),
          Effect.asVoid,
        ),
      setOption: ({ id: option, value }) =>
        select(option, value).pipe(Effect.andThen(emit({ kind: "catalogue" }))),
      underCall: (shown) => (table ? took({ events: table.underCall(shown) }) : Effect.void),
      steer: Effect.fn("Codex.steer")(function* ({ input, message }) {
        const expected = running && table?.codexTurnOf(running.turn);
        if (!expected) return { kind: "not-taken" as const };
        table?.steering(message);
        return yield* peer
          .request(
            "turn/steer",
            {
              threadId: id,
              expectedTurnId: expected,
              clientUserMessageId: message,
              input: inputOf(input),
            },
            codex.steered,
          )
          .pipe(
            Effect.as({ kind: "joined" as const }),
            Effect.catch((error) =>
              Effect.succeed({
                kind:
                  error._tag === "ENGINE_REFUSED" ? ("not-taken" as const) : ("unknown" as const),
              }),
            ),
          );
      }),
      compact,
      stopSubagent: (call) => {
        const active = table?.subagentRunning(call);
        return active
          ? peer.request("turn/interrupt", active, codex.done).pipe(Effect.as({ told: false }))
          : Effect.fail(
              new SubagentNotStoppable({
                message: "This subagent can't be stopped yet",
                guidance: "Try again in a moment.",
              }),
            );
      },
    };
    return { session, begin, identify, peer };
  });
  const acquire = Effect.fn("Codex.acquire")(function* (
    start: SessionStart | ForkStart,
    host: DriverHost,
  ) {
    yield* requireMode(start.mode);
    const connection = yield* connect(start.folder, host, start.untrustedFolder);
    if (!(yield* connection.identify()).signedIn)
      return yield* Effect.fail(new EngineSignedOut({ message: "Nobody is signed in to Codex" }));
    yield* connection.begin(start);
    return connection.session;
  });
  const open = Effect.fn("Codex.open")(function* (
    start: SessionStart | ForkStart,
    host: DriverHost,
  ) {
    // A failed or interrupted start ends its child scope before returning,
    // even when its caller keeps the conversation scope open.
    const scope = yield* Scope.fork(yield* Effect.scope);
    return yield* acquire(start, host).pipe(
      Scope.provide(scope),
      Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
    );
  });
  const driver: EngineDriver = {
    engine: "codex",
    generate: codexGenerate(config, launcher),
    modes: MODES.map((mode) => mode.id),
    declineNotes: false,
    questionNotes: true,
    // Its own trust decisions for the folder and those above it (`untrustedProjectArgs`).
    untrustedFolders: true,
    open,
    fork: open,
    setIntegration: (folder, action) =>
      connect(folder, UNHEARD, true).pipe(
        Effect.flatMap(({ peer }) =>
          "marketplace" in action
            ? setCodexPlugin(peer, action)
            : setCodexIntegration(peer, action),
        ),
        Effect.mapError(
          (cause) =>
            new EngineUnreadable({
              message: "Codex couldn’t save this change. Try again.",
              cause,
            }),
        ),
      ),
    integrations: (folder, directory, plugins) =>
      connect(folder, UNHEARD, true).pipe(
        Effect.flatMap(({ peer }) =>
          plugins
            ? codexPlugins(peer, !!directory)
            : directory
              ? codexDirectory(peer)
              : codexIntegrations(peer),
        ),
        Effect.mapError(
          (cause) =>
            new EngineUnreadable({
              message: plugins
                ? "Codex couldn’t load plugins. Try Refresh."
                : "Codex couldn’t check your connectors. Try Refresh.",
              cause,
            }),
        ),
      ),
    connectors: (folder) =>
      connect(folder, UNHEARD, true).pipe(
        Effect.flatMap(({ peer }) => codexConnectors(peer, folder)),
      ),
    integrationLogos: (folder, ids) =>
      connect(folder, UNHEARD, true).pipe(
        Effect.flatMap(({ peer }) => codexLogos(peer, ids)),
        Effect.mapError(
          (cause) => new EngineUnreadable({ message: "Codex couldn’t load these logos.", cause }),
        ),
      ),
    identity: Effect.scoped(
      Effect.gen(function* () {
        const connection = yield* connect(tmpdir(), UNHEARD);
        return yield* connection.identify();
      }),
    ),
    catalogue: (start) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* requireMode(start.mode);
          const connection = yield* connect(start.folder, UNHEARD);
          if (!(yield* connection.identify()).signedIn)
            return yield* Effect.fail(
              new EngineSignedOut({ message: "Nobody is signed in to Codex" }),
            );
          yield* connection
            .begin({ ...start, choices: {} }, true)
            .pipe(Effect.catchTag("ENGINE_SESSION_GONE", (error) => Effect.die(error)));
          return yield* connection.session.catalogue;
        }),
      ),
  };
  return driver;
});
