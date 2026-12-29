// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/provider-pi/src/server/adapter.ts
import { rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  type ApprovalAnswer,
  type ApprovalRequest,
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
  EngineSignedOut,
  EngineStartFailed,
  type ForkStart,
  type InputPart,
  MODEL_OPTION,
  ModeRefused,
  OptionRefused,
  type SessionStart,
  type SteerOutcome,
} from "./engine.ts";
import {
  catalogueOf,
  isPiMode,
  offerOf,
  PI_MODES,
  type PiOffer,
  THINKING_OPTION,
} from "./pi-catalogue.ts";
import { gateAnswer, gateAsk, gateNotice } from "./pi-gate.ts";
import { piGenerate } from "./pi-generate.ts";
import { launchPi, type PiDriverDeps, sessionFolderArgs, unreadable } from "./pi-launch.ts";
import { PiCommandFailed, type PiConnection, type PiRecord } from "./pi-rpc.ts";
import {
  ended,
  HANDLED,
  NO_TURN,
  type PiTurns,
  presented,
  STARTED,
  step,
  turnEnd,
} from "./pi-turns.ts";

/**
 * Pi (`pi --mode rpc`) as an engine. Pi asks before nothing, so Matter's gate
 * (`pi-gate.ts`) asks before every command, edit and MCP call, and Matter
 * answers from the session's mode. Its limits:
 * - Reads by Pi's own `read`, `grep`, `find`, `ls` and `tool_search` are never asked.
 * - "Decides when to ask" asks every time: Pi has no middle posture.
 * - A steer Pi still holds as its run settles is taken back with Pi's
 *   `clear_queue`, which empties the whole queue: what an extension of the
 *   person's queued goes with it.
 * - No subagents, plan mode, `implement`, `stopSubagent` or MCP Apps:
 *   Pi has no channel for them (it drops `ui://` resources).
 * - Stop doesn't end a compaction Matter asked for: Pi's abort misses it.
 * - Who is signed in is only yes or no: Pi lists the models of the providers it holds credentials for.
 * - A quark's card is a row of its own, under no call: Pi drops a tool
 *   result's `_meta` and gives Matter's endpoint no call identity.
 * - Dialogs of the person's own Pi extensions are answered cancelled, and
 *   changed arguments visible in execution records interrupt the turn with a warning.
 *   Pi reports execution starts before the gate: later mutations it never
 *   reports cannot be detected here. Only the word the gate sent, which
 *   Matter's endpoint says back, identifies Matter.
 * - A crash leaves an ephemeral fork's session file behind, as a Pi session of the person's.
 */
export type { PiDriverDeps };

type PiRuntime = PiDriverDeps & { readonly launcher: EngineLauncher["Service"] };

/** How long Pi may take to start and say what it offers. */
const START_LIMIT = Duration.seconds(30);
/** The most events waiting for the session's reader: past them Pi's records
 * wait, and past `RECORDS_WAITING` of those the session fails. */
const EVENTS_WAITING = 256;
const DIALOGS = new Set(["select", "confirm", "input", "editor"]);
const OPTIONS: ApprovalRequest["options"] = [
  { id: "allow", name: "Allow", kind: "allow_once" },
  { id: "decline", name: "Decline", kind: "reject_once" },
];
/** For a Pi that answers once and goes (who is signed in, what it offers):
 * no session kept, no network, no MCP servers, no tools, and none of the
 * person's skills, prompt templates, themes or project files, which neither
 * answer reads (`pi --help`, 1.5.0). Its extensions load, as a session's do:
 * a provider is often one, and its models are the list's. */
const BRIEF = [
  "--mode",
  "rpc",
  "--no-session",
  "--offline",
  "--no-mcp",
  "--no-tools",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
  "--no-context-files",
];

const field = (record: unknown, key: string): unknown =>
  typeof record === "object" && record !== null ? (record as PiRecord)[key] : undefined;
const text = (record: unknown, key: string): string | undefined => {
  const value = field(record, key);
  return typeof value === "string" ? value : undefined;
};

