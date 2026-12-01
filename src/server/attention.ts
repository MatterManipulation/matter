import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { publicEntry } from "../agent/public-agent.ts";
import type { AgentView } from "../agent/view.ts";
import type { DeskService } from "../contract/desk.ts";
import { Connections } from "../door/connections.ts";
import { DeskEvents } from "../door/desk-events.ts";
import { ViewPreferences } from "../home/preferences.ts";
import type { Entry } from "../home/transcript.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import type { AgentEntry } from "../sdk/agent-entries.ts";
import { questionTitle } from "../sdk/agent-questions.ts";
import type { ConfirmationRequest } from "../sdk/confirmations.ts";
import type { ConversationAddress } from "../sdk/conversations.ts";
import type { ShownConversation } from "../sdk/desktop.ts";
import { notifyParts } from "../sdk/preferences.ts";
import { answerOf, answerStart } from "../sdk/turn-answer.ts";

/** One thing waiting for the person, as a notification names it. */
interface Waiting {
  id: string;
  /** Who asks: a quark's title, Matter, or the agent's engine. */
  from: string;
  title: string;
}

/** A turn that ended while the person was away, as the done notice names it. */
export interface Finished {
  id: string;
  /** Who worked: the engine, or a quark and its agent. */
  from: string;
  /** How its answer starts; empty when it said nothing. */
  answer: string;
  /** Why it stopped, when it failed. */
  failed?: string;
  /** The conversation it ended in, which a notice opens. */
  conversation: ConversationAddress;
}

/** How long a source's agents must all stay quiet before it tells: a hand-off
 * between a quark's agents, or an update that comes in pieces, starts the next
 * agent well within it. */
export const QUIET_MS = 3_000;

/** The most of an answer a notification shows. */
const ANSWER_SHOWN = 140;

/** What a notice of a turn that ended says: how its answer starts, or why it stopped. */
function finishedLine(turn: Pick<Finished, "answer" | "failed">): string {
  if (turn.failed === undefined) return turn.answer || "Done";
  return turn.failed
    ? `Stopped: ${turn.failed}`.slice(0, ANSWER_SHOWN)
    : "Stopped before finishing. Open to see why.";
}

/**
 * Reads one agent's records as they come and says which turns just ended,
 * with how each one's answer starts, the answer the conversation keeps in
 * view (`answerOf`). An agent's turns never overlap, so it holds the one
 * that runs, from its `start` record to its end: a record of a turn that
 * already ended is kept nowhere, and a conversation read again whole says
 * nothing it said before. Only turns that ended since
 * it began reading are news; a turn the person stopped, one Matter ended as
 * it quit, or one that never started (a message the engine refused), isn't.
 */
export function endedTurns(since: number) {
  /** The turn running: its words and calls so far, by ID, a record replaced keeping its place. */
  let open: { id: string; records: Map<string, AgentEntry> } | undefined;
  /** The turns already told, by ID, so a conversation read again whole says
   * nothing twice whatever the clock did: only those that ended since
   * reading began, never the history before it. */
  const told = new Set<string>();
  return (entries: readonly Entry[]): Pick<Finished, "id" | "answer" | "failed">[] => {
    const ended: Pick<Finished, "id" | "answer" | "failed">[] = [];
    for (const entry of entries) {
      if (entry.kind === "start") open = { id: entry.turn, records: new Map() };
      else if ((entry.kind === "agent" || entry.kind === "tool") && entry.turn === open?.id)
        open.records.set(entry.id, publicEntry(entry));
      else if (entry.kind === "turn") {
        const turn = entry.id === open?.id ? open : undefined;
        if (turn) open = undefined;
        if (!turn || entry.at < since || told.has(entry.id)) continue;
        if (entry.outcome !== "completed" && entry.outcome !== "failed") continue;
        told.add(entry.id);
        ended.push({
          id: entry.id,
          answer: answerStart(answerOf([...turn.records.values()])).slice(0, ANSWER_SHOWN),
          ...(entry.outcome === "failed" ? { failed: entry.reason ?? "" } : {}),
        });
      }
    }
    return ended;
  };
}

