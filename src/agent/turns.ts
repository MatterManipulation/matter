import * as Ref from "effect/Ref";
import type { CutOffKind } from "../sdk/cut-off.ts";
import { makeTurnRecords } from "./turns/records.ts";
import {
  begun,
  engaged,
  makeTurnState,
  type Running,
  reading,
  runningOf,
  type Sending,
  type Standing,
  sending,
  sendingOf,
  speakerOf,
  stopped,
  stoppingOf,
  type TurnEnded,
  type TurnPort,
  type TurnSink,
  type Working,
  withSending,
  withSteer,
  withWork,
} from "./turns/state.ts";
import { makeTurnSteering } from "./turns/steering.ts";

export type { HelperRow } from "./turns/records.ts";
export type { PromptSend, Standing, TurnCheckpoint, TurnPort } from "./turns/state.ts";
export { idle, queuedEntry } from "./turns/state.ts";

import { randomUUID } from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";
import type { Delivery, QueuedEntry, TurnEntry } from "../home/transcript.ts";
import type { AgentFailure } from "../sdk/agent-entries.ts";
import { isCommand } from "./commands.ts";
import type { CallFailure, TurnEnd } from "./drivers/engine.ts";
import { turnFailure } from "./engine-failures.ts";
import { type EngineId, engineSpec } from "./engines.ts";
import { fromPerson } from "./view.ts";

/** How long Stop waits for a cancelled turn to settle before its engine is
 * started again: the one rule for a Stop that gets no answer, whoever asked
 * and whether or not anyone watches. */
export const STOP_SETTLE_MS = 5_000;

/**
 * The one owner of an engine's turns. Matter's message is written before it
 * is sent, and its turn, like every turn the engine runs, whoever started
 * it, starts and ends as the engine reports (`turn-started`, `turn-ended`):
 * its start is written as a `start` record, and its end exactly once,
 * whichever of its end, Stop, a failure or the session's end comes first.
 * Nothing else changes a turn's state.
 *
 * Its owner calls it in the conversation's one order, which the engine's
 * events, its answers, Stop and the session's end all keep, so no late step
 * undoes an earlier one; what it learns later (a steer's outcome, a prompt
 * refused) goes back into that order through its owner the session lane.
 */