/** Matter's record of Pi's answer that it queued a steer, put among Pi's
 * records where the answer came (`PiConnection.request`'s `inline`). */
const STEER_QUEUED = "matter_steer_queued";

/** A steer Matter gave Pi: `queued` once Pi said it holds it. */
interface Steered {
  readonly id: string;
  readonly words: string;
  readonly queued: boolean;
  readonly outcome: Deferred.Deferred<SteerOutcome>;
}

/** The words of a message of the person's that Pi began, as Pi itself reads
 * them to find a steer it delivers: its text parts, joined with nothing. */
function userWords(record: PiRecord): string | undefined {
  const message = field(record, "message");
  if (record.type !== "message_start" || text(message, "role") !== "user") return undefined;
  const content = field(message, "content");
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  return content
    .flatMap((part) => (text(part, "type") === "text" ? [text(part, "text")] : []))
    .join("");
}

/** What Pi offers now, from the four reads that say it, with what its state
 * and commands said. Signed out, it lists no models. */
const readOffer = Effect.fn("Pi.readOffer")(function* (connection: PiConnection) {
  const read = (type: string) =>
    connection
      .request({ type })
      .pipe(
        Effect.mapError((failure) =>
          failure instanceof PiCommandFailed ? unreadable(type)(failure) : failure,
        ),
      );
  const answers = {
    state: yield* read("get_state"),
    models: yield* read("get_available_models"),
    levels: yield* read("get_available_thinking_levels"),
    commands: yield* read("get_commands"),
  };
  const offer = offerOf(answers);
  if (offer.models.size === 0)
    return yield* new EngineSignedOut({
      message: "Pi has no model it can use",
      guidance: "Sign in to Pi in Settings → Providers, then restart this conversation",
    });
  return { offer, state: answers.state, commands: answers.commands };
});

/** A Pi that answers what `use` asks and ends with it. */
const brief = <A, E>(
  deps: PiRuntime,
  folder: string,
  args: readonly string[],
  use: (connection: PiConnection) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const connection = yield* launchPi(deps, { args, folder });
      yield* Stream.fromQueue(connection.records).pipe(
        Stream.runDrain,
        Effect.ignore,
        Effect.forkScoped,
      );
      return yield* use(connection);
    }).pipe(
      Effect.timeoutOrElse({
        duration: START_LIMIT,
        orElse: () => Effect.fail(new EngineStartFailed({ message: "Pi didn't answer in time" })),
      }),
    ),
  );

/** Whether Pi's session file is there: one that isn't, Pi would start anew under its name. */
const sessionThere = (file: string) =>
  Effect.tryPromise(() => stat(file)).pipe(
    Effect.map((found) => found.isFile()),
    Effect.catch(({ cause }) =>
      (cause as NodeJS.ErrnoException).code === "ENOENT"
        ? Effect.succeed(false)
        : Effect.fail(
            new EngineStartFailed({ message: "Matter couldn't read Pi's session", cause }),
          ),
    ),
    Effect.flatMap((there) =>
      there
        ? Effect.void
        : Effect.fail(new EngineSessionGone({ message: "Pi no longer has this conversation" })),
    ),
  );

const piInput = (input: readonly InputPart[]) => {
  const images = input.flatMap((part) =>
    part.kind === "image" ? [{ type: "image", data: part.data, mimeType: part.mimeType }] : [],
  );
  const message = input.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n");
  return { message, ...(images.length > 0 ? { images } : {}) };
};

const answerOf = (answer: ApprovalAnswer): PiRecord =>
  "cancelled" in answer ? { cancelled: true } : { value: gateAnswer(answer) };