/** What attention needs of the desktop: the Dock, the system's
 * notifications, and Matter's window drawn forward (`DESK.calls.attention`). */
export class AttentionDesk extends Context.Service<AttentionDesk, DeskService<"attention">>()(
  "@matter/AttentionDesk",
) {}

/** A notification posted, by the id it was posted under. */
type Posted = string;

interface Held {
  readonly confirmations: readonly Waiting[];
  readonly fromAgent: readonly Waiting[];
  /** What was waiting at the last look: only what is new is told. */
  readonly known: ReadonlySet<string>;
  /** Each notification posted for what waits, with what it names. */
  readonly posted: readonly { readonly note: Posted; readonly names: readonly string[] }[];
  /** Turns that ended while the person was away, until they look, each with
   * where it was and its notification when one was posted. */
  readonly finished: ReadonlyMap<
    string,
    { readonly note: Posted | undefined; readonly conversation: ConversationAddress }
  >;
}

/**
 * How attention reaches the person: Matter's window, whether some connection
 * has their focus, its pages and the person's choice of how to be told read
 * here, and the system's notifications posted through the desk, each under an id of its own. What a
 * notification opens is kept here by that id until it closes; its click comes
 * back as the desk's event, and opens it.
 */
const toThePerson = Effect.gen(function* () {
  const desk = yield* AttentionDesk;
  const events = yield* DeskEvents;
  const connections = yield* Connections;
  const states = yield* QuarkStates;
  const preferences = yield* ViewPreferences;
  const opens = yield* Ref.make<ReadonlyMap<string, Effect.Effect<void>>>(new Map());
  const forget = (id: string) =>
    Ref.update(opens, (now) => new Map([...now].filter(([each]) => each !== id)));
  /** A conversation as the window opens it; none for a quark no longer installed. */
  const shownConversation = (conversation: ConversationAddress) =>
    Effect.map(Ref.get(states.installed), (installed): ShownConversation | undefined => {
      if (conversation.kind === "matter") return { kind: "matter" };
      if (conversation.kind !== "quark") return undefined;
      const quark = installed.find((each) => each.installation === conversation.installation);
      return (
        quark && { kind: "quark", installation: conversation.installation, key: conversation.key }
      );
    });
  yield* events.notifications.pipe(
    Stream.runForEach(({ id, act }) =>
      act === "closed"
        ? forget(id)
        : Effect.flatMap(Ref.get(opens), (now) => now.get(id) ?? Effect.void),
    ),
    Effect.forkScoped,
  );
  return {
    /** Whether the person is looking at Matter, on any connection. */
    focused: Effect.sync(connections.focused),
    /** How the person chose to be told while Matter isn't in front, read each time. */
    told: preferences.value("notify"),
    /** Posts a notification; `opened` runs when the person clicks it. */
    notify: (note: { title: string; body: string }, opened: Effect.Effect<void>) =>
      Effect.gen(function* () {
        const id: Posted = randomUUID();
        yield* Ref.update(opens, (now) => new Map([...now, [id, opened]]));
        yield* desk.notify(id, note);
        return id;
      }),
    close: (note: Posted | undefined) =>
      note === undefined ? Effect.void : Effect.andThen(forget(note), desk.close(note)),
    /** Brings Matter's window forward on what waits, at `id` when one was named. */
    show: (id: string | null) =>
      Effect.andThen(
        Effect.sync(() => connections.window()?.push("matter.onShowWaiting", id)),
        desk.front,
      ),
    /** Brings Matter's window forward on a conversation. */
    open: (conversation: ConversationAddress) =>
      Effect.flatMap(shownConversation(conversation), (shown) =>
        Effect.andThen(
          Effect.sync(
            () => shown && connections.window()?.push("matter.onShowConversation", shown),
          ),
          desk.front,
        ),
      ),
    /** Plays one of Matter's two sounds: a turn finished, or something needs the person. */
    sound: (sound: "finished" | "needs") =>
      Effect.sync(() => connections.everyone("matter.onSound", sound)),
    /** A turn ended while the person looks at Matter: its card, where they chose cards. */
    card: (turn: Finished) =>
      Effect.gen(function* () {
        const conversation = yield* shownConversation(turn.conversation);
        if (conversation && notifyParts(yield* preferences.value("notify")).notification)
          connections.everyone("matter.onFinished", {
            id: turn.id,
            from: turn.from,
            line: finishedLine(turn),
            conversation,
          });
      }),
  };
});

