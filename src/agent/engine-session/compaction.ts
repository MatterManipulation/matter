import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as Ref from "effect/Ref";
import type { Entry, Transcript } from "../../home/transcript.ts";
import { COMPACT_SUGGESTED_TOKENS, type IdleCompactionMode } from "../../sdk/preferences.ts";
import type { EngineEvent } from "../drivers/engine.ts";
import { loggedAccount } from "../engine-failures.ts";
import type { EngineId } from "../engines.ts";
import type { SessionView } from "../view.ts";
import { failure, type SessionError } from "./failures.ts";
import type { Link } from "./link.ts";
import type { SessionState } from "./state.ts";

/** Fire Claude's idle auto-compaction this long before its prompt cache expires,
 * so compaction runs while the cached context is still warm. */
export const IDLE_COMPACT_LEAD_MS = 2 * 60_000;

export interface CompactionPrefs {
  readonly idle: IdleCompactionMode;
  readonly target: number | undefined;
}

export const DEFAULT_COMPACTION_PREFS: CompactionPrefs = {
  idle: "auto",
  target: undefined,
};

type AutoTrigger = "idle" | "auto";
type CompactionEvent = Extract<EngineEvent, { kind: "compaction" }>;

/** Whether a conversation is quiet and ready for background automatic compaction;
 * returns the completed last turn if eligible, or undefined otherwise. */
function eligibleForAutoCompact(
  view: SessionView,
  entries: readonly Entry[],
): Extract<Entry, { kind: "turn" }> | undefined {
  if (
    view.running ||
    view.compacting ||
    view.background ||
    view.blocked ||
    view.helpersWorking ||
    view.planReady ||
    view.transcriptProblem ||
    view.queued.length > 0 ||
    view.approvals.length > 0 ||
    view.questions.length > 0 ||
    (view.helpers?.length ?? 0) > 0
  )
    return undefined;
  const last = entries.findLast((entry) => entry.kind === "turn" || entry.kind === "compaction");
  if (last?.kind !== "turn" || last.outcome !== "completed") return undefined;
  return last;
}

interface Port
  extends Pick<
    SessionState,
    "live" | "view" | "set" | "title" | "scope" | "gate" | "lane" | "updateSession" | "closed"
  > {
  readonly engine: EngineId;
  readonly transcript: Transcript;
  readonly busy: Effect.Effect<boolean>;
  readonly prefs: Effect.Effect<CompactionPrefs>;
  readonly installed: () => boolean;
  /** Whether background idle compaction may wake and compact this conversation
   * (false for ephemeral/side questions and helper subagents). */
  readonly allowIdle: boolean;
  open: Effect.Effect<void, SessionError>;
  /** Silent wake for background idle compaction: returns to `stopped` on failure
   * instead of leaving a visible error banner on an untouched thread. */
  openSilent: Effect.Effect<void, SessionError>;
  drain(): Effect.Effect<void, SessionError>;
  takeUp(): Effect.Effect<boolean, SessionError>;
  log(text: string): void;
}

