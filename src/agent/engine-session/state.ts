import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SynchronizedRef from "effect/SynchronizedRef";
import { validateSession } from "../../home/agent-sessions.ts";
import { MISSED_MS } from "../../home/schedules.ts";
import type { Entry } from "../../home/transcript.ts";
import { SEND_NOW_MAX } from "../../sdk/agent-controls.ts";
import { agentStandingOf } from "../../sdk/agent-state.ts";
import type { UnreadCatchUp } from "../catch-up.ts";
import type { SessionDeps, SessionFile } from "../engine-session.ts";
import { ENGINE_CHOICES, engineSpec } from "../engines.ts";
import { publicState } from "../public-agent.ts";
import { stoppingOf, waitingNow, workingOf } from "../turns/state.ts";
import { idle, type Standing } from "../turns.ts";
import type { ConversationActivity, SessionView } from "../view.ts";
import type { Live } from "./connection.ts";
import type { SessionError } from "./failures.ts";

type ConnectionView = SessionView["connection"];
/** Why a session with no start rests, as the person reads it. */
export type Rest = Exclude<ConnectionView, { state: "connecting" | "ready" }>;
/** Whether a live start takes work: its saved choices are on their way, it
 * compacts before its first message, it does, or it waits for the person: a
 * choice it won't take, or a summary it couldn't make. `summarize`: a fork
 * with a summary still owes it, through a choice it waits for too. */
export type Gate =
  | { readonly state: "applying"; readonly summarize: boolean }
  | { readonly state: "summarizing" }
  | { readonly state: "ready" }
  | (Extract<ConnectionView, { state: "needsChoice" }> & { readonly summarize: boolean })
  | Extract<ConnectionView, { state: "failed" }>;
const owesSummary = (now: Gate) =>
  (now.state === "applying" || now.state === "needsChoice") && now.summarize;
/** It waits for the person to choose `option`, still owing its summary if it did. */
export const choosing =
  (option: string, saved: string) =>
  (now: Gate): Gate => ({ state: "needsChoice", option, saved, summarize: owesSummary(now) });
/** Its saved choices are on the engine: a fork that owes its summary compacts next. */
export const applied = (now: Gate): Gate =>
  owesSummary(now) ? { state: "summarizing" } : { state: "ready" };
/** How the connection stands. A start is numbered (`start`) and its own
 * sequence is `fiber`, which a restart or a close interrupts; a closed
 * session holds no start. */
export type ConnectionState =
  | { readonly kind: "idle"; readonly view: Rest }
  | {
      readonly kind: "opening";
      readonly start: number;
      readonly fiber: Fiber.Fiber<void, SessionError>;
    }
  | {
      readonly kind: "live";
      readonly start: number;
      readonly fiber: Fiber.Fiber<void, SessionError>;
      readonly live: Live;
      readonly gate: Gate;
    }
  | { readonly kind: "closed"; readonly sealed: boolean };

/** The connection as the window shows it. */
function connectionView(now: ConnectionState): ConnectionView {
  switch (now.kind) {
    case "idle":
      return now.view;
    case "opening":
      return { state: "connecting" };
    case "closed":
      return { state: "stopped" };
    case "live":
      switch (now.gate.state) {
        case "applying":
          return { state: "connecting" };
        case "summarizing":
          return { state: "ready" };
        case "needsChoice": {
          const { summarize: _summarize, ...shown } = now.gate;
          return shown;
        }
        default:
          return now.gate;
      }
  }
}