/**
 * What waits for the person, kept in front of them while Matter isn't: the
 * Dock icon counts it, and what newly arrives while Matter's window isn't
 * focused is told as the person chose (`told`): it draws them to Matter and
 * posts one notification, closed again once it is answered or withdrawn,
 * plays a sound, both, or neither, the count alone saying it. Clicking a
 * notification brings Matter forward on that request. A turn that ends while
 * they look at Matter goes to `card`, which shows it where they chose that.
 * Main's two owners of what waits, the confirmation queue and the agent, with
 * its approvals and questions, report here; neither is answered from here.
 */
export class Attention extends Context.Service<
  Attention,
  {
    /** A turn ended: while the person isn't looking at Matter, it counts on
     * the Dock until they come back, told as they chose; while they look, it
     * goes to the card. */
    readonly finished: (turn: Finished) => Effect.Effect<void>;
    /** The person is looking at Matter: what ended meanwhile is seen. */
    readonly looked: Effect.Effect<void>;
    /** A quark was removed: its agents' notices go with it, as their conversations did. */
    readonly removed: (installed: (installation: string) => boolean) => Effect.Effect<void>;
    readonly confirmations: (requests: readonly ConfirmationRequest[]) => Effect.Effect<void>;
    readonly agent: (view: AgentView | null) => Effect.Effect<void>;
  }
