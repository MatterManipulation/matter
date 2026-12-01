import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import type { StoredFailure } from "../../home/file.ts";
import type { Delivery, MessageDraft, MessageEntry, QueuePlace } from "../../home/transcript.ts";
import { SEND_NOW_MAX } from "../../sdk/agent-controls.ts";
import { isCommand } from "../commands.ts";
import { timeLine } from "../context-text.ts";
import type { EngineRefused, InputPart, SteerOutcome } from "../drivers/engine.ts";
import { engineProblem as problemOf } from "../engine-failures.ts";
import { fromPerson } from "../view.ts";
import {
  messageEntry,
  prompt,
  type Running,
  reading,
  runningOf,
  type Standing,
  speakerOf,
  type TurnPort,
  type TurnSink,
  type TurnState,
  waitingNow,
  withSteer,
} from "./state.ts";
export function makeTurnSteering(
  state: TurnState,
  sink: TurnSink,
  scope: Scope.Scope,
  enqueue: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, E>,
  move: (change: (now: Standing) => Standing) => Effect.Effect<void>,
  port: { readonly running: Effect.Effect<boolean>; stop(): Effect.Effect<void> },
) {
  const now = Ref.get(state.refs.standing);
  const steering = {
    /** A message while the turn runs, the person's or one that came for them:
     * steered into it when the engine can take it. It resolves once the
     * message is written, before the engine's outcome; false when it wasn't
     * taken (no turn runs, a turn being stopped) or couldn't be
     * written, in which case nothing was sent and it is the caller's to queue. */
    steer: Effect.fn("Turns.steer")(function* (draft: MessageDraft): Effect.fn.Return<boolean> {
      const turn = runningOf(yield* now);
      if (!turn || turn.work._tag === "Stopping") return false;
      const message = messageEntry(draft, { state: "sending", turn: turn.id, steered: true });
      if (!(yield* sink.record(message, true))) return false;
      const unread = fromPerson(message) && runningOf(yield* now)?.id === turn.id;
      const place = yield* sink.place();
      yield* move((now) => {
        const running = runningOf(now);
        return withSteer(now, message.id, {
          turn: turn.id,
          held: false,
          // Stop came while it was written: it goes back as what was steered before it.
          stopped: running?.id === turn.id && running.work._tag === "Stopping",
          ...(unread ? { unread: "waiting" as const } : {}),
          place,
        });
      });
      yield* steering.sendSteer(turn, message).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Steering the turn failed", cause)),
        Effect.forkIn(turn.port.scope, { startImmediately: true }),
      );
      return true;
    }),

    /** Send now: the running turn stops, as Stop stops it, and of the
     * messages `ids` names, those still waiting in it as the person pressed go
     * to the front of the queue once it has ended, in their order, to start
     * the next turn, whatever the engine says became of them meanwhile: one
     * it took in the race with the stop goes again (better twice than never).
     * One it took before the press wasn't waiting and stays where it went;
     * with none waiting any more, it only stops. False when no turn runs. */
    sendNow: Effect.fn("Turns.sendNow")(function* (
      ids: readonly string[],
    ): Effect.fn.Return<boolean> {
      const at = yield* now;
      const turn = runningOf(at);
      if (!turn) return false;
      const waiting = waitingNow(at, SEND_NOW_MAX, true).filter((id) => ids.includes(id));
      const before = at.sendNow?.turn === turn.id ? at.sendNow : undefined;
      // Another press while it stops, as from another view, keeps the first's.
      const sendNow = before
        ? { ...before, ids: [...before.ids, ...waiting.filter((id) => !before.ids.includes(id))] }
        : {
            turn: turn.id,
            ids: waiting,
            base: (yield* sink.front()).position[0] ?? Date.now(),
            ended: false,
          };
      yield* move((now) => ({ ...now, sendNow }));
      yield* port.stop();
      return true;
    }),

    /** Where Send now queues `id`: ahead of everything that waited when it was
     * pressed, in the order the messages were sent. */
    sentNowPlace: Effect.fn("Turns.sentNowPlace")(function* (
      id: string,
    ): Effect.fn.Return<QueuePlace | undefined> {
      const sendNow = (yield* now).sendNow;
      const index = sendNow?.ids.indexOf(id) ?? -1;
      return sendNow && index >= 0 ? { position: [sendNow.base, index] } : undefined;
    }),

    /** Sends a written steer and settles it from the engine's outcome, which
     * the person needn't wait for. */
    sendSteer: Effect.fn("Turns.sendSteer")(function* (
      turn: Running,
      message: MessageEntry,
    ): Effect.fn.Return<void> {
      const content = yield* Effect.result(steering.content(turn.port, message));
      if (content._tag === "Failure") {
        yield* enqueue(
          steering.steered(message, { kind: "not-taken" }, steering.rejected(content.failure)),
        );
        return;
      }
      // Told once: as its engine holds it, or took it at once.
      let told = !fromPerson(message);
      const hasIt = Effect.suspend(() => {
        if (told) return Effect.void;
        told = true;
        return sink.personSteered();
      });
      // Its turn ended while attachments were read: it never goes into the next one.
      const outcome: SteerOutcome =
        runningOf(yield* now)?.id !== turn.id
          ? { kind: "not-taken" }
          : yield* turn.port.steer(
              content.success,
              message.id,
              speakerOf(message),
              enqueue(
                move((now) => {
                  const steer = now.steers.get(message.id);
                  return steer && runningOf(now)?.id === turn.id
                    ? withSteer(now, message.id, { ...steer, held: true })
                    : now;
                }),
              ).pipe(Effect.andThen(hasIt)),
            );
      if (outcome.kind === "joined") yield* hasIt;
      // Stop never loses words: unread words return to the person's box,
      // or, sent now, start the next turn; anything else waits to start one.
      yield* enqueue(
        Effect.gen(function* () {
          const place = yield* steering.sentNowPlace(message.id);
          return yield* steering.steered(
            message,
            outcome,
            !(yield* now).steers.get(message.id)?.stopped || !fromPerson(message)
              ? undefined
              : place
                ? { state: "queued", ...place }
                : { state: "returning" },
          );
        }),
      );
    }),

    /** What became of a steered message, from the engine's outcome alone, while
     * its record still waits for it: the session's end or Matter quitting
     * settled it already otherwise, and what was interrupted starts no turn.
     * `instead`: what one the engine didn't take becomes, rather than wait in
     * the queue for a turn of its own: refused when its words couldn't be
     * read, or the person's going back to their box when Stop reached its turn. */
    steered: Effect.fn("Turns.steered")(function* (
      message: MessageEntry,
      outcome: SteerOutcome,
      instead?: Extract<Delivery, { state: "rejected" | "returning" | "queued" }>,
    ): Effect.fn.Return<void> {
      const place = (yield* now).steers.get(message.id)?.place;
      // Its turn of its own takes it in (`later`), naming it as it starts.
      yield* move((now) => {
        const steer = outcome.kind === "later" ? now.steers.get(message.id) : undefined;
        return withSteer(now, message.id, steer && { ...steer, held: false });
      });
      // The last steer settled: what waits in the queue may go now.
      if ((yield* now).steers.size === 0 && !(yield* port.running))
        yield* enqueue(sink.settled()).pipe(Effect.forkIn(scope));
      const latest = yield* sink.recorded(message.id);
      const into = message.delivery.state === "sending" ? message.delivery.turn : undefined;
      // Settled already, or sent now and on its way again as a turn of its own.
      if (
        latest?.kind !== message.kind ||
        latest.delivery.state !== "sending" ||
        latest.delivery.turn !== into
      )
        return;
      switch (outcome.kind) {
        case "joined":
          yield* steering.deliver(latest, { ...latest.delivery, state: "accepted" });
          return yield* steering.sendNext(message.id);
        case "unknown":
          yield* steering.deliver(latest, { ...latest.delivery, state: "unknown" });
          return yield* steering.sendNext(message.id);
        case "not-taken":
          if (instead) {
            yield* steering.deliver(latest, instead);
            return yield* steering.sendNext(message.id);
          }
          // The engine had no turn to take it into, so it was never sent: it
          // waits, as one record, for a turn of its own, which it starts, in
          // the place it took as it was sent.
          return yield* steering.deliver(latest, {
            state: "queued",
            ...(place ?? (yield* sink.place())),
          });
        // Its turn's start, which names it, took it in.
        case "later":
          return;
      }
    }),

    /** A message sent now, once its stopped turn has ended and the engine has
     * said what became of it: one it didn't take is queued already
     * (`steered`); one it took in the race with the stop (`accepted`), or
     * whose fate it never said (`unknown`), goes to the front of the queue to
     * start the next turn, as it waited when the person pressed. Still on its
     * way, it waits for the engine's word. */
    sendNext: Effect.fn("Turns.sendNext")(function* (id: string): Effect.fn.Return<void> {
      const ended = (yield* now).sendNow?.ended;
      const place = yield* steering.sentNowPlace(id);
      const latest = yield* sink.recorded(id);
      if (!ended || !place || (latest?.kind !== "user" && latest?.kind !== "matter")) return;
      if (latest.delivery.state === "accepted" || latest.delivery.state === "unknown")
        yield* steering.deliver(latest, { state: "queued", ...place });
    }),

    /** The agent went on from what was steered into its turn. */
    read: () =>
      move((now) => reading(now, (unread) => (unread === "boundary" ? undefined : unread))),
    /** A call of the turn ended: its next word or call reads what was steered meanwhile. */
    boundary: () => move((now) => reading(now, () => "boundary")),

    /** What the engine is sent for a message: its words, then its attachments
     * as the turn's session takes them, then the time as it goes, which no
     * record of it holds. A command goes alone: an engine runs one only from
     * its words. */
    content: Effect.fn("Turns.content")(function* (
      port: TurnPort,
      message: MessageEntry,
    ): Effect.fn.Return<InputPart[], StoredFailure> {
      const words = prompt(message);
      if (isCommand(message)) return words;
      const attached =
        message.kind === "user" && message.attachments
          ? yield* port.attach(message.attachments)
          : [];
      const time = timeLine(yield* Clock.currentTimeMillis);
      return [...words, ...attached, { kind: "text", text: time }];
    }),

    /** Where a message now stands. */
    deliver: Effect.fn("Turns.deliver")(function* (
      message: MessageEntry,
      delivery: Delivery,
    ): Effect.fn.Return<void> {
      yield* sink.record({ ...message, delivery }, true);
    }),

    /** Why a message never reached a turn, as the person reads it: its
     * attachments couldn't be read, or its engine refused it, in the failure's
     * own words. What was said beside them goes to the log, never the record. */
    rejected(error: StoredFailure | EngineRefused): Extract<Delivery, { state: "rejected" }> {
      const { message, report } = problemOf(error);
      if (report) sink.log(`a message wasn't delivered: ${report}`);
      return { state: "rejected", reason: message };
    },
  };
  return steering;
}