export const makeSessionState = Effect.fn("EngineSession.state")(function* (deps: SessionDeps) {
  const scope = yield* Scope.fork(yield* Effect.scope);
  const connection = yield* SynchronizedRef.make<ConnectionState>({
    kind: "idle",
    view: { state: "stopped" },
  });
  const hasTasks = deps.tasksWorking?.current ?? Effect.succeed(false);
  const initialTasks = yield* hasTasks;
  const initialAt = initialTasks ? yield* Clock.currentTimeMillis : undefined;
  const state = yield* SubscriptionRef.make<
    Omit<SessionView, Derived> & {
      since?: number;
      engineBackground?: true;
    }
  >({
    engine: deps.engine,
    folder: deps.cwd,
    auth: { state: "unknown" },
    options: [],
    queued: [],
    approvals: [],
    questions: [],
    commands: [],
    ...(deps.readOnly ? { readOnly: true as const } : {}),
    ...(initialAt === undefined ? {} : { since: initialAt }),
  });
  /** The conversation's one order: every change runs after every change
   * asked before it (the engine's events and answers, every message,
   * choices, Stop, the connection's start and end, the session file's
   * writes), so none interleaves with another and no late step undoes an
   * earlier one. A task in it never waits on another
   * task in it: what runs inside calls the work directly. */
  const lane = yield* Semaphore.make(1);
  /** What the session missed of the conversation and hasn't read yet, from
   * the session file's `seen` when it loads and again at each connect: it
   * goes before its next prompt that isn't a command, and until then `seen`
   * doesn't move past it. */
  const unread = yield* Ref.make<UnreadCatchUp | undefined>(undefined);
  /** The digest of the instructions the session was last told: the session file's `told`. */
  const told = yield* Ref.make<string | undefined>(undefined);
  /** The session started new on this connection, so it heard `announced` as it is. */
  const heardAnnounced = yield* Ref.make(false);
  /** Matter's tools don't reach this conversation, as a connection's watcher
   * last said: kept through a replacement until one says they do, and
   * written by watchers alone (`matter-tools.ts`). */
  const toolsLost = yield* Ref.make(false);
  /** The native sessions told they were lost, and not yet told they are back (`toolsNews`). */
  const heardTools = yield* Ref.make<ReadonlySet<string>>(new Set());
  /** The turn's standing (`Turns`), which the view's turn fields read. */
  const standing = yield* Ref.make<Standing>(idle);
  /** The turn a usage limit ended, while its recovery (`afterLimit`) holds
   * what waits: none of it goes to the engine on its own until the fallback
   * or the continuation at the reset goes first, the person sends it now, or
   * the recovery finds nothing to wait for. A hold never outlives the reset
   * its turn's end gives, whatever became of the continuation. Kept in
   * memory: a restart lets what waits go. */
  const limitHold = yield* Ref.make<string | undefined>(undefined);
  /** The turn `limitHold` names, while it is still the conversation's last
   * turn, with when its limit resets, where its end says: once another ran,
   * nothing is held. */
  const heldBy = Effect.gen(function* () {
    const turn = yield* Ref.get(limitHold);
    if (turn === undefined) return undefined;
    const last = deps.transcript.list().findLast((entry) => entry.kind === "turn");
    if (last?.kind !== "turn" || last.id !== turn) return undefined;
    const cause = last.outcome === "failed" ? last.cause : undefined;
    return { turn, resetsAt: cause?.kind === "usageLimit" ? cause.resetsAt : undefined };
  });
  /** When what turn `turn`'s limit holds goes by itself, if its end gave a
   * reset: once its continuation can no longer go (`MISSED_MS` past the
   * reset), so one due at the reset still goes first. */
  const heldUntil = (turn: string) =>
    Effect.map(heldBy, (held) =>
      held?.turn === turn && held.resetsAt !== undefined ? held.resetsAt + MISSED_MS : undefined,
    );
  /** The turn holding what waits, until then. */
  const limitHolding = Effect.gen(function* () {
    const held = yield* heldBy;
    if (!held) return undefined;
    const until = yield* heldUntil(held.turn);
    return until !== undefined && until <= (yield* Clock.currentTimeMillis) ? undefined : held.turn;
  });
  /** Whether what waits is held by turn `turn`'s limit (any turn's, with
   * none named), its reset passed or not: it is let go, and the window hears. */
  const letGoLimit = (turn?: string) =>
    Effect.gen(function* () {
      const held = (yield* heldBy)?.turn;
      if (held === undefined || (turn !== undefined && held !== turn)) return false;
      yield* Ref.set(limitHold, undefined);
      deps.changed();
      return true;
    });
  /** Turn `turn`'s usage limit holds what waits until its recovery decides. */
  const holdForLimit = (turn: string) =>
    Ref.set(limitHold, turn).pipe(Effect.tap(Effect.sync(deps.changed)));
  /** The turn whose cut-off holds queued messages until auto-continue decides
   * or the person presses Continue (or sends a new message). */
  const cutOffHold = yield* Ref.make<string | undefined>(undefined);
  const cutOffHolding = Effect.gen(function* () {
    const turn = yield* Ref.get(cutOffHold);
    if (turn === undefined) return undefined;
    const last = deps.transcript.list().findLast((entry) => entry.kind === "turn");
    return last?.kind === "turn" && last.id === turn ? turn : undefined;
  });
  const holdForCutOff = (turn: string) =>
    Ref.set(cutOffHold, turn).pipe(Effect.tap(Effect.sync(deps.changed)));
  const letGoCutOff = (turn?: string) =>
    Effect.gen(function* () {
      const held = yield* Ref.get(cutOffHold);
      if (held === undefined || (turn !== undefined && held !== turn)) return false;
      yield* Ref.set(cutOffHold, undefined);
      deps.changed();
      return true;
    });
  /** One-shot cut-off note prepended to the next prompt sent when queued
   * messages resume after an interrupted turn. */
  const cutOffNote = yield* Ref.make<string | undefined>(undefined);
  const live = SynchronizedRef.get(connection).pipe(
    Effect.map((now) => (now.kind === "live" ? now.live : undefined)),
  );
  /** A live start takes work. */
  const ready = SynchronizedRef.get(connection).pipe(
    Effect.map((now) => now.kind === "live" && now.gate.state === "ready"),
  );
  const closed = SynchronizedRef.get(connection).pipe(Effect.map((now) => now.kind === "closed"));
  const sealed = SynchronizedRef.get(connection).pipe(
    Effect.map((now) => now.kind === "closed" && now.sealed),
  );
  const view: Effect.Effect<SessionView> = Effect.gen(function* () {
    const { since, engineBackground, ...now } = yield* SubscriptionRef.get(state);
    const turn = yield* Ref.get(standing);
    const connectionNow = yield* SynchronizedRef.get(connection);
    const shownConnection = connectionView(connectionNow);
    const open = connectionNow.kind !== "closed";
    const entries = deps.transcript.list();
    const work = workingOf(turn);
    const running = turn.turn._tag !== "None";
    const background = Boolean(engineBackground || (yield* hasTasks));
    const blocked = running
      ? work !== undefined && (work.helperWait || awaitsSubagents(entries, work.waits))
      : outlivesItsTurn(entries);
    const cutOffHeld = !running && now.queued.length > 0 ? yield* cutOffHolding : undefined;
    const facts = {
      running,
      ...(background ? { background: true as const } : {}),
      ...(stoppingOf(turn) ? { stopping: true as const } : {}),
      ...(work?.retrying ? { retrying: work.retrying } : {}),
      ...(work?.helperWait ? { helperWait: true as const } : {}),
      ...(cutOffHeld ? { cutOffHeld } : {}),
      // Held by a usage limit, what waits is what Send now sends, whoever wrote it.
      sendNow:
        !running && (yield* limitHolding) !== undefined
          ? now.queued.map((entry) => entry.id).slice(0, SEND_NOW_MAX)
          : waitingNow(turn, SEND_NOW_MAX),
      ...(blocked ? { blocked: true as const } : {}),
      ...(!running &&
      entries.findLast((entry) => entry.kind === "proposal")?.state === "open" &&
      !now.queued.length
        ? { planReady: true as const }
        : {}),
    };
    const shown: SessionView = {
      ...now,
      ...facts,
      ...((yield* Ref.get(toolsLost))
        ? {
            toolsLost: true as const,
            // A connection that took the line over, or is being made, hasn't said yet.
            ...((connectionNow.kind === "live" && !connectionNow.live.toolsAnswered) ||
            shownConnection.state === "connecting"
              ? { toolsReconnecting: true as const }
              : {}),
          }
        : {}),
      engines: ENGINE_CHOICES,
      connection: shownConnection,
    };
    const activity = open ? activityOf(shown, entries, since) : undefined;
    return activity ? { ...shown, activity } : shown;
  });
  /** The one writer of how the connection stands: `change` answers a value
   * and the next state, and the window hears of it, whatever changed. */
  const moveConnection = <A, E>(
    change: (now: ConnectionState) => Effect.Effect<readonly [A, ConnectionState], E>,
  ) => SynchronizedRef.modifyEffect(connection, change).pipe(Effect.tap(Effect.sync(deps.changed)));
  /** The same, for a change that needs nothing done. */
  const move = (change: (now: ConnectionState) => ConnectionState) =>
    moveConnection((now) => Effect.succeed([undefined, change(now)] as const));
  /** At rest, it shows why. */
  const rest = (view: Rest) => move((now) => (now.kind === "idle" ? { kind: "idle", view } : now));
  /** The live start `live`'s gate, as its choices or its summary moved it. */
  const gate = (live: Live, gate: (now: Gate) => Gate) =>
    move((now) =>
      now.kind === "live" && now.live === live ? { ...now, gate: gate(now.gate) } : now,
    );
  const set = Effect.fn("EngineSession.set")(function* (
    rest: Partial<Omit<SessionView, Derived> & { engineBackground?: true }>,
  ) {
    const at = yield* Clock.currentTimeMillis;
    const running = (yield* Ref.get(standing)).turn._tag !== "None";
    const tasks = yield* hasTasks;
    yield* SubscriptionRef.update(state, (view) => {
      const merged = { ...view, ...rest };
      const next = since(merged, running, Boolean(merged.engineBackground || tasks), at);
      if ("transcriptProblem" in rest && rest.transcriptProblem === undefined)
        delete next.transcriptProblem;
      return next;
    });
    deps.changed();
    // Its mode, or the one it waits to take, bounds its helpers: they follow now.
    if ("mode" in rest && deps.helpers) yield* deps.helpers.boundMoved();
  });
  /** The turn's standing moved: the window hears, and when work began is kept. */
  const turned = Effect.fn("EngineSession.turned")(function* (now: Standing) {
    const at = yield* Clock.currentTimeMillis;
    const tasks = yield* hasTasks;
    yield* SubscriptionRef.update(state, (view) =>
      since(view, now.turn._tag !== "None", Boolean(view.engineBackground || tasks), at),
    );
    deps.changed();
  });
  if (deps.tasksWorking) {
    let was = initialTasks;
    yield* deps.tasksWorking.changes.pipe(
      Stream.runForEach((now) => {
        if (now === was) return Effect.void;
        was = now;
        return set({});
      }),
      Effect.forkIn(scope),
    );
  }
  /** Changes the session file in its own turn of the file's lane, so every
   * change (a model and a mode, say, or a choice saved from outside) keeps,
   * and answers it as it then is. Once sealed, it only reads. */
  const updateSession = Effect.fn("EngineSession.updateSession")(function* (
    change: (file: SessionFile) => SessionFile,
  ) {
    const writes = !(yield* sealed);
    return yield* deps.changeSession((now) => {
      const next = writes ? change(now) : now;
      return next === now ? now : validateSession(next);
    });
  });
  /** The mode the person chose for this conversation: the one saved; with
   * none, a read-only agent's read-only mode, never more, and any other
   * agent's for how the person chose agents work, none before they choose.
   * Decided here alone: what a session opens in, what a change of access
   * applies, and the most an engine's own report may reach. */
  const chosenMode = (saved: SessionFile): string | undefined =>
    saved.mode ?? (deps.readOnly ? engineSpec(deps.engine).readOnlyMode : deps.startMode());
  /** The person's mode now (`chosenMode`), as their session file says as it
   * is read, in its own turn of the file's lane; `unread` when it can't be
   * read, which allows nothing for them, as permissions that can't be read do. */
  const personsMode: Effect.Effect<{ readonly mode: string | undefined } | "unread"> =
    updateSession((file) => file).pipe(
      Effect.map((file) => ({ mode: chosenMode(file) })),
      Effect.catch(() => Effect.succeed("unread" as const)),
    );
  const spawn = <A, E>(work: Effect.Effect<A, E>) =>
    work.pipe(
      Effect.catchCause((cause) => Effect.logWarning("Session background work failed", cause)),
      Effect.forkIn(scope, { startImmediately: true }),
      Effect.asVoid,
    );
  return {
    deps,
    scope,
    connectionNow: SynchronizedRef.get(connection),
    moveConnection,
    move,
    lane: <A, E>(work: Effect.Effect<A, E>) => lane.withPermit(work),
    unread,
    told,
    heardAnnounced,
    heardTools,
    toolsLost,
    standing,
    limitHolding,
    heldUntil,
    holdForLimit,
    letGoLimit,
    cutOffHolding,
    holdForCutOff,
    letGoCutOff,
    cutOffNote,
    turned,
    live,
    ready,
    closed,
    sealed,
    view,
    rest,
    gate,
    set,
    updateSession,
    chosenMode,
    personsMode,
    spawn,
    title: engineSpec(deps.engine).title,
  };
});
export type SessionState = Effect.Success<ReturnType<typeof makeSessionState>>;