export const makeSessionCompaction = Effect.fn("SessionCompaction.make")(function* (port: Port) {
  /** Trigger of an in-flight automatic compaction (`idle` or `auto`) and a
   * latch resolved once the driver's terminal compaction event (`done` or
   * `failed`) has been processed by `filterEvent`. */
  const activeAuto = yield* Ref.make<
    | {
        readonly trigger: AutoTrigger;
        readonly terminal: Deferred.Deferred<void>;
        sawRunning: boolean;
      }
    | undefined
  >(undefined);
  /** The last turn ID we already ran or attempted automatic compaction for, so
   * a failure or unchanged context never retries in a loop. */
  const attemptedTurn = yield* Ref.make<string | undefined>(undefined);
  /** Clock timestamp when the most recent eligible turn finished in this session,
   * so post-turn target compaction only runs while the cache is warm. */
  const lastTurnEnded = yield* Ref.make<{ id: string; at: number } | undefined>(undefined);
  /** Scoped handle owning the scheduled Claude idle auto-compact timer. */
  const idleHandle = yield* FiberHandle.make();
  /** Scoped handle owning an in-flight automatic compaction run. */
  const autoRun = yield* FiberHandle.make();
  /** What the current `idleHandle` is waiting for, so redundant `sync` calls
   * don't cancel and restart the same timer. */
  const scheduled = yield* Ref.make<{ turnId: string; fireAt: number } | undefined>(undefined);

  const clearIdle = Effect.gen(function* () {
    yield* Ref.set(scheduled, undefined);
    yield* FiberHandle.clear(idleHandle);
  });

  /** Cancels any scheduled or in-flight automatic compaction (e.g. on Stop)
   * so queued or subsequent user sends are never wedged behind it. */
  const cancelAuto = Effect.gen(function* () {
    yield* clearIdle;
    yield* FiberHandle.clear(autoRun);
  });

  /** Filters engine compaction events while an automatic compaction is running:
   * - Suppresses persisted `running` and `failed` rows (live progress is shown
   *   via ephemeral `view.compacting`, and failures log silently).
   * - Stamps `done` with `idle` or `auto` so the divider explains why it ran. */
  const filterEvent = Effect.fn("SessionCompaction.filterEvent")(function* (
    event: CompactionEvent,
  ): Effect.fn.Return<CompactionEvent | undefined> {
    const auto = yield* Ref.get(activeAuto);
    if (auto === undefined) return event;
    if (event.state === "running") {
      auto.sawRunning = true;
      return undefined;
    }
    yield* Ref.set(activeAuto, undefined);
    yield* Deferred.succeed(auto.terminal, undefined);
    if (event.state === "failed") return undefined;
    return { ...event, trigger: auto.trigger };
  });

  /** Runs an automatic compaction (`idle` or post-turn `auto`), updating
   * ephemeral `view.compacting` while running and draining queued messages once
   * finished. Failures log silently without adding an error row to the chat. */
  const runAuto = Effect.fn("SessionCompaction.runAuto")(function* (
    trigger: AutoTrigger,
    turnId: string,
  ) {
    if (yield* port.closed) return;
    const already = yield* Ref.get(activeAuto);
    if (already !== undefined) return;
    const terminal = yield* Deferred.make<void>();
    const active = { trigger, terminal, sawRunning: false };
    yield* Ref.set(attemptedTurn, turnId);
    yield* Ref.set(activeAuto, active);
    yield* port.set({ compacting: true });
    yield* Effect.gen(function* () {
      if (trigger === "idle") {
        const currentView = yield* port.view;
        if (currentView.connection.state === "stopped") {
          if (!port.installed()) return;
          yield* port.openSilent;
        }
      }
      const started = yield* port.lane(
        Effect.gen(function* () {
          const live = yield* port.live;
          const currentView = yield* port.view;
          if (!live || currentView.connection.state !== "ready") return undefined;
          // Never compact a fresh empty session that hasn't run a turn yet
          // (e.g. if Claude refused resume and opened a fresh session).
          if (!live.resumable) return undefined;
          if (yield* port.busy) return undefined;
          // Re-check preferences, usage, and every guard after waking/acquiring
          // the lane (the person may have changed settings or sent a message).
          const latestPrefs = yield* port.prefs;
          const latestView: SessionView = { ...currentView, compacting: undefined };
          const eligible = eligibleForAutoCompact(latestView, port.transcript.list());
          if (!eligible || eligible.id !== turnId) return undefined;
          if (trigger === "idle") {
            if (!port.allowIdle || latestPrefs.idle !== "auto") return undefined;
            if ((currentView.usage?.used ?? 0) < COMPACT_SUGGESTED_TOKENS) return undefined;
            const now = yield* Clock.currentTimeMillis;
            if (currentView.cacheExpiresAt !== undefined && now >= currentView.cacheExpiresAt)
              return undefined;
          } else {
            if (
              latestPrefs.target === undefined ||
              (currentView.usage?.used ?? 0) < latestPrefs.target
            )
              return undefined;
          }
          if (!(yield* port.takeUp())) return undefined;
          return {
            link: live.link,
            fiber: yield* live.session.compact.pipe(Effect.forkIn(live.link.scope)),
          };
        }),
      );
      if (!started) return;
      const outcome = yield* Fiber.await(started.fiber).pipe(
        Effect.timeoutOption(Duration.minutes(2)),
        Effect.onInterrupt(() => Fiber.interrupt(started.fiber)),
      );
      if (outcome._tag === "None") {
        yield* Fiber.interrupt(started.fiber);
        port.log(`${trigger} auto-compaction timed out`);
        return;
      }
      const exit = outcome.value;
      // Let queued session events (done/failed) pass through `filterEvent`
      // before `ensuring` clears `activeAuto`.
      yield* Effect.yieldNow;
      yield* port.lane(Effect.void);
      const stillPending = (yield* Ref.get(activeAuto))?.terminal === terminal;
      if (stillPending && !started.link.ended && (Exit.isSuccess(exit) || active.sawRunning))
        yield* Deferred.await(terminal).pipe(Effect.timeoutOption(Duration.seconds(5)));
      if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() =>
          port.log(`${trigger} auto-compaction didn't finish: ${loggedAccount(error)}`),
        ),
      ),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Ref.set(activeAuto, undefined);
          yield* port.set({ compacting: undefined });
          yield* port.drain().pipe(
            Effect.catchCause((cause) => Effect.logWarning(cause)),
            Effect.forkIn(port.scope),
          );
        }),
      ),
    );
  });

  /** Evaluates both automatic compaction triggers against current state and
   * preferences:
   * 1. Non-Claude engines with a per-engine `target` set: compacts only right
   *    after a completed turn crosses `target` while the cache is hot (never
   *    when lowering a target on an old cold thread).
   * 2. Claude with `idle === "auto"`: schedules idle compaction 2 minutes
   *    before exact `cacheExpiresAt` when context is ≥ 200K. */
  const sync = Effect.fn("SessionCompaction.sync")(function* (reason?: "turn") {
    if (yield* port.closed) return yield* clearIdle;
    if ((yield* Ref.get(activeAuto)) !== undefined) return;
    const prefs = yield* port.prefs;
    const currentView = yield* port.view;
    const entries = port.transcript.list();
    const eligible = eligibleForAutoCompact(currentView, entries);
    const attempted = yield* Ref.get(attemptedTurn);
    const now = yield* Clock.currentTimeMillis;
    if (reason === "turn" && eligible !== undefined)
      yield* Ref.set(lastTurnEnded, { id: eligible.id, at: now });
    const ended = yield* Ref.get(lastTurnEnded);
    const turnFresh =
      eligible !== undefined &&
      ended !== undefined &&
      ended.id === eligible.id &&
      now - ended.at < 60_000;

    // 1. Per-engine auto-compact target for engines without native autoCompactWindow.
    if (
      turnFresh &&
      port.engine !== "claude" &&
      prefs.target !== undefined &&
      currentView.usage !== undefined &&
      currentView.usage.used >= prefs.target &&
      currentView.connection.state === "ready" &&
      eligible !== undefined &&
      eligible.id !== attempted
    ) {
      yield* clearIdle;
      yield* FiberHandle.run(autoRun, runAuto("auto", eligible.id), { onlyIfMissing: true });
      return;
    }

    // 2. Idle auto-compact (Claude only, before exact prompt-cache expiry).
    if (
      !port.allowIdle ||
      port.engine !== "claude" ||
      prefs.idle !== "auto" ||
      eligible === undefined ||
      eligible.id === attempted ||
      currentView.usage === undefined ||
      currentView.usage.used < COMPACT_SUGGESTED_TOKENS ||
      currentView.cacheExpiresAt === undefined ||
      (currentView.connection.state !== "ready" && currentView.connection.state !== "stopped")
    ) {
      return yield* clearIdle;
    }

    const expiresAt = currentView.cacheExpiresAt;
    if (now >= expiresAt) return yield* clearIdle;

    const fireAt = expiresAt - IDLE_COMPACT_LEAD_MS;
    const current = yield* Ref.get(scheduled);
    if (current?.turnId === eligible.id && current.fireAt === fireAt) return;

    const waitMs = Math.max(0, fireAt - now);
    const turnId = eligible.id;
    yield* Ref.set(scheduled, { turnId, fireAt });
    yield* FiberHandle.run(
      idleHandle,
      Effect.sleep(waitMs).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            yield* Ref.set(scheduled, undefined);
            yield* FiberHandle.run(autoRun, runAuto("idle", turnId), { onlyIfMissing: true });
          }),
        ),
        Effect.catchCause((cause) => Effect.logWarning("Idle compaction timer failed", cause)),
      ),
    );
  });

  /** New chat from a summary: the fork's session compacts before it takes any
   * message, then goes on to what waits; one that couldn't stays held, its
   * connection failed and saying so, until a reconnect tries again. */
  const summarizeFirst = Effect.fn("SessionCompaction.summarizeFirst")(function* (link: Link) {
    yield* Effect.gen(function* () {
      const compacted = yield* port.lane(
        Effect.gen(function* () {
          const live = yield* port.live;
          if (live?.link !== link) return yield* Effect.interrupt;
          return yield* live.session.compact.pipe(Effect.forkIn(link.scope));
        }),
      );
      yield* Fiber.join(compacted);
      // Compacted, the fork is a session of its own to take up again.
      yield* port.lane(
        Effect.gen(function* () {
          const live = yield* port.live;
          if (live?.link !== link) return yield* Effect.interrupt;
          yield* port.updateSession((file) => ({
            ...file,
            origin: { kind: "resume", session: live.id },
            seen: file.seen ?? null,
          }));
          live.resumable = true;
          yield* port.gate(live, () => ({ state: "ready" }));
        }),
      );
      yield* port.drain().pipe(
        Effect.catchCause((cause) => Effect.logWarning(cause)),
        Effect.forkIn(port.scope),
      );
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          const live = yield* port.live;
          if (live?.link !== link) return;
          port.log(`a fork didn't compact first: ${loggedAccount(error)}`);
          yield* port.gate(live, () => ({
            state: "failed",
            problem: {
              code: "FORK_NOT_SUMMARIZED",
              message: `${port.title} couldn't summarize the conversation it forked`,
              guidance: "Restart the agent to try again.",
            },
          }));
        }),
      ),
    );
  });

  /** Compacts the conversation's context now, between turns, waking an
   * engine at rest; the compaction line reports how it went. */
  const compact = Effect.fn("SessionCompaction.compact")(function* () {
    yield* clearIdle;
    yield* port.open;
    // Begun in the lane, but not waited for there: its events go through it.
    const compacted = yield* port.lane(
      Effect.gen(function* () {
        const live = yield* port.live;
        if (!live || (yield* port.view).connection.state !== "ready")
          return yield* failure("AGENT_NOT_READY", "The agent isn't connected.", {
            guidance: "Compact once it is.",
          });
        if ((yield* port.busy) || (yield* Ref.get(activeAuto)) !== undefined)
          return yield* failure("AGENT_BUSY", "The context can be compacted between turns.", {
            guidance: "Wait for the turn to end, then compact.",
          });
        if (!(yield* port.takeUp()))
          return yield* failure("TRANSCRIPT_WRITE_FAILED", "The change couldn't be saved yet.", {
            guidance: "Try again once the conversation can be written.",
          });
        // The scoped fiber starts in the lane; join happens outside it so events can settle.
        return yield* live.session.compact.pipe(Effect.forkIn(live.link.scope));
      }),
    );
    yield* Fiber.join(compacted);
  });

  return { summarizeFirst, compact, cancelAuto, filterEvent, sync };
});
