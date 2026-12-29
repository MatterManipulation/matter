import { randomUUID } from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Semaphore from "effect/Semaphore";
import type { Entry } from "../home/transcript.ts";
import type { AgentWindowRequest } from "../sdk/agent-controls.ts";
import { MODEL_OPTION } from "../sdk/agent-state.ts";
import type { Attachment } from "../sdk/attachments.ts";
import { matterFailureOf } from "../sdk/coded-error.ts";
import type { ContextItem } from "../sdk/context-items.ts";
import type { Problem } from "../sdk/errors.ts";
import type { GluonRef } from "../sdk/gluons.ts";
import type { Conversation } from "./conversation.ts";
import type { ConversationError } from "./conversation-failures.ts";
import { FeedClosed } from "./conversation-failures.ts";
import type { EngineSession } from "./engine-session.ts";
import { keepEntry, makePlaces } from "./view.ts";

/** What a conversation's news and messages need of its session. */
type FedSession = Pick<EngineSession, "view" | "transcript" | "open" | "send">;
/** What a conversation's window asks of its session. */
type WindowSession = FedSession &
  Pick<
    EngineSession,
    | "stop"
    | "sendNow"
    | "retryWrites"
    | "setOption"
    | "reconnect"
    | "load"
    | "leave"
    | "close"
    | "release"
    | "continueCutOff"
  >;

/** What one batch of a conversation's news says: the records it changed, and
 * the place of each in the journal (`makePlaces`). */
export interface FeedNews {
  seq: number;
  /** The feed that numbers it. */
  feed: string;
  entries?: Entry[];
  places?: Record<string, number>;
  /** Where the text of each long reply and thought that only grew since it was
   * last told goes on. */
  grown?: Record<string, number>;
}

/** How long a text is before pages are sent only what it gained. Sent whole
 * again it costs next to nothing while compression still sees the last time,
 * 32 KB back: this is 24 KB at three bytes a letter, or three answers at once. */
export const GROWN_FROM = 8_192;

/** The person's message, as their box sends it. */
export interface PersonMessage {
  id: string;
  text: string;
  context?: ContextItem[];
  gluons?: GluonRef[];
  attachments?: Attachment[];
}

/**
 * What one conversation tells and takes, Matter's agent's and each of a quark's
 * agents' alike: its news, numbered so a snapshot and the changes after it
 * never overlap, gathered from its first hook on, before its session is even
 * made, since loading one already says what waits in it; and its messages on
 * their way, by ID, so a send of the same ID shares its acknowledgement.
 */