>()("@matter/Attention") {
  static readonly layer = Layer.effect(
    Attention,
    Effect.gen(function* () {
      const desk = yield* AttentionDesk;
      const person = yield* toThePerson;
      const held = yield* SubscriptionRef.make<Held>({
        confirmations: [],
        fromAgent: [],
        known: new Set(),
        posted: [],
        finished: new Map(),
      });
      /** Counts what waits, closes what no longer does, and tells what is new. */
      const update = Effect.gen(function* () {
        const now = yield* SubscriptionRef.get(held);
        const waiting = [...now.confirmations, ...now.fromAgent];
        const ids = new Set(waiting.map((item) => item.id));
        yield* desk.badge(waiting.length + now.finished.size);
        const gone = now.posted.filter(({ names }) => !names.some((id) => ids.has(id)));
        yield* Effect.forEach(gone, ({ note }) => person.close(note), { discard: true });
        const fresh = waiting.filter((item) => !now.known.has(item.id));
        yield* SubscriptionRef.update(held, (then) => ({
          ...then,
          known: ids,
          posted: then.posted.filter((each) => !gone.includes(each)),
        }));
        if (!fresh.length || (yield* person.focused)) return;
        const told = yield* person.told;
        if (told === "off") return;
        yield* desk.attend;
        if (told === "sound" || told === "both") yield* person.sound("needs");
        if (told === "sound") return;
        // Several at once read as one notification, opening on the oldest.
        const [first] = fresh;
        const note =
          fresh.length === 1 && first
            ? yield* person.notify({ title: first.from, body: first.title }, person.show(first.id))
            : yield* person.notify(
                { title: "Matter", body: `${fresh.length} things need your answer` },
                person.show(null),
              );
        const names = fresh.map((item) => item.id);
        yield* SubscriptionRef.update(held, (then) => ({
          ...then,
          posted: [...then.posted, { note, names }],
        }));
      });
      return {
        finished: (turn) =>
          Effect.gen(function* () {
            if ((yield* SubscriptionRef.get(held)).finished.has(turn.id)) return;
            if (yield* person.focused) return yield* person.card(turn);
            const told = yield* person.told;
            if (told !== "off") yield* desk.nudge;
            if (told === "sound" || told === "both") yield* person.sound("finished");
            const note =
              told === "notification" || told === "both"
                ? yield* person.notify(
                    { title: turn.from, body: finishedLine(turn) },
                    person.open(turn.conversation),
                  )
                : undefined;
            yield* SubscriptionRef.update(held, (then) => ({
              ...then,
              finished: new Map([
                ...then.finished,
                [turn.id, { note, conversation: turn.conversation }],
              ]),
            }));
            yield* update;
          }),
        looked: Effect.gen(function* () {
          const { finished } = yield* SubscriptionRef.get(held);
          if (finished.size === 0) return;
          yield* Effect.forEach(finished.values(), ({ note }) => person.close(note), {
            discard: true,
          });
          yield* SubscriptionRef.update(held, (then) => ({ ...then, finished: new Map() }));
          yield* update;
        }),
        removed: (installed) =>
          Effect.gen(function* () {
            const { finished } = yield* SubscriptionRef.get(held);
            const gone = [...finished].filter(
              ([, { conversation }]) =>
                conversation.kind === "quark" && !installed(conversation.installation),
            );
            if (!gone.length) return;
            yield* Effect.forEach(gone, ([, { note }]) => person.close(note), {
              discard: true,
            });
            yield* SubscriptionRef.update(held, (then) => ({
              ...then,
              finished: new Map([...then.finished].filter(([id]) => !gone.some(([g]) => g === id))),
            }));
            yield* update;
          }),
        confirmations: (requests) =>
          Effect.andThen(
            SubscriptionRef.update(held, (then) => ({
              ...then,
              confirmations: requests.map((request) => ({
                id: request.id,
                from: request.requester.title,
                title: request.title,
              })),
            })),
            update,
          ),
        agent: (view) =>
          Effect.andThen(
            SubscriptionRef.update(held, (then) => {
              const session = view?.session;
              const from = "Matter's agent";
              return {
                ...then,
                fromAgent: session
                  ? [
                      ...session.approvals.map(({ id, title }) => ({ id, from, title })),
                      ...session.questions.map((question) => ({
                        id: question.id,
                        from,
                        title: questionTitle(question),
                      })),
                    ]
                  : [],
              };
            }),
            update,
          ),
      };
    }),
  );
}

/** One source, as long as it is there: its agents' readers, those busy, and
 * the last turn to tell. Forgetting a source or an agent forgets all of it. */
interface Source {
  readonly readers: ReadonlyMap<string, ReturnType<typeof endedTurns>>;
  readonly busy: ReadonlySet<string>;
  readonly last?: Finished;
}

/**
 * Holds what agents finished until their quark goes quiet, then tells the
 * last of it, once: one notice for the work, however many of a quark's
 * agents passed it between them, and however many turns ended together. A
 * source is Matter's agent or one quark's installation; it is quiet when none
 * of its agents runs or has work waiting, and has stayed so for `QUIET_MS`,
 * waited for by a fiber of its own on the Clock. What ended before it was
 * made is no news.
 */