export function makeTurns(
  sink: TurnSink,
  standing: Ref.Ref<Standing>,
  sessionId: Effect.Effect<string>,
  engine: EngineId,
  scope: Scope.Scope,
  enqueue: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, E>,
) {
  const state = makeTurnState(standing);
  const now = Ref.get(standing);
  /** The one writer of the turn's standing: the window hears of each change. */
  const move = (change: (now: Standing) => Standing) =>
    Ref.modify(standing, (now) => {
      const next = change(now);
      return [next === now ? undefined : next, next] as const;
    }).pipe(Effect.flatMap((next) => (next ? sink.moved(next) : Effect.void)));
  const steering = makeTurnSteering(state, sink, scope, enqueue, move, {
    get running() {
      return turns.running;
    },
    stop: () => turns.stop(),
  });
  const records = makeTurnRecords(state, sink, sessionId, engine, {
    started: (id, message, port) => turns.started(id, message, port),
    answered: (turn, end) => turns.answered(turn, end),
    read: () => turns.read(),
    boundary: () => turns.boundary(),
    typed: (id) =>
      move((now) => {
        const running = runningOf(now);
        return running?.id === id ? { ...now, turn: { ...running, message: true } } : now;
      }),
  });
  const turns = {
    ...records,
    ...steering,
    get title() {
      return engineSpec(engine).title;
    },

    /** Whether a turn runs, or Matter's message is on its way to start one. */
    running: Effect.map(now, engaged),

    /** Whether nothing from the queue may start: a turn runs or is on its
     * way, or the engine has a message of Matter's it hasn't said what became
     * of, as a steer it runs as a turn of its own once the one before ends. */
    busy: Effect.map(now, (now) => engaged(now) || now.steers.size > 0),

    /** The engine's own ID for a plan this session proposed, by its card's
     * record: what Implement names to the engine. One from an earlier session
     * has none, as no engine holds it now. */
    planOf: (proposal: string) =>
      Ref.get(state.refs.plans).pipe(Effect.map((plans) => plans.get(proposal))),
    /** The running turn's ID. */
    turn: Effect.map(now, (now) => runningOf(now)?.id),
    /** The engine retries the running turn's request (`how`), or got through. */
    retrying: (retrying: Working["retrying"]) =>
      move((now) => withWork(now, (work) => ({ ...work, retrying }))),
    /** Turn `turn` is in Matter's wait for its helpers, or out of it. */
    helperWait: (turn: string | null, waits: boolean) =>
      move((now) =>
        runningOf(now)?.id === turn
          ? withWork(now, (work) => ({ ...work, helperWait: waits ? true : undefined }))
          : now,
      ),
    /** Turn `turn`'s native wait call `call` is under way (`open`), or ended. */
    waits: (turn: string | null, call: string, open: boolean) =>
      move((now) =>
        runningOf(now)?.id === turn
          ? withWork(now, (work) => ({
              ...work,
              waits:
                work.waits.has(call) === open
                  ? work.waits
                  : new Set(
                      open ? [...work.waits, call] : [...work.waits].filter((id) => id !== call),
                    ),
            }))
          : now,
      ),
    /** Turn `turn`'s record, while it is the conversation's last and none
     * runs or is on its way: what goes on after it (a usage limit's fallback
     * or continuation) goes ahead of what waits, which its limit held. */
    lastIs: Effect.fn("Turns.lastIs")(function* (
      turn: string,
    ): Effect.fn.Return<TurnEntry | undefined> {
      const ended = yield* sink.lastEnded();
      return ended?.id === turn && !(yield* turns.running) ? ended : undefined;
    }),
    /** Whether the turn running, or Matter's on its way to start one, is being
     * stopped: nothing new starts in it. */
    stopping: Effect.map(now, stoppingOf),

    /** Starts a turn with the first message of the conversation's queue: it is
     * written as sent, then handed to the engine. False when the message
     * couldn't be written, in which case it still waits. */
    start: Effect.fn("Turns.start")(function* (
      port: TurnPort,
      queued: QueuedEntry,
    ): Effect.fn.Return<boolean> {
      const id = randomUUID();
      const message = { ...queued, delivery: { state: "sending" as const, turn: id } };
      const halt = yield* Deferred.make<void>();
      yield* move((now) => sending(now, { _tag: "Sending", id, port, message, halt }));
      if (!(yield* sink.record(message, true))) {
        yield* move((now) => (sendingOf(now)?.id === id ? withSending(now, undefined) : now));
        return false;
      }
      yield* turns.dispatch(id);
      return true;
    }),

    /** Stop: the turn is cancelled here at once, late output is dropped, open
     * tool calls close as cancelled, and the engine is asked to cancel; a
     * message on its way is taken back. A turn still running after
     * STOP_SETTLE_MS has its engine started again. Its writes are `stopped`'s,
     * which its owner runs in the conversation's order. */
    stop: Effect.fn("Turns.stop")(function* (): Effect.fn.Return<void> {
      const at = yield* now;
      const running = runningOf(at);
      const next = sendingOf(at);
      const stopping = [
        ...(running?.work._tag === "Working" ? [running] : []),
        ...(next && !next.stopping ? [next] : []),
      ];
      const [first] = stopping;
      if (!first) return;
      const timers = new Map<string, Fiber.Fiber<void>>();
      for (const turn of stopping)
        timers.set(
          turn.id,
          yield* Effect.sleep(STOP_SETTLE_MS).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                const now = yield* Ref.get(standing);
                if (runningOf(now)?.id === turn.id || sendingOf(now)?.id === turn.id)
                  yield* turn.port.kill(
                    `The engine didn't stop within ${STOP_SETTLE_MS / 1000} seconds`,
                  );
              }),
            ),
            Effect.forkIn(turn.port.scope, { startImmediately: true }),
          ),
        );
      yield* move((now) => stopped(now, timers));
      if (next) yield* Deferred.succeed(next.halt, undefined);
      // The engine was asked: whether it heard, the turn's end or the timer says.
      yield* first.port.cancel.pipe(
        Effect.ignore,
        Effect.forkIn(first.port.scope, { startImmediately: true }),
      );
    }),

    /** Stop's writes: the stopped turn's calls still open close as cancelled. */
    stopped: Effect.fn("Turns.stopped")(function* (): Effect.fn.Return<void> {
      const turn = runningOf(yield* now);
      if (turn?.work._tag === "Stopping")
        yield* turns.closeTools("cancelled", (call) => turns.turnsCall(call, turn.id));
    }),

    /** The session ended, as `reason` tells the person (its session logs
     * why): the turn running settles now, a message on its way or steered is
     * unknown, and a call it ran outside any turn ends. A turn or a call on a
     * session still open, one that replaced it, isn't this end's. True when a
     * turn told the person of this end, settled here or ended by the engine
     * as it went: nothing else need say it again. */
    connectionEnded: Effect.fn("Turns.connectionEnded")(function* (
      reason: string,
    ): Effect.fn.Return<boolean> {
      const endedBefore = (yield* now).endTold?.ended === true;
      yield* move(({ endTold: _, ...now }) => now);
      // A cycle the engine ran on its own on that session ends with it,
      // whatever the one that replaced it runs.
      yield* turns.closeTools("cancelled", (call, from) =>
        Effect.succeed(call.turn === null && from.ended),
      );
      const pending = sendingOf(yield* now);
      if (pending?.port.ended) yield* turns.unstarted(pending.id, { state: "unknown" });
      const turn = runningOf(yield* now);
      const told =
        turn?.port.ended === true &&
        turn.work._tag === "Working" &&
        (yield* turns.settle(turn.id, { outcome: "failed", reason }));
      if (turn?.port.ended && turn.work._tag === "Stopping")
        yield* turns.settle(turn.id, { outcome: "cancelled" });
      if (yield* turns.running) return told || endedBefore;
      yield* turns.endSending();
      yield* turns.endCompaction();
      return told || endedBefore;
    }),

    /** Its engine closes, as `why` says: a turn running settles as interrupted
     * with it, as a crash leaves it (saying nothing) once the transcript is
     * opened again, and nothing new starts. `cutOff`: Matter or its quark
     * stopped, updated, restarted, or crashed, so the turn carries on once it
     * runs again (`cut-off.ts`). */
    interrupt: Effect.fn("Turns.interrupt")(function* (
      why: string,
      cutOff?: CutOffKind,
    ): Effect.fn.Return<void> {
      const pending = sendingOf(yield* now);
      if (pending) yield* turns.unstarted(pending.id, { state: "unknown" });
      const turn = runningOf(yield* now);
      if (turn)
        yield* turns.settle(
          turn.id,
          turn.work._tag === "Stopping"
            ? { outcome: "cancelled" }
            : {
                outcome: "interrupted",
                reason: why,
                ...(cutOff ? { cutOff: true as const, cutOffKind: cutOff } : {}),
              },
        );
      yield* turns.closeTools("interrupted", (call) => Effect.succeed(call.turn === null));
      yield* turns.endSending();
      yield* turns.endCompaction();
    }),

    /** Sends the turn's written message, unless Stop came while it was being
     * written: then it never goes. */
    dispatch: Effect.fn("Turns.dispatch")(function* (id: string): Effect.fn.Return<void> {
      yield* turns.endAllStreams();
      const turn = sendingOf(yield* now);
      if (turn?.id !== id) return;
      if (turn.stopping) return yield* turns.unstarted(id, { state: "dropped" });
      const content = yield* Effect.result(turns.content(turn.port, turn.message));
      if (content._tag === "Failure")
        return yield* turns.unstarted(id, turns.rejected(content.failure));
      // Stop may have come while the attachments were read.
      if (sendingOf(yield* now)?.stopping) return yield* turns.unstarted(id, { state: "dropped" });
      yield* turn.port
        .prompt(content.success, id, isCommand(turn.message), speakerOf(turn.message), {
          stopped: Deferred.await(turn.halt),
          live: Effect.map(now, (at) => {
            const sent = sendingOf(at);
            return sent?.id === id && sent.stopping === undefined;
          }),
        })
        .pipe(
          Effect.catch((error) => enqueue(turns.refused(turn, error))),
          Effect.forkIn(turn.port.scope, { startImmediately: true }),
        );
    }),

    /** The engine never runs Matter's message on its way: refused before it
     * took it, or its session ended first, when it may have. */
    refused: Effect.fn("Turns.refused")(function* (
      turn: Sending,
      error: CallFailure,
    ): Effect.fn.Return<void> {
      yield* turns.unstarted(
        turn.id,
        error._tag === "ENGINE_REFUSED" && !turn.port.ended
          ? turns.rejected(error)
          : { state: "unknown" },
      );
    }),

    /** Matter's message on its way that started no turn, so no turn ends:
     * once Stop came, back to the person's box (`returning`) or, another's,
     * dropped with the turn Stop ended; refused; or `unknown` when its session
     * ended before the engine said whether it took it. */
    unstarted: Effect.fn("Turns.unstarted")(function* (
      id: string,
      fate: Extract<Delivery, { state: "dropped" | "rejected" }> | { state: "unknown" },
    ): Effect.fn.Return<void> {
      const turn = sendingOf(yield* now);
      if (turn?.id !== id) return;
      // It reads as running until its fate is written.
      yield* move((now) =>
        now.turn === turn
          ? { ...now, turn: { _tag: "Ending", id, stopping: turn.stopping !== undefined } }
          : withSending(now, undefined),
      );
      if (turn.stopping) yield* Fiber.interrupt(turn.stopping.timer);
      yield* turns.deliver(
        turn.message,
        turn.stopping
          ? fromPerson(turn.message)
            ? { state: "returning" }
            : { state: "dropped" }
          : fate.state === "unknown"
            ? { state: "unknown", turn: id }
            : fate,
      );
      yield* turns.ended(id);
    }),

    /** A turn's end, or its message's fate, is written: the window reads it no more. */
    ended: (id: string) =>
      move((now) =>
        now.turn._tag === "Ending" && now.turn.id === id ? { ...now, turn: { _tag: "None" } } : now,
      ),

    /** A turn the engine starts, written as its start: Matter's message on its
     * way, a steered message it runs as a turn of its own (`steered`), or one
     * it began itself. Turns never overlap: one still running ends here. */
    started: Effect.fn("Turns.started")(function* (
      id: string,
      steered: string | undefined,
      port: TurnPort,
    ): Effect.fn.Return<void> {
      yield* turns.endAllStreams();
      const running = runningOf(yield* now);
      if (running)
        yield* turns.settle(running.id, {
          outcome: "interrupted",
          reason: `${turns.title} began another turn`,
        });
      const pending = sendingOf(yield* now);
      const held = steered === undefined ? undefined : yield* sink.recorded(steered);
      const steeredIn =
        (held?.kind === "user" || held?.kind === "matter") && held.delivery.state === "sending";
      yield* move((now) => {
        const next = begun(now, id, port, steeredIn);
        return steered === undefined ? next : withSteer(next, steered, undefined);
      });
      yield* sink.record(
        { kind: "start", id: randomUUID(), at: Date.now(), turn: id, engine },
        true,
      );
      if (pending?.id === id)
        yield* turns.deliver(pending.message, { state: "accepted", turn: id });
      if (steeredIn)
        yield* sink.record({ ...held, delivery: { state: "accepted", turn: id } }, true);
    }),

    /** A steer still waiting to hear whether it arrived never will: it is unknown. */
    endSending: Effect.fn("Turns.endSending")(function* (): Effect.fn.Return<void> {
      for (const id of (yield* now).steers.keys()) {
        yield* move((now) => withSteer(now, id, undefined));
        const message = yield* sink.recorded(id);
        if (
          (message?.kind === "user" || message?.kind === "matter") &&
          message.delivery.state === "sending"
        ) {
          yield* turns.deliver(message, { ...message.delivery, state: "unknown" });
          yield* turns.sendNext(id);
        }
      }
    }),

    /** A compaction the engine never finished, as its session ends. */
    endCompaction: Effect.fn("Turns.endCompaction")(function* (): Effect.fn.Return<void> {
      const running = yield* Ref.get(state.refs.compaction);
      yield* Ref.set(state.refs.compaction, undefined);
      if (running) yield* sink.record({ ...running, state: "failed" }, true);
    }),

    answered: Effect.fn("Turns.answered")(function* (
      turn: Running,
      end: TurnEnd,
    ): Effect.fn.Return<boolean | undefined> {
      // A turn being stopped ends as stopped, whatever the engine finished with.
      const fast = "fast" in end && end.fast === true ? { fast: true as const } : {};
      const usage = "usage" in end && end.usage ? { usage: end.usage } : {};
      if (end.outcome === "cancelled" || turn.work._tag === "Stopping")
        return yield* turns.settle(turn.id, { outcome: "cancelled", ...usage, ...fast });
      if (end.outcome === "failed") {
        const resetsAt = end.cause === "usageLimit" ? end.resetsAt : undefined;
        const cause: AgentFailure | undefined =
          end.cause === "usageLimit"
            ? { kind: "usageLimit", ...(resetsAt ? { resetsAt } : {}) }
            : end.cause && { kind: end.cause };
        const settled = yield* turns.settle(
          turn.id,
          {
            outcome: "failed",
            reason: turnFailure(engine, end),
            ...(cause ? { cause } : {}),
          },
          end.report ?? end.said,
        );
        // Its engine ending ended it: this turn told the person so.
        if (settled && end.ended) yield* move((now) => ({ ...now, endTold: turn.port }));
        if (settled && cause?.kind === "usageLimit") yield* sink.limited(turn.id);
        return settled;
      }
      const reason =
        end.limit === "length"
          ? "The reply reached its length limit"
          : end.limit === "refusal"
            ? `${turns.title} declined to answer`
            : end.declined !== undefined
              ? `Read only declined "${end.declined}", so ${turns.title} stopped without a reply: another mode lets it run commands`
              : undefined;
      const checkpoint =
        end.checkpoint === undefined ? undefined : yield* sink.checkpoint(end.checkpoint);
      yield* turns.settle(turn.id, {
        outcome: "completed",
        ...(reason ? { reason } : {}),
        ...(end.limit ? { limit: end.limit } : {}),
        ...usage,
        ...fast,
        ...(checkpoint ? { checkpoint } : {}),
      });
    }),

    /** The one way a running turn ends; true only when its end was written. Its end
     * recorded, the sink starts what waits in the queue. `ended.reason` is the
     * person's to read, `report` the log's. */
    settle: Effect.fn("Turns.settle")(function* (
      id: string,
      ended: TurnEnded,
      report?: string,
    ): Effect.fn.Return<boolean> {
      const turn = runningOf(yield* now);
      if (turn?.id !== id) return false;
      // Nothing more is steered into it, and what was is read, but it reads
      // as running until its end is written: no one hears it settled before
      // the end it will have.
      yield* move((now) =>
        reading(
          {
            ...now,
            turn: (now.turn === turn && turn.next) || {
              _tag: "Ending",
              id,
              stopping: turn.work._tag === "Stopping",
            },
          },
          () => undefined,
        ),
      );
      if (turn.work._tag === "Stopping") yield* Fiber.interrupt(turn.work.timer);
      yield* turns.endAllStreams();
      // Calls that never reported a status end as their turn did: completed at
      // a clean end, interrupted when Matter quits, cancelled otherwise.
      const { outcome } = ended;
      yield* turns.closeTools(
        outcome === "completed" || outcome === "interrupted" ? outcome : "cancelled",
        (call) => turns.turnsCall(call, turn.id),
      );
      if (report) sink.log(`a turn ended ${outcome}: ${report}`);
      // Send now ended it, and its messages start the next: it was not a stop.
      const sendNow = (yield* now).sendNow;
      const sentNow =
        ended.outcome === "cancelled" && sendNow?.turn === id && sendNow.ids.length > 0;
      const written = yield* sink.record(
        {
          kind: "turn",
          id: turn.id,
          at: Date.now(),
          engine: engine,
          ...ended,
          ...(sentNow ? { sentNow: true as const } : {}),
        },
        true,
      );
      // What Send now sends goes once both its turn has ended and the engine
      // has said what became of it (`sendNext`).
      if (sendNow?.turn === id) {
        yield* move((now) => ({ ...now, sendNow: { ...sendNow, ended: true } }));
        for (const sent of sendNow.ids) yield* turns.sendNext(sent);
      }
      yield* turns.ended(id);
      // Try again only writes the end; the row's Continue then is its recovery.
      return written;
    }),
  };
  return turns;
}

export type Turns = ReturnType<typeof makeTurns>;