export const makeConversationFeed = Effect.fn("ConversationFeed.make")(function* (deps: {
  /** Pushed at most this often: the conversation paints at this rate anyway. */
  emitMs: number;
  /** None until its first engine: news waits for it. */
  session(): FedSession | undefined;
  /** Only bounded in-memory reads and synchronous publication: no waits or forks. */
  emit(news: FeedNews): Effect.Effect<void, ConversationError>;
}) {
  const seq = yield* Ref.make(0);
  const placed = makePlaces();
  /** This feed's own name: another's numbers and places say nothing of these. */
  const feed = randomUUID();
  /** The news each record was last told with. */
  const told = new Map<string, number>();
  /** The text each of the turn's replies and thoughts was last told with. */
  const texts = new Map<string, string>();
  const grownOf = (entries: readonly Entry[]) => {
    const grown: Record<string, number> = {};
    for (const entry of entries) {
      if (entry.kind !== "agent" && entry.kind !== "thought") continue;
      const before = texts.get(entry.id);
      texts.set(entry.id, entry.text);
      if (entry.text.length < GROWN_FROM) continue;
      if (before === undefined || !entry.text.startsWith(before)) continue;
      // Half an emoji doesn't cross the wire: it is told again with its other half.
      const cut = /[\uD800-\uDBFF]/.test(before.slice(-1));
      grown[entry.id] = cut ? before.length - 1 : before.length;
    }
    if (entries.some(({ kind }) => kind === "turn")) texts.clear();
    return grown;
  };
  const entriesDue = yield* Ref.make(new Map<string, Entry>());
  const due = yield* Ref.make(false);
  const keeping = yield* Ref.make(new Map<string, Deferred.Deferred<void, ConversationError>>());
  const timer = yield* FiberHandle.make();
  const writes = yield* Semaphore.make(1);
  const acknowledged = yield* Ref.make(
    new Map<Deferred.Deferred<void, ConversationError>, Problem | undefined>(),
  );
  // Wake-ups coalesce; the Ref keeps every acknowledgement, including one
  // arriving while a flush yields. A streaming engine cannot flood the queue.
  const notices = yield* Effect.acquireRelease(Queue.dropping<void>(1), Queue.shutdown);
  const spawn = <A, E>(work: Effect.Effect<A, E>) =>
    work.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Conversation feed background work failed", cause),
      ),
      Effect.forkIn(yieldScope, { startImmediately: true }),
      Effect.asVoid,
    );
  const yieldScope = yield* Effect.scope;
  /** Entries, state and sequence publish together. This bounded read has no
   * async work: automatic scheduler yields must not split the batch or let
   * a snapshot count news before it was published. */
  const emit = Effect.fn("ConversationFeed.emit")(
    function* () {
      const session = deps.session();
      if (!(yield* Ref.get(due)) || !session) return;
      const entries = [...(yield* Ref.get(entriesDue)).values()];
      const placesNow = placed(yield* session.transcript());
      const places = Object.fromEntries(
        entries.flatMap(({ id }) => {
          const place = placesNow.get(id);
          return place === undefined ? [] : [[id, place]];
        }),
      );
      const next = yield* Ref.updateAndGet(seq, (value) => value + 1);
      for (const { id } of entries) told.set(id, next);
      yield* Ref.set(entriesDue, new Map());
      yield* Ref.set(due, false);
      const grown = grownOf(entries);
      yield* deps.emit({
        seq: next,
        feed,
        ...(entries.length ? { entries, places } : {}),
        ...(Object.keys(grown).length ? { grown } : {}),
      });
    },
    Effect.provideService(References.PreventSchedulerYield, true),
  );
  const flush = Effect.fn("ConversationFeed.flush")(function* () {
    yield* FiberHandle.clear(timer);
    yield* emit();
  });
  const resume = Effect.fn("ConversationFeed.resume")(function* () {
    if (!(yield* Ref.get(due)) || !deps.session()) return;
    yield* FiberHandle.run(
      timer,
      Effect.sleep(deps.emitMs).pipe(
        Effect.andThen(emit),
        Effect.catchCause((cause) => Effect.logWarning("Conversation news failed", cause)),
      ),
      { onlyIfMissing: true },
    );
  });
  // Journal hooks are synchronous. They only record news or enqueue an
  // acknowledgement; their owning scope runs every asynchronous consequence.
  const changed = () => {
    due.ref.current = true;
    Queue.offerUnsafe(notices, undefined);
  };
  const entries = (entries: Entry[]) => {
    const next = new Map(entriesDue.ref.current);
    for (const entry of entries) keepEntry(next, entry);
    entriesDue.ref.current = next;
    changed();
  };
  const settle = (id: string, problem?: Problem) => {
    const done = keeping.ref.current.get(id);
    if (!done) return;
    const next = new Map(keeping.ref.current);
    next.delete(id);
    keeping.ref.current = next;
    acknowledged.ref.current = new Map(acknowledged.ref.current).set(done, problem);
    Queue.offerUnsafe(notices, undefined);
  };
  yield* Effect.forever(
    Effect.gen(function* () {
      yield* Queue.take(notices);
      const ready = yield* Ref.getAndSet(
        acknowledged,
        new Map<Deferred.Deferred<void, ConversationError>, Problem | undefined>(),
      );
      if (!ready.size) return yield* resume();
      // News goes before "kept", so its agent no longer reads as settled.
      yield* flush().pipe(
        Effect.catchCause((cause) => Effect.logWarning("Publishing kept messages failed", cause)),
      );
      for (const [done, problem] of ready)
        yield* problem
          ? Deferred.fail(
              done,
              // What keeping it failed with, raised again from its record.
              matterFailureOf({
                code: problem.code ?? "MESSAGE_NOT_KEPT",
                message: problem.message,
                ...(problem.guidance ? { guidance: problem.guidance } : {}),
              }),
            )
          : Deferred.succeed(done, undefined);
    }),
  ).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Conversation notifications failed", cause)),
    Effect.forkScoped,
  );
  /** An ID shares its acknowledgement, including while its write is pending. */
  const keep = Effect.fn("ConversationFeed.keep")(function* (
    id: string,
    put: (session: FedSession) => Effect.Effect<void, ConversationError>,
  ) {
    const session = deps.session();
    if (!session)
      return yield* Effect.die(new Error("A message reached a conversation with no session."));
    const registered = yield* writes.withPermit(
      Effect.gen(function* () {
        const pending = (yield* Ref.get(keeping)).get(id);
        if (pending) return { done: pending, put: false };
        if ((yield* session.transcript()).some((entry) => entry.id === id)) return undefined;
        const done = yield* Deferred.make<void, ConversationError>();
        yield* Ref.update(keeping, (all) => new Map(all).set(id, done));
        return { done, put: true };
      }),
    );
    if (!registered) return;
    const { done } = registered;
    if (!registered.put) return yield* Deferred.await(done);
    yield* put(session).pipe(
      Effect.onError((cause) =>
        Effect.gen(function* () {
          yield* Deferred.failCause(done, cause);
          yield* Ref.update(keeping, (all) => {
            const next = new Map(all);
            if (next.get(id) === done) next.delete(id);
            return next;
          });
        }),
      ),
    );
    // A queued message connects on the engine the conversation runs on now.
    const current = deps.session();
    if (current) yield* spawn(current.open());
    const problem = (yield* session.view).transcriptProblem;
    if (problem && (yield* Ref.get(keeping)).get(id) === done) {
      settle(id, {
        code: "AGENT_JOURNAL_FAILED",
        message: "Matter couldn't save this conversation.",
        guidance: "Choose Try again once the disk has room; the message waits to be written.",
      });
    }
    return yield* Deferred.await(done);
  });
  const person = (message: PersonMessage) =>
    keep(message.id, (session) =>
      session.send({
        id: message.id,
        text: message.text,
        ...(message.attachments ? { attachments: message.attachments } : {}),
        ...(message.context?.length ? { context: message.context } : {}),
        ...(message.gluons?.length ? { gluons: message.gluons } : {}),
      }),
    );
  const close = Effect.fn("ConversationFeed.close")(function* (reason: string) {
    const pending = yield* Ref.getAndSet(
      keeping,
      new Map<string, Deferred.Deferred<void, ConversationError>>(),
    );
    const ready = yield* Ref.getAndSet(
      acknowledged,
      new Map<Deferred.Deferred<void, ConversationError>, Problem | undefined>(),
    );
    for (const done of [...pending.values(), ...ready.keys()])
      yield* Deferred.fail(done, new FeedClosed({ reason }));
  });
  yield* Effect.addFinalizer(() => close("The conversation ended"));
  /** Where a snapshot of the whole journal stands: its number in this feed's
   * news, the place of each of its records, and the news that last told it. */
  const at = (journal: readonly Entry[]) =>
    Effect.map(Ref.get(seq), (seq) => {
      // The journal has text being written only as of its last checkpoint, so
      // whoever reads it needs the next news whole.
      texts.clear();
      return {
        seq,
        feed,
        places: Object.fromEntries(placed(journal)),
        told: Object.fromEntries(told),
      };
    });
  return { at, entries, changed, settle, resume, flush, keep, person, close };
});
export type ConversationFeed = Effect.Success<ReturnType<typeof makeConversationFeed>>;