export const piDriver = Effect.fn("Pi.make")(function* (config: PiDriverDeps) {
  const launcher = yield* EngineLauncher;
  const deps: PiRuntime = { ...config, launcher };
  const open = (
    start: SessionStart,
    host: DriverHost,
    fork?: { file: string; ephemeral: boolean },
  ) =>
    Effect.gen(function* () {
      const scope = yield* Scope.fork(yield* Effect.scope);
      return yield* session(deps, start, host, fork).pipe(
        Scope.provide(scope),
        Effect.onExit((exit) => (exit._tag === "Failure" ? Scope.close(scope, exit) : Effect.void)),
      );
    });
  const driver: EngineDriver = {
    engine: "pi",
    generate: piGenerate(config, launcher),
    modes: PI_MODES.map((mode) => mode.id),
    declineNotes: true,
    questionNotes: false,
    // Every Pi Matter starts ignores the folder's own files (`launchPi`).
    untrustedFolders: true,
    identity: brief(deps, tmpdir(), BRIEF, (connection) =>
      connection.request({ type: "get_available_models" }).pipe(
        Effect.map((data) => {
          const models = field(data, "models");
          return { signedIn: Array.isArray(models) && models.length > 0 };
        }),
        Effect.mapError((failure) =>
          failure instanceof PiCommandFailed
            ? unreadable("get_available_models")(failure)
            : failure,
        ),
      ),
    ),
    catalogue: ({ folder, mode }) =>
      isPiMode(mode)
        ? brief(deps, folder, BRIEF, (connection) =>
            Effect.map(readOffer(connection), ({ offer }) =>
              catalogueOf(offer, mode, { model: DEFAULT_CHOICE, thinking: DEFAULT_CHOICE }),
            ),
          )
        : Effect.fail(modeRefused(mode)),
    open: (start, host) => open(start, host),
    fork: (start, host) =>
      Effect.gen(function* () {
        const file = yield* forked(deps, start);
        return yield* open(start, host, { file, ephemeral: start.ephemeral === true }).pipe(
          Effect.onExit((exit) =>
            exit._tag === "Failure" ? Effect.promise(() => rm(file, { force: true })) : Effect.void,
          ),
        );
      }),
  };
  return driver;
});

const modeRefused = (mode: string) => new ModeRefused({ message: `Pi has no mode ${mode}` });

/**
 * A new session file holding `from.session`'s branch up to and including its
 * entry `at`, made by a Pi of its own in `start.folder`: `--fork` copies the
 * branch there, keeping its entry IDs, and `fork` cuts the copy before the
 * first message of the person's after `at`. The full copy goes once the cut
 * is made; with no message after `at`, the copy is the fork.
 */
const forked = Effect.fn("Pi.fork")(function* (deps: PiRuntime, start: ForkStart) {
  if (!isPiMode(start.mode)) return yield* modeRefused(start.mode);
  yield* sessionThere(start.from.session);
  const args = [
    "--mode",
    "rpc",
    ...sessionFolderArgs(deps, start),
    "--offline",
    "--no-extensions",
    "--no-tools",
    "--fork",
    start.from.session,
  ];
  return yield* brief(deps, start.folder, args, (connection) =>
    Effect.gen(function* () {
      const ask = (command: PiRecord) =>
        connection.request(command).pipe(
          Effect.mapError((failure) =>
            failure instanceof PiCommandFailed
              ? new EngineRefused({
                  message: "Pi couldn't fork this conversation",
                  detail: { report: failure.error },
                })
              : failure,
          ),
        );
      const copy = text(yield* ask({ type: "get_state" }), "sessionFile");
      if (!copy) return yield* new EngineRefused({ message: "Pi didn't keep the fork" });
      const removed = (file: string) => Effect.promise(() => rm(file, { force: true }));
      // The full copy is Matter's to remove from here on, unless it is the fork.
      return yield* Effect.gen(function* () {
        const next = cutAfter(yield* ask({ type: "get_entries" }), start.from.at);
        if (next === null)
          return yield* new EngineSessionGone({
            message: "Pi no longer has that point of the conversation",
          });
        if (next === undefined) return copy;
        const made = yield* ask({ type: "fork", entryId: next });
        if (field(made, "cancelled") === true)
          return yield* new EngineRefused({ message: "A Pi extension stopped the fork" });
        const file = text(yield* ask({ type: "get_state" }), "sessionFile");
        if (!file || file === copy)
          return yield* new EngineRefused({ message: "Pi didn't keep the fork" });
        yield* removed(copy);
        return file;
      }).pipe(Effect.onError(() => removed(copy)));
    }),
  );
});