/** The view's fields computed as it is read, never stored; the turn's
 * (`Turned`) from its standing. */
type Derived =
  | "connection"
  | "activity"
  | "background"
  | "toolsLost"
  | "toolsReconnecting"
  | "cutOffHeld"
  | "planReady"
  | Turned;
type Turned = "running" | "stopping" | "retrying" | "helperWait" | "sendNow" | "blocked";

/** When the session first knew it was working, as a turn runs (from its
 * dispatch) or work it started runs in the background: stopping or streaming
 * never resets it, and the page does not estimate when a turn began. */
const since = <View extends { since?: number }>(
  view: View,
  running: boolean,
  background: boolean,
  at: number,
): View => ({ ...view, since: running || background ? (view.since ?? at) : undefined });

/** Whether the running turn's calls under way are all its engine's own
 * subagents: it waits on them and does nothing of its own meanwhile. */
function awaitsSubagents(entries: readonly Entry[], waits: ReadonlySet<string>): boolean {
  let calls = 0;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry === undefined || entry.kind === "start") break;
    if (entry.kind !== "tool" || entry.parent !== undefined) continue;
    if (entry.status !== "pending" && entry.status !== "in_progress") continue;
    if (waits.has(entry.id)) {
      calls++;
      continue;
    }
    if (entry.subagent?.state !== "running" || entry.subagent.helper !== undefined) return false;
    calls++;
  }
  return calls > 0;
}

