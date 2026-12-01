import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import {
  type Entry,
  invalidEntry,
  type MessageDraft,
  type QueuedEntry,
  type QueuePlace,
} from "../../home/transcript.ts";
import { type Use, usedFor } from "../drivers/engine.ts";
import { CHECKPOINT_MS } from "../engine-session.ts";
import { queuedEntry } from "../turns.ts";
import { isQueued } from "../view.ts";
import type { SessionError } from "./failures.ts";
import { makeSessionJournal } from "./journal.ts";
import type { SessionState } from "./state.ts";

interface Port
  extends Pick<
    SessionState,
    | "deps"
    | "scope"
    | "unread"
    | "lane"
    | "spawn"
    | "set"
    | "updateSession"
    | "live"
    | "view"
    | "title"
  > {
  cancelAsks(all: boolean): Effect.Effect<void>;
  drain(): Effect.Effect<void, SessionError>;
  open(): Effect.Effect<void, SessionError>;
}

/** The conversation's records and its queue, which is records waiting: every
 * write's one way in, where each waiting message's place comes from, and
 * what the window shows waiting. */
export const makeSessionRecords = Effect.fn("SessionRecords.make")(function* (port: Port) {
  /** The last place handed out in the queue. */
  const lastPlace = yield* Ref.make(0);
  /** Matter's messages refused as unkeepable, by ID, until the problem line
   * saying so is written: main hears of each then, whichever write it is. */
  const refusals = yield* Ref.make<ReadonlySet<string>>(new Set());
  const checkpoint = yield* Ref.make<Fiber.Fiber<void> | undefined>(undefined);
  /** Each person's message waiting, by ID, with the use of its engine their
   * Send made, beside it in memory alone: what a start readies the engine
   * for (`carried`), until a readying fails for it (`spend`). */
  const uses = yield* Ref.make<ReadonlyMap<string, Use>>(new Map());
  /** The last of the engine's own output outside Matter's turns marked as read. */
  const markedOwn = yield* Ref.make<string | undefined>(undefined);
  const markSeen = (id: string) =>
    port.spawn(
      port.lane(port.updateSession((file) => ({ ...file, seen: id }))).pipe(Effect.ignore),
    );
  /** Writes an entry to the conversation, every write's one way in. What the
   * engine said or did outside any turn Matter started (it answered a message
   * another session sent it, say), and what the person typed in another of
   * its clients, is the session's own: once written as the conversation's
   * latest, the session has read to it, as at a turn's end, so taking the
   * session up again never tells it its own words. */
  const put = Effect.fn("SessionRecords.put")(function* (entry: Entry) {
    yield* port.deps.transcript.put(entry);
    if ((yield* Ref.get(port.unread)) !== undefined || entry.id === (yield* Ref.get(markedOwn)))
      return;
    const own =
      entry.kind === "user"
        ? entry.remote === true
        : (entry.kind === "agent" || entry.kind === "tool") &&
          entry.turn === null &&
          entry.engine === port.deps.engine;
    if (!own) return;
    // A late word on an older entry keeps its place: the mark never goes back.
    if (port.deps.transcript.list().at(-1)?.id !== entry.id) return;
    yield* Ref.set(markedOwn, entry.id);
    yield* markSeen(entry.id);
  });
  /** A durable entry is written: shown, and main hears that Matter's message,
   * or the line refusing one, or the person's message, waiting or on its way,
   * is in the conversation and can be let go. */
  const written = Effect.fn("SessionRecords.written")(function* (entry: Entry) {
    // Acknowledgement carries the written queue, even before the subscription fiber runs.
    if (entry.kind === "user" || entry.kind === "matter") yield* showQueue();
    port.deps.entries([entry]);
    if (entry.kind === "matter" || (yield* refused(entry.id))) port.deps.reported(entry.id);
    if (entry.kind !== "user" && entry.kind !== "matter") return;
    // One that went nowhere, or may have, lets the next go, as a turn's end
    // does: one that started no turn has none.
    const { state } = entry.delivery;
    if (state === "rejected" || state === "dropped" || state === "returning" || state === "unknown")
      yield* port.spawn(port.drain());
    // Kept once: as it came to wait, or as it went straight into the turn.
    if (
      entry.kind === "user" &&
      (entry.delivery.state === "queued" ||
        (entry.delivery.state === "sending" && entry.delivery.steered))
    )
      port.deps.kept(entry.id);
  });
  const journal = yield* makeSessionJournal({
    put,
    written,
    problem: (problem) => port.set({ transcriptProblem: problem }),
    queued: Effect.suspend(() => showQueue()),
  });
  /** The latest record under `id`: one that waits to be written is newer than the file's. */
  const latest = (id: string) =>
    journal.pending.pipe(Effect.map((pending) => pending.get(id) ?? port.deps.transcript.get(id)));
  /** Records an entry. A durable one is written now and shown once written,
   * so the window never shows what reopening would lose; streaming text is
   * shown as it grows and written at the next checkpoint. A failed write
   * stops sending until Try again writes everything that failed. */
  /** The lines of calls the person allowed, by their records' IDs, which a
   * call's record takes once it runs (`goneAhead`). */
  const lines = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
  /** The person allowed `call`, whose approval read `line`. */
  const goneAhead = (call: string, line: string) =>
    Ref.update(lines, (now) => new Map(now).set(call, line));
  const record = Effect.fn("SessionRecords.record")(function* (given: Entry, durable: boolean) {
    // The line is the call's own once it runs or ran, and never before: a
    // call declined, withdrawn or refused before it ran keeps its tool's title.
    const line = given.kind === "tool" ? (yield* Ref.get(lines)).get(given.id) : undefined;
    const entry: Entry =
      given.kind === "tool" &&
      line !== undefined &&
      given.described === undefined &&
      (given.status === "in_progress" || given.status === "completed")
        ? { ...given, described: line }
        : given;
    // A finished call keeps its line on its record, which every later one copies.
    if (line !== undefined && entry.kind === "tool" && entry.status === "completed")
      yield* Ref.update(lines, (now) => new Map([...now].filter(([id]) => id !== entry.id)));
    // A turn's end is recorded once, when it settles: the next message can go,
    // and nothing it asked can still be answered.
    if (entry.kind === "turn") {
      yield* port.cancelAsks(false);
      yield* port.spawn(port.drain());
      // A session that has yet to read what it missed has the turn, not what came before it.
      if ((yield* Ref.get(port.unread)) === undefined) yield* markSeen(entry.id);
    }
    if (durable) return yield* journal.record(entry);
    port.deps.entries([entry]);
    yield* journal.stage(entry);
    if (!(yield* Ref.get(checkpoint))) {
      const timer = yield* Effect.sleep(CHECKPOINT_MS).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            yield* Ref.set(checkpoint, undefined);
            yield* port.lane(journal.flush);
          }),
        ),
        Effect.forkIn(port.scope),
      );
      yield* Ref.set(checkpoint, timer);
    }
    return true;
  });
  const cancelCheckpoint = Effect.fn("SessionRecords.cancelCheckpoint")(function* () {
    const timer = yield* Ref.getAndSet(checkpoint, undefined);
    if (timer) yield* Fiber.interrupt(timer);
  });
  /** Writes what failed, in order; once all of it is written, sending resumes. */
  const retryWrites = Effect.fn("SessionRecords.retryWrites")(function* () {
    if (yield* port.lane(journal.rewrite)) yield* port.drain();
  });
  const note = Effect.fn("SessionRecords.note")(function* (tone: "info" | "problem", text: string) {
    yield* record({ kind: "note", id: randomUUID(), at: Date.now(), text, tone }, true);
  });
  /** Shows what waits to start a turn: the queue as written, then what waits
   * for Try again to write it, so nothing the person sent looks gone. */
  const showQueue = Effect.fn("SessionRecords.showQueue")(function* (): Effect.fn.Return<void> {
    const written = port.deps.transcript.queued();
    const unwritten = [...(yield* journal.pending).values()].flatMap((entry) =>
      isQueued(entry) && !written.some((queued) => queued.id === entry.id) ? [entry] : [],
    );
    yield* port.set({ queued: [...written, ...unwritten] });
  });

  /** What waits to start a turn, in order, the latest of each. */
  const waiting = Effect.fn("SessionRecords.waiting")(function* (): Effect.fn.Return<
    QueuedEntry[]
  > {
    const pending = yield* journal.pending;
    return port.deps.transcript.queued().flatMap((entry) => {
      const latest = pending.get(entry.id) ?? port.deps.transcript.get(entry.id);
      return latest && isQueued(latest) ? [latest] : [];
    });
  });

  /** The person's use their messages waiting carry, the first one's, with
   * every one that carries one: none once none does. */
  const carried = Effect.fn("SessionRecords.carried")(function* () {
    const queued = new Set((yield* waiting()).map((entry) => entry.id));
    // A message gone from the queue took its use with it.
    const held = yield* Ref.updateAndGet(
      uses,
      (all) => new Map([...all].filter(([id]) => queued.has(id))),
    );
    const ids = [...held.keys()];
    const first = ids[0];
    return first === undefined ? undefined : { use: held.get(first) as Use, ids };
  });
  /** A readying failed for what waits now: its messages stay, and their uses
   * are spent, so only the person's next use readies again. */
  const spend = Effect.fn("SessionRecords.spend")(function* () {
    const ids = new Set((yield* waiting()).map((entry) => entry.id));
    yield* Ref.update(uses, (held) => new Map([...held].filter(([id]) => !ids.has(id))));
  });

  /** Whether `id` is Matter's message refused as unkeepable, which it stops
   * being as its refusal line is written. */
  const refused = (id: string) =>
    Ref.modify(refusals, (ids) => [ids.has(id), new Set([...ids].filter((kept) => kept !== id))]);

  /** Writes a message in the conversation's queue, where it waits until the
   * engine is ready and idle (its caller drains after the lane), a quit, a
   * crash and a switch of engine included; connecting, if the engine isn't.
   * `first`: it waits ahead of everything waiting. One the conversation
   * couldn't read back is refused at once: Matter's own with a line saying
   * so, the person's back to the window. */
  const hold = Effect.fn("SessionRecords.hold")(function* (
    draft: MessageDraft,
    first = false,
  ): Effect.fn.Return<void, SessionError> {
    if (!said(draft)) return;
    const entry = queuedEntry(draft, yield* first ? front() : place());
    const problem = invalidEntry(entry);
    if (problem && draft.kind === "matter") return yield* refuse(draft, problem);
    if (problem)
      return port.deps.kept(entry.id, {
        code: "TRANSCRIPT_RECORD_INVALID",
        message: "The message wasn't sent, as Matter couldn't read it back.",
        report: problem,
      });
    yield* record(entry, true);
    // The person's message (a schedule's run and a quark's send are theirs)
    // carries their use of the engine; Matter's own doesn't.
    if (draft.kind === "user")
      yield* Ref.update(uses, (held) => new Map(held).set(entry.id, usedFor("send")));
    // Stopped for a choice, it connects again only once the person makes it.
    if (!(yield* port.live) && (yield* port.view).connection.state !== "needsChoice")
      yield* port.spawn(port.open());
  });

  /** Matter's message that can't be kept: a problem line in the conversation
   * says so under the message's own ID, so main lets it go and the same
   * message sent again isn't said twice. */
  const refuse = Effect.fn("SessionRecords.refuse")(function* (
    message: Extract<MessageDraft, { kind: "matter" }>,
    problem: string,
  ) {
    port.deps.log(`a message from Matter wasn't kept: ${problem}`);
    const text = `A message from Matter to ${port.title} wasn't kept, as Matter couldn't read it back.`;
    const entry: Entry = { kind: "note", id: message.id, at: Date.now(), text, tone: "problem" };
    yield* Ref.update(refusals, (ids) => new Set(ids).add(message.id));
    yield* record(entry, true);
  });

  /** A place before everything waiting: what Send now sends goes first. */
  const front = Effect.fn("SessionRecords.front")(function* (): Effect.fn.Return<QueuePlace> {
    const first = (yield* waiting())[0]?.delivery.position[0];
    return { position: [first === undefined ? Date.now() : first - 1] };
  });

  /** The place after everything waiting now, for a message to wait at. */
  const place = Effect.fn("SessionRecords.place")(function* (): Effect.fn.Return<QueuePlace> {
    const last = (yield* waiting()).at(-1);
    // Handed out one at a time, so two messages sent at once never share one.
    const first = Math.max(
      Date.now(),
      last ? (last.delivery.position[0] ?? 0) + 1 : 0,
      (yield* Ref.get(lastPlace)) + 1,
    );
    yield* Ref.set(lastPlace, first);
    return { position: [first] };
  });
  return {
    journal,
    latest,
    record,
    goneAhead,
    cancelCheckpoint,
    retryWrites,
    note,
    showQueue,
    waiting,
    carried,
    spend,
    hold,
    place,
    front,
  };
});

/** Whether a message says anything: words, or the person's attachments, items or gluons. */
export const said = (draft: MessageDraft) =>
  draft.text.trim() !== "" ||
  Boolean(draft.context?.length || draft.gluons?.length) ||
  (draft.kind === "user" && Boolean(draft.attachments?.length));