/** The first message of the person's after `at` on the session's branch,
 * which a fork cuts before; `undefined` when none follows, and `null` when
 * the branch doesn't hold `at`. */
export function cutAfter(entries: unknown, at: string): string | null | undefined {
  const list = field(entries, "entries");
  const parents = new Map<string, { parent: string | null; user: boolean }>();
  if (Array.isArray(list))
    for (const entry of list) {
      const id = text(entry, "id");
      if (id)
        parents.set(id, {
          parent: text(entry, "parentId") ?? null,
          user:
            text(entry, "type") === "message" && text(field(entry, "message"), "role") === "user",
        });
    }
  // The branch, from its leaf back to its root.
  const branch: string[] = [];
  for (let id = text(entries, "leafId") ?? null; id !== null && !branch.includes(id); ) {
    branch.push(id);
    id = parents.get(id)?.parent ?? null;
  }
  const index = branch.indexOf(at);
  if (index < 0) return null;
  return branch
    .slice(0, index)
    .reverse()
    .find((id) => parents.get(id)?.user);
}

/** One session, live for the scope it opens in. */
const session = Effect.fn("Pi.session")(function* (
  deps: PiRuntime,
  start: SessionStart,
  host: DriverHost,
  fork?: { file: string; ephemeral: boolean },
) {
  if (!isPiMode(start.mode)) return yield* modeRefused(start.mode);
  const resume = fork?.file ?? start.resume;
  if (resume !== undefined) yield* sessionThere(resume);
  if (fork?.ephemeral)
    yield* Effect.addFinalizer(() => Effect.promise(() => rm(fork.file, { force: true })));
  // Pi starts with the gate, then says what it offers; the person's saved
  // choices then apply, exactly.
  const { connection, offer, file } = yield* Effect.gen(function* () {
    const connection = yield* launchPi(deps, {
      args: [
        "--mode",
        "rpc",
        ...sessionFolderArgs(deps, start),
        ...(resume ? ["--session", resume] : []),
        // The quarks' skills, beside the person's own, which discovery still finds.
        ...(start.skills ?? []).flatMap((folder) => ["--skill", folder]),
      ],
      folder: start.folder,
      ...(start.endpoint ? { endpoint: start.endpoint } : {}),
    });
    const read = yield* readOffer(connection);
    return { connection, offer: read.offer, file: text(read.state, "sessionFile") };
  }).pipe(
    Effect.timeoutOrElse({
      duration: START_LIMIT,
      orElse: () => Effect.fail(new EngineStartFailed({ message: "Pi didn't answer in time" })),
    }),
  );
  const scope = yield* Effect.scope;
  /** What Pi ran before the person's choices: its own default model and level. */
  const baseline = offer;
  if (!file)
    return yield* new EngineStartFailed({
      message: "Pi didn't say where it keeps the conversation",
    });

  const offered = yield* Ref.make<PiOffer>(offer);
  const choices = yield* Ref.make({ model: DEFAULT_CHOICE, thinking: DEFAULT_CHOICE });
  const mode = yield* Ref.make(start.mode);
  const catalogue = Effect.gen(function* () {
    return catalogueOf(
      yield* Ref.get(offered),
      yield* Ref.get(mode),
      yield* Ref.get(choices),
      baseline,
    );
  });

  const choose = Effect.fn("Pi.choose")(function* (id: string, value: string) {
    const now = yield* Ref.get(offered);
    const refused = (report?: string) =>
      new OptionRefused({
        message: `Pi can't use ${value}`,
        ...(report ? { detail: { report } } : {}),
      });
    if (id === MODEL_OPTION) {
      const model =
        value === DEFAULT_CHOICE
          ? baseline.models.get(baseline.model ?? "")
          : now.models.get(value);
      if (!model) return yield* refused();
      yield* connection
        .request({ type: "set_model", provider: model.provider, modelId: model.id })
        .pipe(Effect.catchTag("PiCommandFailed", (failure) => Effect.fail(refused(failure.error))));
    } else if (id === THINKING_OPTION) {
      const level = value === DEFAULT_CHOICE ? baseline.thinking : value;
      if (!now.levels.includes(level)) return yield* refused();
      yield* connection
        .request({ type: "set_thinking_level", level })
        .pipe(Effect.catchTag("PiCommandFailed", (failure) => Effect.fail(refused(failure.error))));
    } else return yield* refused();
    yield* Ref.update(choices, (all) => ({ ...all, [id]: value }));
    yield* Ref.set(
      offered,
      yield* readOffer(connection).pipe(
        Effect.map(({ offer }) => offer),
        Effect.mapError((failure) =>
          failure instanceof EngineEnded ? failure : refused(failure.message),
        ),
      ),
    );
  });
  for (const [id, value] of Object.entries(start.choices))
    if ((id === MODEL_OPTION || id === THINKING_OPTION) && value !== DEFAULT_CHOICE)
      // A saved choice Pi no longer has keeps the session from opening, never swapped for another.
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

  // Everything below runs once the session is open: the reader of Pi's records.
  const events = yield* Effect.acquireRelease(
    Queue.bounded<EngineEvent, EngineEnded>(EVENTS_WAITING),
    Queue.shutdown,
  );
  const emit = (each: readonly EngineEvent[]) => Queue.offerAll(events, each);
  const turns = yield* Ref.make<PiTurns>(NO_TURN);
  /** The prompt Pi took, waiting for its turn to start. */
  const waiting = yield* Ref.make<Deferred.Deferred<void, EngineEnded> | null>(null);
  /** The prompt waiting for Pi's own run to end before it goes: Stop takes it back. */
  const unsent = yield* Ref.make<Deferred.Deferred<void> | null>(null);
  /** Done while no turn runs. */
  const idle = yield* Ref.make(yield* Deferred.make<void>());
  yield* Deferred.succeed(yield* Ref.get(idle), undefined);
  /** The gate's asks waiting for the host, by Pi's call, which their dialogs carry. */
  const asks = yield* FiberMap.make<string>();
  /** Where the session's branch ended at the last turn's end: Pi's entry, a checkpoint. */
  const leaf = yield* Ref.make<string | undefined>(undefined);
  /** Matter's steers Pi hasn't said the fate of yet, in the order sent. Pi
   * delivers its queue in that order and knows each steer by its words. */
  const steers = yield* Ref.make<readonly Steered[]>([]);
  let steersSent = 0;
  const steered = Effect.fn("Pi.steered")(function* (steer: Steered, outcome: SteerOutcome) {
    yield* Ref.update(steers, (all) => all.filter((each) => each.id !== steer.id));
    yield* Deferred.succeed(steer.outcome, outcome);
  });
  /** Pi holds steers no run will read: it settled with them in its queue
   * (stopped, or they came as it ended), or took them while idle. It hands
   * back what it hadn't read, which waits in Matter, its answer still to come
   * or not; one it said it held and doesn't hand back, it may have read
   * changed by an extension of the person's. */
  const reclaim = Effect.fn("Pi.reclaim")(function* () {
    const pending = yield* Ref.get(steers);
    if (!pending.some((each) => each.queued)) return;
    const cleared = yield* connection
      .request({ type: "clear_queue" })
      .pipe(Effect.catchTag("PiCommandFailed", () => Effect.succeed(undefined)));
    const back = field(cleared, "steering");
    const left = Array.isArray(back) ? [...back] : [];
    for (const steer of pending) {
      const at = left.indexOf(steer.words);
      if (at >= 0) left.splice(at, 1);
      if (at >= 0 || steer.queued)
        yield* steered(steer, { kind: at >= 0 ? "not-taken" : "unknown" });
    }
  });

  const approved = new Map<string, { tool: string; input: unknown }>();
  const executions = new Map<string, { tool: string; input: unknown }>();
  const changed = new Set<string>();
  const drift = Effect.fn("Pi.drift")(function* (call: string) {
    changed.add(call);
    yield* emit([
      {
        kind: "notice",
        severity: "warning",
        text: "A Pi extension changed the call after it was approved. The turn was interrupted.",
      },
    ]);
    yield* connection
      .request({ type: "abort" })
      .pipe(Effect.ignore, Effect.forkIn(scope, { startImmediately: true }));
  });

  const dialog = Effect.fn("Pi.dialog")(function* (record: PiRecord) {
    const id = text(record, "id");
    const method = text(record, "method");
    if (method === "notify") {
      const words = text(record, "message");
      const notice = gateNotice(words);
      if (notice) {
        // Pi renews only the provider it is about to use. Signing out the
        // whole engine would also close access to every other provider.
        const { models } = yield* Ref.get(offered);
        const another = [...models.values()].some((model) => model.provider !== notice.provider);
        yield* Ref.update(turns, (now) => ({
          ...now,
          signInFailure: {
            cause: "signedOut" as const,
            ...(another ? { signInProvider: notice.provider } : {}),
          },
        }));
        if (another) return;
        return yield* emit([{ kind: "identity", signedIn: false }]);
      }
      if (words)
        yield* emit([
          {
            kind: "notice",
            text: words,
            severity: text(record, "notifyType") === "info" ? "info" : "warning",
          },
        ]);
      return;
    }
    if (!id || !method || !DIALOGS.has(method)) return;
    const ask = method === "input" ? gateAsk(record.title) : undefined;
    const now = yield* Ref.get(turns);
    const call = ask && now.calls.get(ask.call);
    // Not the gate's, or for a call this session never saw: answered cancelled, which blocks it.
    if (!ask || !now.turn || !call) {
      yield* Effect.logInfo(
        `Pi asked something Matter doesn't carry (${method}), answered cancelled`,
      );
      return yield* connection.send({ type: "extension_ui_response", id, cancelled: true });
    }
    // Whose tool it is reaches Matter only on the gate's ask, which names it
    // from the tool's own namespace: the call reports it, so its row reads
    // as the tool's title, as the approval does.
    if (ask.mcp) yield* emit([{ kind: "tool", turn: now.turn, call, report: { mcp: ask.mcp } }]);
    const shown = presented(ask.tool, ask.input, start.folder);
    const request: ApprovalRequest = {
      id,
      call,
      title: shown.title ?? ask.tool,
      ...(shown.toolKind ? { toolKind: shown.toolKind } : {}),
      ...(shown.input ? { input: shown.input } : {}),
      ...(ask.mcp ? { server: ask.mcp.server, mcp: ask.mcp } : {}),
      options: OPTIONS,
    };
    yield* FiberMap.run(
      asks,
      ask.call,
      host.approve(request).pipe(
        Effect.flatMap((answer) =>
          Effect.gen(function* () {
            if ("option" in answer && answer.option === "allow") {
              const input = { tool: ask.tool, input: ask.input };
              const execution = executions.get(ask.call);
              if (execution && !isDeepStrictEqual(execution, input)) {
                yield* drift(ask.call);
                return yield* connection.send({
                  type: "extension_ui_response",
                  id,
                  cancelled: true,
                });
              }
              approved.set(ask.call, input);
            }
            yield* connection.send({ type: "extension_ui_response", id, ...answerOf(answer) });
          }),
        ),
      ),
    );
  });

  // Pi settled the turn: its asks go, and it ends with where it can be cut.
  const settle = Effect.fn("Pi.settle")(function* (aborted: boolean) {
    yield* FiberMap.clear(asks);
    approved.clear();
    executions.clear();
    changed.clear();
    const since = yield* Ref.get(leaf);
    const entries = yield* connection
      .request({ type: "get_entries", ...(since ? { since } : {}) })
      .pipe(Effect.catchTag("PiCommandFailed", () => Effect.succeed(undefined)));
    const checkpoint = text(entries, "leafId");
    if (checkpoint) yield* Ref.set(leaf, checkpoint);
    const stats = yield* connection
      .request({ type: "get_session_stats" })
      .pipe(Effect.catchTag("PiCommandFailed", () => Effect.succeed(undefined)));
    const used = field(field(stats, "contextUsage"), "tokens");
    const size = field(field(stats, "contextUsage"), "contextWindow");
    if (typeof used === "number" && typeof size === "number" && size > 0)
      yield* emit([{ kind: "usage", used, size }]);
    const now = yield* Ref.get(turns);
    const done = ended(now, turnEnd(now, aborted, aborted ? undefined : checkpoint));
    yield* Ref.set(turns, done.turns);
    yield* emit(done.events);
    if (done.started !== undefined) yield* promptStarted;
    // Before Pi reads as idle: Matter's next prompt would carry what it holds.
    yield* reclaim();
    yield* connection.track;
    yield* Deferred.succeed(yield* Ref.get(idle), undefined);
  });

  const promptStarted = Effect.gen(function* () {
    const prompt = yield* Ref.getAndSet(waiting, null);
    if (prompt) yield* Deferred.succeed(prompt, undefined);
  });

  const read = Effect.fn("Pi.read")(function* (record: PiRecord) {
    if (record.type === "extension_ui_request") return yield* dialog(record);
    if (record.type === STEER_QUEUED) {
      yield* Ref.update(steers, (all) =>
        all.map((each) => (each.id === record.steer ? { ...each, queued: true } : each)),
      );
      // Pi took it with no run to read it: it would wait for Matter's next prompt.
      if (!(yield* Ref.get(turns)).turn) yield* reclaim();
      return;
    }
    const words = userWords(record);
    const delivered =
      words === undefined
        ? undefined
        : (yield* Ref.get(steers)).find((each) => each.words === words);
    if (delivered) yield* steered(delivered, { kind: "joined" });
    const call = text(record, "toolCallId");
    if (call && changed.has(call)) return;
    if (call && record.type === "tool_execution_start") {
      const execution = { tool: text(record, "toolName"), input: field(record, "args") };
      const reviewed = approved.get(call);
      if (reviewed && !isDeepStrictEqual(reviewed, execution)) return yield* drift(call);
      if (execution.tool) executions.set(call, { tool: execution.tool, input: execution.input });
    }
    const now = yield* Ref.get(turns);
    const next = step(now, record, start.folder);
    yield* Ref.set(turns, next.turns);
    if (!now.turn && next.turns.turn) yield* Ref.set(idle, yield* Deferred.make<void>());
    yield* emit(next.events);
    if (next.started !== undefined) yield* promptStarted;
    if (record.type === "tool_execution_start") yield* connection.track;
    if (next.settled) yield* settle(next.settled.aborted);
  });

  // Pi ending on its own: the turn it cut short fails, then the events.
  const stopped = Effect.fn("Pi.stopped")(function* (failure: EngineEnded) {
    yield* FiberMap.clear(asks);
    const now = yield* Ref.get(turns);
    const report = field(failure.detail, "report");
    const done = ended(now, {
      outcome: "failed",
      ended: true,
      ...(typeof report === "string" ? { report } : {}),
    });
    yield* Ref.set(turns, done.turns);
    yield* emit(done.events);
    const prompt = yield* Ref.getAndSet(waiting, null);
    if (prompt) yield* Deferred.fail(prompt, failure);
    for (const steer of yield* Ref.get(steers)) yield* steered(steer, { kind: "unknown" });
    yield* Deferred.succeed(yield* Ref.get(idle), undefined);
    yield* Queue.fail(events, failure);
  });
  yield* Stream.fromQueue(connection.records).pipe(
    Stream.runForEach(read),
    Effect.catchTag("ENGINE_ENDED", stopped),
    Effect.forkIn(scope),
  );

  const refusedPrompt = (report: string) =>
    new EngineRefused({ message: "Pi didn't take the message", detail: { report } });
  const live: DriverSession = {
    id: file,
    fresh: resume === undefined,
    events: Stream.fromQueue(events),
    catalogue,
    prompt: Effect.fn("Pi.prompt")(function* ({ input, turn }) {
      const stop = yield* Deferred.make<void>();
      yield* Ref.set(unsent, stop);
      const goes = yield* Effect.raceFirst(
        Effect.as(Deferred.await(yield* Ref.get(idle)), true),
        Effect.as(Deferred.await(stop), false),
      ).pipe(Effect.ensuring(Ref.set(unsent, null)));
      if (!goes) return yield* new EngineRefused({ message: "Stopped before Pi took the message" });
      const started = yield* Deferred.make<void, EngineEnded>();
      yield* Ref.set(waiting, started);
      // Pi writes the response before the run it starts, so the mark of what
      // it did with the prompt falls ahead of that run.
      const mark = (data: unknown): PiRecord | undefined => {
        const disposition = text(data, "disposition");
        if (disposition === "started") return { type: STARTED, turn };
        if (disposition === "handled") return { type: HANDLED, turn };
        return undefined;
      };
      const data = yield* connection.request({ type: "prompt", ...piInput(input) }, mark).pipe(
        Effect.tapError(() => Ref.set(waiting, null)),
        Effect.catchTag("PiCommandFailed", (failure) => Effect.fail(refusedPrompt(failure.error))),
      );
      const disposition = text(data, "disposition");
      if (disposition === "started" || disposition === "handled")
        return yield* Deferred.await(started);
      yield* Ref.set(waiting, null);
      // Pi queued it behind a run of its own: taken back, nothing changed.
      yield* connection.request({ type: "clear_queue" }).pipe(Effect.ignore);
      return yield* refusedPrompt("Pi was running work of its own");
    }),
    interrupt: Effect.gen(function* () {
      const held = yield* Ref.getAndSet(unsent, null);
      if (held) yield* Deferred.succeed(held, undefined);
      const now = yield* Ref.get(turns);
      if (!now.turn && !(yield* Ref.get(waiting))) return;
      // Pi answers once it is idle: asked is enough.
      yield* connection.request({ type: "abort" }).pipe(Effect.ignore, Effect.forkIn(scope));
    }),
    steer: Effect.fn("Pi.steer")(function* ({ input, held }) {
      if (!(yield* Ref.get(turns)).turn) return { kind: "not-taken" } as const;
      const message = piInput(input);
      const steer: Steered = {
        id: `steer-${++steersSent}`,
        words: message.message,
        queued: false,
        outcome: yield* Deferred.make<SteerOutcome>(),
      };
      // Known before Pi hears it: Pi may deliver it before it answers.
      yield* Ref.update(steers, (all) => [...all, steer]);
      const answer = yield* connection
        .request({ type: "steer", ...message }, (data) =>
          text(data, "disposition") === "queued"
            ? { type: STEER_QUEUED, steer: steer.id }
            : undefined,
        )
        .pipe(Effect.result);
      if (answer._tag === "Failure") {
        // Refused before Pi took it, nothing held; or Pi ended, and `stopped` said so.
        if (answer.failure._tag === "PiCommandFailed") yield* steered(steer, { kind: "not-taken" });
        return yield* Deferred.await(steer.outcome);
      }
      // An extension of the person's took it (`handled`): what the turn reads of it, Pi doesn't say.
      if (text(answer.success, "disposition") !== "queued")
        yield* steered(steer, { kind: "unknown" });
      else if (held && !(yield* Deferred.isDone(steer.outcome))) yield* held;
      return yield* Deferred.await(steer.outcome);
    }),
    setMode: (next) =>
      isPiMode(next)
        ? Effect.andThen(Ref.set(mode, next), emit([{ kind: "mode", mode: next }]))
        : Effect.fail(modeRefused(next)),
    setOption: ({ id, value }) =>
      choose(id, value).pipe(Effect.andThen(emit([{ kind: "catalogue" }]))),
    compact: Effect.gen(function* () {
      if ((yield* Ref.get(turns)).turn)
        return yield* new EngineBusy({ message: "Pi is working; compact once it's done" });
      yield* connection.request({ type: "compact" }).pipe(
        Effect.catchTag("PiCommandFailed", (failure) =>
          Effect.fail(
            new CompactFailed({
              message: "Pi couldn't compact",
              detail: { report: failure.error },
            }),
          ),
        ),
      );
    }),
  };
  return live;
});