/** What the mark's menu shows of an open conversation, by how it stands, from
 * when: what waits on the person since the first was asked; work since it
 * began, a wait on its helpers alone since its turn ended; a turn that failed
 * since its end. Standings without a time Matter knows show nothing there. */
function activityOf(
  view: SessionView,
  entries: readonly Entry[],
  since: number | undefined,
): ConversationActivity | undefined {
  const standing = agentStandingOf(publicState(view, false));
  const asked = [view, ...(view.helpers ?? [])].flatMap(({ approvals, questions }) => [
    ...approvals,
    ...questions,
  ]);
  const last = entries.findLast((entry) => entry.kind === "start" || entry.kind === "turn");
  if ((standing === "approval" || standing === "input") && asked.length)
    return { state: standing, since: Math.min(...asked.map((ask) => ask.askedAt)) };
  const atWork = standing === "working" || standing === "connecting" || standing === "waiting";
  // What it can't go on for itself, as its tools lost, ends no work it started.
  if (atWork || view.running || view.helpersWorking || view.background || view.blocked) {
    const from = since ?? (last?.kind === "turn" ? last.at : undefined);
    const state = atWork ? standing : view.running ? "working" : "waiting";
    return from === undefined ? undefined : { state, since: from };
  }
  if (standing === undefined && last?.kind === "turn" && last.outcome === "failed")
    return { state: "failed", since: last.at };
  return undefined;
}

/** Whether its latest turn left one of its engine's own subagents running:
 * only that turn's, so a record older turns left open never reads Waiting. */
function outlivesItsTurn(entries: readonly Entry[]): boolean {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry === undefined || entry.kind === "start") return false;
    if (
      entry.kind === "tool" &&
      entry.subagent?.state === "running" &&
      entry.subagent.helper === undefined
    )
      return true;
  }
  return false;
}