/** Tries refused journal writes in order, then a connection that failed. */
export const retryIn = Effect.fn("Conversation.retry")(function* (
  session: Pick<EngineSession, "view" | "retryWrites" | "open">,
) {
  yield* session.retryWrites();
  if ((yield* session.view).connection.state === "failed") yield* session.open();
});

/** What a window asks of the conversation it shows. */
export const windowRequest = Effect.fn("Conversation.windowRequest")(function* <
  S extends WindowSession,
>(request: AgentWindowRequest, of: { conversation: Conversation<S>; feed: ConversationFeed }) {
  const session = yield* of.conversation.chosen();
  switch (request.op) {
    case "send": {
      const { op: _op, ...message } = request;
      return yield* of.feed.person(message);
    }
    case "stop":
      return yield* session.stop();
    case "send-now":
      return yield* session.sendNow(request.messages);
    case "retry":
      return yield* retryIn(session);
    case "set-option":
      return yield* session.setOption(request.option, request.value);
    case "switch-engine":
      // A model given goes with the move, saved for that engine's session as
      // a fallback's is (`takeOver`, limits.ts); on its own engine it is a pick.
      if (request.model !== undefined && request.engine === (yield* session.view).engine)
        return yield* session.setOption(MODEL_OPTION, request.model);
      if (request.model !== undefined)
        yield* of.conversation.keepChoice(request.engine, MODEL_OPTION, request.model);
      return yield* of.conversation.selection.choose(request.engine);
    case "reconnect":
      return yield* session.reconnect();
    default:
      return request satisfies never;
  }
});