export class QuietTurns extends Context.Service<
  QuietTurns,
  {
    /** A turn of one of `source`'s agents ended. */
    readonly ended: (source: string, turn: Finished) => Effect.Effect<void>;
    /** Records one of `source`'s agents wrote, as they come: a turn ended
     * among them is told once `source` goes quiet, as `about` names it. */
    readonly heard: (
      source: string,
      agent: string,
      entries: readonly Entry[],
      about: Pick<Finished, "from" | "conversation">,
    ) => Effect.Effect<void>;
    /** An agent of `source` is busy, or quiet, now. */
    readonly state: (source: string, agent: string, isQuiet: boolean) => Effect.Effect<void>;
    /** An agent of `source` was deleted: it keeps its source busy no longer,
     * and nothing of it is kept. */
    readonly gone: (source: string, agent: string) => Effect.Effect<void>;
    /** Only the sources `kept` says are still there are heard of again. */
    readonly keep: (kept: (source: string) => boolean) => Effect.Effect<void>;
  }
>()("@matter/QuietTurns") {
  static readonly layer = Layer.effect(
    QuietTurns,
    Effect.gen(function* () {
      const attention = yield* Attention;
      const since = yield* Clock.currentTimeMillis;
      const sources = yield* SubscriptionRef.make<ReadonlyMap<string, Source>>(new Map());
      const waits = yield* FiberMap.make<string>();
      const change = (source: string, edit: (known: Source) => Source) =>
        SubscriptionRef.update(sources, (now) => {
          const known = now.get(source) ?? { readers: new Map(), busy: new Set() };
          return new Map([...now, [source, edit(known)]]);
        });
      /** Waits again for `source` to stay quiet, when it has something to tell. */
      const settle = (source: string) =>
        Effect.gen(function* () {
          yield* FiberMap.remove(waits, source);
          const known = (yield* SubscriptionRef.get(sources)).get(source);
          if (!known?.last || known.busy.size) return;
          yield* FiberMap.run(
            waits,
            source,
            Effect.gen(function* () {
              yield* Effect.sleep(QUIET_MS);
              const turn = (yield* SubscriptionRef.get(sources)).get(source)?.last;
              yield* change(source, ({ last: _told, ...rest }) => rest);
              if (turn) yield* attention.finished(turn);
            }),
          );
        });
      const ended = (source: string, turn: Finished) =>
        Effect.andThen(
          change(source, (known) => ({ ...known, last: turn })),
          settle(source),
        );
      return {
        ended,
        heard: (source, agent, entries, about) =>
          Effect.gen(function* () {
            const known = (yield* SubscriptionRef.get(sources)).get(source);
            const read = known?.readers.get(agent) ?? endedTurns(since);
            yield* change(source, (then) => ({
              ...then,
              readers: new Map([...then.readers, [agent, read]]),
            }));
            for (const turn of read(entries)) yield* ended(source, { ...turn, ...about });
          }),
        state: (source, agent, isQuiet) =>
          Effect.gen(function* () {
            const busy = (yield* SubscriptionRef.get(sources)).get(source)?.busy ?? new Set();
            // Unchanged, as while background work reports progress: the wait runs on.
            if (busy.has(agent) !== isQuiet) return;
            yield* change(source, (then) => {
              const next = new Set(then.busy);
              if (isQuiet) next.delete(agent);
              else next.add(agent);
              return { ...then, busy: next };
            });
            yield* settle(source);
          }),
        gone: (source, agent) =>
          Effect.gen(function* () {
            if (!(yield* SubscriptionRef.get(sources)).has(source)) return;
            yield* change(source, (then) => {
              const busy = new Set(then.busy);
              busy.delete(agent);
              const readers = new Map(then.readers);
              readers.delete(agent);
              return { ...then, busy, readers };
            });
            yield* settle(source);
          }),
        keep: (kept) =>
          Effect.gen(function* () {
            const now = yield* SubscriptionRef.get(sources);
            const dropped = [...now.keys()].filter((source) => !kept(source));
            yield* Effect.forEach(dropped, (source) => FiberMap.remove(waits, source), {
              discard: true,
            });
            yield* SubscriptionRef.update(
              sources,
              (then) => new Map([...then].filter(([source]) => kept(source))),
            );
          }),
      };
    }),
  );
}
