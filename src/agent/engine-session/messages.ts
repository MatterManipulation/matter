import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { ScheduledMessage } from "../../home/schedules.ts";
import type { Entry, MessageDraft, PageDraft, QueuedEntry } from "../../home/transcript.ts";
import type { TakenBack } from "../../sdk/agent-controls.ts";
import { ENGINE_CACHE_MS } from "../../sdk/agents.ts";
import type { Attachment } from "../../sdk/attachments.ts";
import { isCodedFailure } from "../../sdk/coded-error.ts";
import type { ContextItem } from "../../sdk/context-items.ts";
import {
  CONTINUE_QUEUED_NOTE,
  CONTINUE_TEXT,
  continueId,
  continueText,
  cutOffTurn,
} from "../../sdk/cut-off.ts";
import type { GluonRef } from "../../sdk/gluons.ts";
import type { ResumeMode } from "../../sdk/preferences.ts";
import { isCommand } from "../commands.ts";
import { allowsNoMore, type EngineId } from "../engines.ts";
import { greetingState } from "../first-greeting.ts";
import { messageEntry } from "../turns/state.ts";
import type { TurnPort, Turns } from "../turns.ts";
import { fromPerson, isQueued, isSending } from "../view.ts";
import type { Ending, Live } from "./connection.ts";
import type { SessionError } from "./failures.ts";
import type { SessionJournal } from "./journal.ts";
import {
  ConversationMovedOn,
  MessageEmpty,
  MessageNotFound,
  MessageNotReturning,
  PageNotSaved,
  ResetUnknown,
  ScheduleRunUnwritten,
} from "./message-errors.ts";
import { said } from "./records.ts";
import type { SessionState } from "./state.ts";

interface Port
  extends Pick<
    SessionState,
    | "deps"
    | "view"
    | "live"
    | "ready"
    | "closed"
    | "title"
    | "lane"
    | "spawn"
    | "set"
    | "limitHolding"
    | "letGoLimit"
    | "cutOffHolding"
    | "holdForCutOff"
    | "letGoCutOff"
    | "cutOffNote"
  > {
  readonly turns: Turns;
  readonly journal: SessionJournal;
  latest(id: string): Effect.Effect<Entry | undefined>;
  record(entry: Entry, durable: boolean): Effect.Effect<boolean>;
  open(): Effect.Effect<void, SessionError>;
  restart(reason: string, fresh?: boolean): Effect.Effect<void, SessionError>;
  end(live: Live, ending: Ending): Effect.Effect<void, SessionError>;
  applyPending(live: Live): Effect.Effect<void, SessionError>;
  port(live: Live): TurnPort;
  cancelAsks(all: boolean): Effect.Effect<void>;
  waiting(): Effect.Effect<QueuedEntry[]>;
  showQueue(): Effect.Effect<void>;
  hold(draft: MessageDraft, first?: boolean): Effect.Effect<void, SessionError>;
}

/** Incoming messages and the queue share the conversation's serial lane. */
export const makeSessionMessages = Effect.fn("SessionMessages.make")(function* (port: Port) {
  const { waiting, showQueue, hold } = port;
  /** Each Stop, counted, so a message being taken for a turn as one comes
   * does not go. */
  const stopCount = yield* Ref.make(0);
  const discardedGreeting = yield* Ref.make<{ turn: string; session: Live } | undefined>(undefined);
  /** The connection lost reports were last queued again for (`reportsAgain`). */
  const againOn = yield* Ref.make<Live | undefined>(undefined);
  /** A conditional message may wait behind a running turn. Recheck it at
   * delivery too, and drop undelivered ones before this session goes away. */
  const conditional = new Map<string, Effect.Effect<boolean>>();
  const discardExpired = Effect.fn("SessionMessages.discardExpired")(function* () {
    if (conditional.size === 0) return;
    let discarded = false;
    for (const message of yield* waiting()) {
      const accepts = conditional.get(message.id);
      if (accepts && !(yield* accepts)) {
        if (!(yield* port.record({ ...message, delivery: { state: "dropped" } }, true))) continue;
        conditional.delete(message.id);
        discarded = true;
      }
    }
    if (discarded) yield* showQueue();
  });
  yield* Effect.addFinalizer(() => discardExpired());
  // Conversation -----------------------------------------------------------

  /** The person's message, which goes as every message does (`arrive`). */
  const send = Effect.fn("SessionMessages.send")(function* (message: {
    id?: string;
    text: string;
    attachments?: Attachment[];
    context?: ContextItem[];
    gluons?: GluonRef[];
  }) {
    const draft = { kind: "user" as const, ...message, id: message.id ?? randomUUID() };
    if (!said(draft)) return yield* Effect.fail(new MessageEmpty({}));
    yield* port.lane(
      Effect.gen(function* () {
        yield* port.letGoCutOff();
        yield* arrive(draft);
      }),
    );
    yield* drain();
  });

  /** Matter's own message, a quark's included, which goes as every message
   * does (`arrive`). One that goes on `after` a turn goes only while that turn
   * is the conversation's last and nothing runs or waits after it. */
  const fromMatter = Effect.fn("SessionMessages.fromMatter")(function* (
    message: Extract<MessageDraft, { kind: "matter" }>,
    after?: string,
    accepts?: Effect.Effect<boolean>,
  ) {
    yield* port.lane(
      Effect.gen(function* () {
        // A connection ending may have claimed a subagent's final report
        // while it waited for this lane. Decide before recording either answer.
        if (accepts && !(yield* accepts)) return;
        // Main sends a report again until it hears it was written: one the
        // conversation has, in any state, is the same report.
        if (port.deps.transcript.get(message.id)) return port.deps.reported(message.id);
        if (after !== undefined && !(yield* port.turns.lastIs(after)))
          return yield* Effect.fail(new ConversationMovedOn({ reason: "continue" }));
        if (accepts) conditional.set(message.id, accepts);
        // Going on after a turn, it goes ahead of what waits, which that
        // turn's limit held here, or on the engine it held it on.
        if (after !== undefined) yield* port.letGoLimit(after);
        yield* arrive(message, after !== undefined);
        if (accepts) {
          yield* discardExpired();
          // A steer the engine is still answering may come back not taken
          // and wait in the queue: it keeps its condition until it has gone.
          const kept = yield* port.latest(message.id);
          const waits = kept && (isQueued(kept) || (isSending(kept) && kept.delivery.steered));
          if (!waits) conditional.delete(message.id);
        }
      }),
    );
    yield* drain();
  });

  /** Matter's message whose words a call's answer carried instead (a
   * subagent's wait): written by its ID as never sent, so a report sent again
   * after a reopen or a restart finds it and isn't said. */
  const carried = Effect.fn("SessionMessages.carried")(function* (
    message: Extract<MessageDraft, { kind: "matter" }>,
  ) {
    yield* port.lane(
      Effect.gen(function* () {
        if (port.deps.transcript.get(message.id)) return;
        yield* port.record(messageEntry(message, { state: "carried" }), true);
      }),
    );
  });

  /** Matter's message a wait's answer carried (`carried`) whose answer never
   * reached the agent, its call ended once it had the words: sent as itself
   * after all, under its ID, as a report its engine may not have had is. */
  const uncarried = Effect.fn("SessionMessages.uncarried")(function* (id: string) {
    let held = false;
    yield* port.lane(
      Effect.gen(function* () {
        const entry = port.deps.transcript.get(id);
        if (entry?.kind !== "matter" || entry.delivery.state !== "carried") return;
        const { at: _at, delivery: _delivery, engine: _engine, ...draft } = entry;
        held = true;
        yield* hold(draft);
      }),
    );
    if (held) yield* drain();
  });

  /** Matter's first message to a conversation the person hasn't written to:
   * written, and so answered, only while it has no message of theirs, and
   * once: one it has already, by its ID, isn't written again. */
  const firstWords = Effect.fn("SessionMessages.firstWords")(function* (
    message: Extract<MessageDraft, { kind: "matter" }>,
  ) {
    let wrote = false;
    yield* port.lane(
      Effect.gen(function* () {
        if (port.deps.transcript.get(message.id)) return;
        if (port.deps.transcript.list().some((entry) => entry.kind === "user")) return;
        wrote = true;
        yield* arrive(message);
      }),
    );
    if (wrote) yield* drain();
  });

  /** Synchronously holds incoming/queued work on initial load when an
   * uncontinued cut-off turn is last, so nothing drains (including helper
   * reports or queued follow-ups) before `continueCutOff` checks the
   * person's preference. */
  const initCutOffHold = Effect.fn("SessionMessages.initCutOffHold")(function* () {
    if (!port.deps.continues) return;
    const queued = yield* waiting();
    const found = cutOffTurn(
      port.deps.transcript.list(),
      queued.length,
      yield* Clock.currentTimeMillis,
      "ask",
    );
    if (found?.kind === "held") yield* port.holdForCutOff(found.turn);
  });

  const queuedCutOffNote = (resumingHelpers: readonly string[]) =>
    resumingHelpers.length > 0
      ? `${CONTINUE_QUEUED_NOTE} ${continueText(resumingHelpers).slice(CONTINUE_TEXT.length).trim()}`
      : CONTINUE_QUEUED_NOTE;

  /** The conversation first opened since Matter or its quark started: when its
   * last turn was cut off, Matter carries it on automatically or holds any
   * queued follow-up messages, as the person chose (`resume` preference). */
  const continueCutOff = Effect.fn("SessionMessages.continueCutOff")(function* (
    modeOverride?: ResumeMode,
  ) {
    if (!port.deps.continues) return;
    const mode = modeOverride ?? (yield* port.deps.continues());
    const found = yield* cutOff(mode);
    if (!found) return;
    if (found.kind === "held") {
      yield* port.holdForCutOff(found.turn);
      return;
    }
    const resumingHelpers = port.deps.resumingHelpers
      ? yield* port.deps.resumingHelpers()
      : ([] as readonly string[]);
    let resumeQueued = false;
    let wrote = false;
    yield* port.lane(
      Effect.gen(function* () {
        if (yield* port.closed) return;
        const again = yield* cutOff(mode);
        if (again?.kind !== "now" || again.turn !== found.turn) return;
        yield* port.letGoCutOff(found.turn);
        if (again.hasQueued) {
          const text = queuedCutOffNote(resumingHelpers);
          yield* port.record(
            messageEntry(
              { kind: "matter", id: continueId(found.turn), text },
              { state: "carried" },
            ),
            true,
          );
          yield* Ref.set(port.cutOffNote, text);
          resumeQueued = true;
          return;
        }
        wrote = true;
        yield* arrive({
          kind: "matter",
          id: continueId(found.turn),
          text: continueText(resumingHelpers),
        });
      }),
    );
    if (resumeQueued) {
      yield* port.open();
      yield* drain();
    } else if (wrote) {
      yield* drain();
    }
  });

  /** The person pressed Continue on a held cut-off turn: releases any queued
   * messages held behind it (with a cut-off note) or sends the carry-on
   * message, once per turn. */
  const continueTurn = Effect.fn("SessionMessages.continueTurn")(function* (
    turn: string,
  ): Effect.fn.Return<void, SessionError> {
    // Check before waking helpers so a double-press or stale Continue does nothing.
    if (port.deps.transcript.get(continueId(turn))) return;
    if (!(yield* port.turns.lastIs(turn)))
      return yield* Effect.fail(new ConversationMovedOn({ reason: "continue" }));
    const resumingHelpers = port.deps.continueHelpers
      ? yield* port.deps.continueHelpers()
      : ([] as readonly string[]);
    let resumeQueued = false;
    let wrote = false;
    yield* port.lane(
      Effect.gen(function* () {
        if (port.deps.transcript.get(continueId(turn))) return;
        if (!(yield* port.turns.lastIs(turn)))
          return yield* Effect.fail(new ConversationMovedOn({ reason: "continue" }));
        yield* port.letGoLimit(turn);
        yield* port.letGoCutOff(turn);
        const queued = yield* waiting();
        if (queued.length > 0) {
          const text = queuedCutOffNote(resumingHelpers);
          yield* port.record(
            messageEntry({ kind: "matter", id: continueId(turn), text }, { state: "carried" }),
            true,
          );
          yield* Ref.set(port.cutOffNote, text);
          resumeQueued = true;
          return;
        }
        wrote = true;
        yield* arrive(
          { kind: "matter", id: continueId(turn), text: continueText(resumingHelpers) },
          true,
        );
      }),
    );
    if (resumeQueued) {
      yield* port.open();
      yield* drain();
    } else if (wrote) {
      yield* drain();
    }
  });

  /** The cut-off state now (`cutOffTurn`), while no turn runs. */
  const cutOff = Effect.fn("SessionMessages.cutOff")((mode: ResumeMode) =>
    Effect.gen(function* () {
      const view = yield* port.view;
      if (view.running) return undefined;
      return cutOffTurn(
        port.deps.transcript.list(),
        view.queued.length,
        yield* Clock.currentTimeMillis,
        mode,
      );
    }),
  );

  /** A schedule starts a turn of its own, after any running turn. A run
   * requested by that turn must not steer back into it. Main records it
   * handled before it goes, so a crash never sends it twice. */
  const scheduled = Effect.fn("SessionMessages.scheduled")(function* (message: ScheduledMessage) {
    yield* port.lane(
      Effect.gen(function* () {
        const id = message.schedule.occurrence;
        // Continue at reset continues only the turn it was set on, where it
        // stopped, ahead of what that limit held.
        if (message.continues) {
          yield* stillAt(message.continues);
          yield* port.letGoLimit(message.continues.turn);
        }
        yield* hold(
          { kind: "user", id, text: message.text, schedule: message.schedule },
          message.continues !== undefined,
        );
        if (!port.deps.transcript.get(id)) {
          // Main records it skipped: Try again never sends it late.
          yield* port.journal.forget(id);
          yield* showQueue();
          return yield* Effect.fail(new ScheduleRunUnwritten({}));
        }
      }),
    );
    yield* drain();
  });

  /** The usage limit that failed `turn`, the conversation's last, as Continue
   * at reset sets its schedule (`ResetRule`): when it resets, by the
   * engine's reading, and the engine it ran on. */
  const limitOf = Effect.fn("SessionMessages.limitOf")(function* (turn: string) {
    // A session on another engine than the one it ran on, as after a
    // fallback's move, refuses it: it would continue on the wrong one.
    const ended = yield* port.turns.lastIs(turn);
    if (!ended) return yield* Effect.fail(new ConversationMovedOn({ reason: "reset" }));
    yield* stillAt({ turn, engine: ended.engine });
    const resetsAt =
      ended.outcome === "failed" && ended.cause?.kind === "usageLimit"
        ? ended.cause.resetsAt
        : undefined;
    if (resetsAt === undefined) return yield* Effect.fail(new ResetUnknown({ engine: port.title }));
    return { at: resetsAt, turn, engine: port.deps.engine };
  });

  /** `continues`'s turn, while it is the conversation's last (`Turns.lastIs`) and
   * the conversation is still on its engine. */
  const stillAt = Effect.fn("SessionMessages.stillAt")(function* (continues: {
    turn: string;
    engine: EngineId;
  }) {
    const ended = yield* port.turns.lastIs(continues.turn);
    if (!ended || continues.engine !== port.deps.engine)
      return yield* Effect.fail(new ConversationMovedOn({ reason: "reset" }));
    return ended;
  });

  /** Every message's one way in, whoever it is from: into the running turn
   * when the engine takes it, else written to wait for a turn of its own,
   * which it starts. A command always waits for a turn of its own. */
  const arrive = Effect.fn("SessionMessages.arrive")(function* (
    draft: MessageDraft,
    first = false,
  ) {
    const live = yield* port.live;
    const into =
      !isCommand(draft) &&
      !(yield* port.view).transcriptProblem &&
      live !== undefined &&
      (yield* port.view).connection.state === "ready" &&
      // A helper's work never enters a turn wider than its bound now: it waits
      // for its next turn, which starts within it (`beforeTurn`).
      (!port.deps.bound ||
        allowsNoMore(port.deps.engine, yield* Ref.get(live.mode), yield* port.deps.bound()));
    if (
      into &&
      greetingState(port.deps.transcript.list()).kind !== "running" &&
      (yield* port.turns.steer(draft))
    )
      return;
    yield* hold(draft, first);
  });

  /** Starts the next queued message when it can (`drainOnce`), in the lane.
   * An engine move picked meanwhile applies first, outside it: the move
   * closes this session, which takes the lane. */
  const drain = Effect.fn("SessionMessages.drain")(function* () {
    if (!(yield* idle())) return;
    const beforeTurn = port.deps.beforeTurn;
    if (beforeTurn && !(yield* beforeTurn())) return;
    if (yield* port.lane(drainOnce())) yield* port.restart("The greeting failed", true);
  });

  /** Whether the next queued message may start: the engine is ready, nothing
   * runs or is on its way, no usage limit holds it, and the conversation can
   * be written. */
  const idle = Effect.fn("SessionMessages.idle")(function* () {
    const live = yield* port.live;
    const currentView = yield* port.view;
    return (
      live !== undefined &&
      !live.link.ended &&
      (yield* port.ready) &&
      !(yield* port.turns.busy) &&
      (yield* port.limitHolding) === undefined &&
      (yield* port.cutOffHolding) === undefined &&
      !currentView.transcriptProblem &&
      !currentView.compacting
    );
  });

  /** Starts the first queued message, in the lane; one whose start couldn't
   * be written still waits. A Stop that comes while it is being taken (its
   * choices applied, the switch line written) keeps it from going: it is
   * Stop's to drop, after this. */
  const drainOnce = Effect.fn("SessionMessages.drainOnce")(function* () {
    const live = yield* port.live;
    const stops = yield* Ref.get(stopCount);
    const going = Effect.gen(function* () {
      return (
        (yield* port.live) === live && (yield* idle()) && (yield* Ref.get(stopCount)) === stops
      );
    });
    if (!live || !(yield* going)) return;
    // Decide in the lane after the turn's end was written. Its notification
    // may have requested this drain before the journal had that end.
    const entries = port.deps.transcript.list();
    const greeting = greetingState(entries);
    if (
      greeting.kind === "failed" &&
      greeting.turn &&
      !entries.some((entry) => entry.kind === "user" && entry.delivery.state === "accepted")
    ) {
      const old = yield* Ref.get(discardedGreeting);
      if (old?.session === live) return;
      if (old?.turn !== greeting.turn && (yield* waiting()).length > 0) {
        yield* Ref.set(discardedGreeting, { turn: greeting.turn, session: live });
        // Restart outside the lane; another drain cannot send into this session.
        return true;
      }
    }
    yield* port.applyPending(live).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (!isCodedFailure(error) || (yield* port.view).connection.state !== "needsChoice")
            return yield* Effect.fail(error);
        }),
      ),
    );
    // Once for each connection: one lost on this one waits for the next.
    if ((yield* Ref.getAndSet(againOn, live)) !== live) yield* reportsAgain();
    for (const next of yield* waiting()) {
      const accepts = conditional.get(next.id);
      if (accepts && !(yield* accepts)) {
        if (!(yield* port.record({ ...next, delivery: { state: "dropped" } }, true))) return;
        conditional.delete(next.id);
        yield* showQueue();
        continue;
      }
      if (!(yield* going) || !(yield* takeUp()) || !(yield* going)) return;
      // Taking up the conversation can write asynchronously: the person may
      // have answered the question while that write was in flight.
      if (accepts && !(yield* accepts)) {
        if (!(yield* port.record({ ...next, delivery: { state: "dropped" } }, true))) return;
        conditional.delete(next.id);
        yield* showQueue();
        continue;
      }
      // A failed sending write leaves the notice queued with its condition.
      if (yield* port.turns.start(port.port(live), next)) conditional.delete(next.id);
      return;
    }
  });

  /** Matter's reports of a subagent's work whose engine ended before saying
   * whether it took them (`unknown`), a connection ago or before Matter's
   * restart: queued again under their own IDs, once as each connection
   * first takes what waits, until an engine accepts one. Heard twice after a lost
   * acknowledgement is the cost; a result never heard is not. A question's
   * notice isn't one (whether its question still waits is its helper's to
   * say), and work, a message to a subagent, is never sent again. */
  const reportsAgain = Effect.fn("SessionMessages.reportsAgain")(function* () {
    for (const entry of port.deps.transcript.list()) {
      if (!lostReport(entry)) continue;
      const { at: _at, delivery: _delivery, engine: _engine, ...draft } = entry;
      yield* hold(draft);
    }
  });

  /** Before this engine's first work in a conversation another engine
   * worked in last, a line marks where it took the conversation up. False
   * when the line couldn't be written: it waits for Try again, and so does
   * the work. */
  const takeUp = Effect.fn("SessionMessages.takeUp")(function* () {
    const from = lastEngine(port.deps.transcript.list());
    if (from === undefined || from === port.deps.engine) return true;
    return yield* port.record(
      { kind: "switch", id: randomUUID(), at: Date.now(), from, to: port.deps.engine },
      true,
    );
  });

  /** What held the queue let go of it, as a failed engine move picked away
   * does: what waits goes now, if it can. */
  function release() {
    return drain();
  }

  /** Turn `turn`'s usage limit has nothing to wait for (no reset, no
   * fallback that took over): what it held goes now, if it can. */
  const letGo = Effect.fn("SessionMessages.letGo")(function* (turn: string) {
    if (yield* port.letGoLimit(turn)) yield* drain();
  });

  /** Stops the running turn, and never loses words: what of the person's
   * waits, a command included, goes back to their box (`returning`), as what
   * the stopped turn hadn't read of theirs does (`Turns`); what came for
   * them has no box to go back to and starts the next turn. */
  const stop = Effect.fn("SessionMessages.stop")(function* () {
    yield* Ref.update(stopCount, (count) => count + 1);
    // Stopping a turn answers what it still asks as cancelled. Helpers work
    // in the background: each row's × ends one.
    yield* port.cancelAsks(false);
    // The running turn stops now, one on its way to the engine included.
    if (yield* port.turns.running) yield* port.turns.stop();
    yield* port.lane(
      Effect.gen(function* () {
        yield* port.turns.stopped();
        for (const message of yield* waiting())
          if (fromPerson(message))
            yield* port.record({ ...message, delivery: { state: "returning" } }, true);
          // A helper's work from its parent's agent goes with the Stop:
          // nothing starts it once its engine is up.
          else if (port.deps.bound && message.kind === "matter" && message.writer)
            yield* port.record({ ...message, delivery: { state: "dropped" } }, true);
      }),
    );
  });

  /** The conversation's last turn ended at `at`: a fork reads it from the
   * engine's cache for a while after. */
  const cachedFrom = Effect.fn("SessionMessages.cachedFrom")(function* (at: number) {
    const until = at + ENGINE_CACHE_MS;
    if (until > ((yield* port.view).forkCachedUntil ?? 0))
      yield* port.set({ forkCachedUntil: until });
  });

  /** Send now (`AgentWindowRequest`): the running turn stops as Stop stops
   * it, and the person's `ids` that still wait in it start the next turn
   * (`Turns.sendNow`). What waits in the queue stays waiting, and what the
   * turn asked is answered as cancelled. With no turn running, what a usage
   * limit holds goes now, in its order, to the engine as it is. */
  const sendNow = Effect.fn("SessionMessages.sendNow")(function* (ids: readonly string[]) {
    if (!(yield* port.turns.sendNow(ids))) {
      if (ids.length > 0 && (yield* port.letGoLimit())) yield* drain();
      return;
    }
    yield* Ref.update(stopCount, (count) => count + 1);
    yield* port.cancelAsks(false);
    yield* port.lane(port.turns.stopped());
  });

  /** A box of the conversation took back the words of the person's message
   * Stop gave back: it ends `dropped`. The first box to ask has them; any
   * other finds it no longer returning, so they go back once. */
  const takeBack = Effect.fn("SessionMessages.takeBack")(function* (id: string) {
    return yield* port.lane(
      Effect.gen(function* () {
        const latest = yield* port.latest(id);
        // Given back by Stop, or still waiting in the queue and not yet on its
        // way (as while its engine gets ready): the person's Edit or Remove.
        if (
          latest?.kind !== "user" ||
          !(
            latest.delivery.state === "returning" ||
            (latest.delivery.state === "queued" && fromPerson(latest))
          )
        )
          return yield* Effect.fail(new MessageNotReturning({}));
        yield* port.record({ ...latest, delivery: { state: "dropped" } }, true);
        return takenOf(latest);
      }),
    );
  });

  /** The person's message whole, for their box to hold again (Edit, on
   * one Stop may have come before the agent read): it stays as it is. */
  const copyBack = Effect.fn("SessionMessages.copyBack")(function* (id: string) {
    const latest = yield* port.latest(id);
    if (latest?.kind !== "user" || !fromPerson(latest))
      return yield* Effect.fail(new MessageNotFound({}));
    return takenOf(latest);
  });

  /** Whether its live connection has work under way: a turn runs, the
   * engine or a subagent works in the background, something waits in the
   * queue, or the person is asked. Ending that connection would cut it. */
  const atWork = Effect.gen(function* () {
    const currentView = yield* port.view;
    return (
      (yield* port.turns.busy) ||
      currentView.background === true ||
      currentView.compacting === true ||
      // Not every engine says its own subagents work in the background.
      port.deps.transcript
        .list()
        .some((entry) => entry.kind === "tool" && entry.subagent?.state === "running") ||
      port.deps.transcript.queued().length > 0 ||
      currentView.approvals.length > 0 ||
      currentView.questions.length > 0
    );
  });

  /** Ends a connection that has nothing to do, keeping its session: the next
   * work connects again and resumes it. Nothing ends while it is at work. */
  const rest = Effect.fn("SessionMessages.rest")(function* () {
    return yield* port.lane(
      Effect.gen(function* () {
        const live = yield* port.live;
        if ((yield* port.closed) || !live || (yield* atWork)) return;
        yield* port.end(live, { how: "replaced", reason: "Nothing to do" });
      }),
    );
  });

  /** Someone signed in to its engine, or a read of who is signed in found
   * someone after one found nobody: it connects again, as whoever signed
   * in, unless its live connection is at work, which a restart would cut
   * (its turn, its subagents, its background work). A read that wrongly
   * found nobody, as while Claude renews a login, cuts nothing; work that
   * truly needed the sign-in failed already, and connects at its Try again. */
  const signedIn = Effect.fn("SessionMessages.signedIn")(function* () {
    const working = yield* port.lane(
      Effect.gen(function* () {
        return (yield* port.live) !== undefined && (yield* atWork);
      }),
    );
    if (!working) yield* port.restart("Signed in");
  });

  /** A page the agent showed (`matter_html_render`), in its running turn. One
   * the conversation couldn't save waits there with what else failed, for Try again. */
  const page = Effect.fn("SessionMessages.page")(function* (draft: PageDraft) {
    if (!(yield* port.lane(port.turns.page(draft))))
      return yield* Effect.fail(new PageNotSaved({}));
  });

  // Opened again, as after Matter's restart, a report its engine may never
  // have had connects it, to go as soon as it can.
  if (port.deps.transcript.list().some(lostReport)) yield* port.spawn(port.lane(reportsAgain()));
  return {
    discardExpired,
    send,
    fromMatter,
    uncarried,
    carried,
    firstWords,
    initCutOffHold,
    continueCutOff,
    continueTurn,
    cutOff,
    scheduled,
    limitOf,
    stillAt,
    arrive,
    drain,
    idle,
    drainOnce,
    takeUp,
    release,
    letGo,
    stop,
    cachedFrom,
    sendNow,
    takeBack,
    copyBack,
    rest,
    signedIn,
    page,
  };
});
/** The engine whose work came last in the conversation: the latest record
 * an engine wrote, or the engine a line says took it up. None before any. */
function lastEngine(entries: readonly Entry[]): EngineId | undefined {
  for (const entry of entries.toReversed()) {
    // A subagent's work may be on another engine, which took nothing up.
    if ("parent" in entry && entry.parent) continue;
    switch (entry.kind) {
      case "switch":
        return entry.to;
      case "agent":
      case "thought":
      case "tool":
      case "plan":
      case "proposal":
      case "compaction":
      case "page":
        return entry.engine;
    }
  }
  return undefined;
}

/** The person's message as their box takes it back: its words, what it
 * quoted, the records of its copies and its gluons. */
function takenOf(message: Extract<Entry, { kind: "user" }>): TakenBack {
  const { text, context, attachments, gluons } = message;
  return {
    text,
    ...(context ? { context } : {}),
    ...(attachments ? { attachments } : {}),
    ...(gluons ? { gluons } : {}),
  };
}

/** Matter's report of a subagent's work its engine ended under before saying
 * whether it took it (`SessionMessages.reportsAgain`). */
const lostReport = (entry: Entry): entry is Extract<Entry, { kind: "matter" }> =>
  entry.kind === "matter" &&
  entry.report !== undefined &&
  entry.ended?.state !== "asks" &&
  entry.delivery.state === "unknown";
