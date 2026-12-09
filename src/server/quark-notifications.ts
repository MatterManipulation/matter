import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { identityOf, type QuarkIdentity } from "../contract/quark-identity.ts";
import { type Connection, perConnection } from "../door/connection.ts";
import { Connections } from "../door/connections.ts";
import type { Unsaved } from "../home/file.ts";
import { NotificationAnswers, type NotificationAnswersUnreadable } from "../home/notifications.ts";
import { QuarkLogs } from "../quark-host/quark-log.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { ConfirmationDecision, ConfirmationInput } from "../sdk/confirmations.ts";
import type { LogLevel } from "../sdk/log-entries.ts";
import {
  type NotificationOutcome,
  type NotificationsView,
  QUARK_NOTIFICATIONS_PER_MINUTE,
  type QuarkNotification,
  UNSEEN_PER_QUARK,
  type UnseenNotification,
} from "../sdk/notifications.ts";
import { AttentionDesk } from "./attention.ts";
import { Confirmations } from "./confirmations.ts";

const MINUTE = 60_000;

type Quark = QuarkIdentity & { readonly title: string };

class NotificationFromRemoved extends matterFailure<NotificationFromRemoved>()(
  "INSTALLATION_REMOVED",
  {
    message: "The quark that sent this notification was removed or replaced.",
    guidance: "Open the current quark's settings.",
    agentGuidance: `Use the current installation.\nThis notification belongs to an installation that is no longer running.`,
  },
) {}
class RemovedQuarkAllowed extends matterFailure<RemovedQuarkAllowed>()("INSTALLATION_REMOVED", {
  message: "This quark was removed.",
  guidance: "Open the installed quark's settings again.",
}) {}
class NotificationsOff extends matterFailure<NotificationsOff>()("NOTIFICATIONS_OFF", {
  message: "The person has not allowed notifications from this quark.",
  guidance: "The person can allow notifications in Settings.",
}) {}
class NotificationsLimit extends matterFailure<NotificationsLimit>()("NOTIFICATIONS_LIMIT", {
  fields: { retryAt: Schema.Number },
  message: "Too many notifications this minute.",
  guidance: "Wait before sending another notification.",
  agentGuidance: `Wait until retryAt before sending another notification.`,
}) {}

/** What notices hold, by installation, until `collect` forgets a removed one. */
interface Book {
  readonly unseen: readonly UnseenNotification[];
  readonly allowed: Readonly<Record<string, boolean>>;
  /** When each quark's notifications of the last minute came. */
  readonly recent: ReadonlyMap<string, readonly number[]>;
  /** When each quark's log last said its notifications came too fast. */
  readonly limited: ReadonlyMap<string, number>;
  /** The quarks whose log says, this run, that their notifications are off. */
  readonly saidOff: ReadonlySet<string>;
  /** A quark's newest notification while its question is open. */
  readonly waiting: ReadonlyMap<string, QuarkNotification>;
}

const without = <K, V>(map: ReadonlyMap<K, V>, key: K) => {
  const next = new Map(map);
  next.delete(key);
  return next;
};

const withoutValue = <V>(set: ReadonlySet<V>, value: V) => {
  const next = new Set(set);
  next.delete(value);
  return next;
};

/**
 * What quarks tell the person, with main its one owner. A quark's first
 * notification asks the person whether it may notify them; once they allow
 * it, each shows on a card in Matter's window while Matter is in front, or
 * draws the person to Matter while it isn't, where the system can without a
 * banner, and is kept unseen for the mark and its menu until the person acts
 * on it or has the quark's window in front. One arriving while they already do
 * shows nowhere, and asks nothing; a question whose notification they see
 * there before answering is taken back, as nothing is left to show. None is a system notification, on any system: macOS refuses
 * them to Matter, which is ad-hoc signed. A quark's open question is a fiber
 * of its own, which a removal of the quark ends, withdrawing its card.
 */
export class QuarkNotices extends Context.Service<
  QuarkNotices,
  {
    readonly view: Effect.Effect<NotificationsView>;
    /** The view now, then each one after it. */
    readonly views: Stream.Stream<NotificationsView>;
    readonly receive: (
      identity: QuarkIdentity,
      notification: QuarkNotification,
    ) => Effect.Effect<
      NotificationOutcome,
      NotificationFromRemoved | NotificationsOff | NotificationsLimit
    >;
    /** The person acted on this notification. */
    readonly seen: (id: string) => Effect.Effect<void>;
    /** The quark whose window is now in front in the asking connection, or
     * none, until it ends. */
    readonly inFront: (quarkId: string | null) => Effect.Effect<void, never, Connection>;
    /** A connection came forward. */
    readonly focused: Effect.Effect<void>;
    /** The person's switch in Settings: off also drops the quark's unseen
     * notifications. An answer holds once it is written. */
    readonly allow: (
      installation: string,
      allowed: boolean,
    ) => Effect.Effect<void, RemovedQuarkAllowed | Unsaved | NotificationAnswersUnreadable>;
    /** Keeps what the installed quarks said; the others' go, with their
     * answers, and a question open for one is withdrawn. */
    readonly collect: (
      installed: (installation: string) => boolean,
    ) => Effect.Effect<void, Unsaved | NotificationAnswersUnreadable>;
  }
>()("@matter/QuarkNotices") {
  static readonly layer = Layer.effect(
    QuarkNotices,
    Effect.suspend(() => make),
  );
}

/** What notices need of the rest of main: the installed quarks, the
 * connections and whether one has the person's focus, the desk to draw the
 * person, and each quark's log. */
const make: Effect.Effect<
  QuarkNotices["Service"],
  never,
  | NotificationAnswers
  | Confirmations
  | QuarkStates
  | QuarkLogs
  | Connections
  | AttentionDesk
  | Scope.Scope
> = Effect.gen(function* () {
  const states = yield* QuarkStates;
  const logs = yield* QuarkLogs;
  const connections = yield* Connections;
  const attention = yield* AttentionDesk;
  const desk = {
    /** An installed quark's identity and title; none once it isn't installed. */
    quark: (installation: string) =>
      Effect.map(Ref.get(states.installed), (installed): Quark | undefined => {
        const quark = installed.find((each) => each.installation === installation);
        return quark ? { ...identityOf(quark), title: quark.manifest.title } : undefined;
      }),
    /** Shows a notification on a card in Matter's window, which is in front. */
    show: (unseen: UnseenNotification) =>
      Effect.sync(() => connections.everyone("matter.notifications.onShow", unseen)),
    /** Draws the person to Matter's window, once and without a banner, where
     * the system can, while they are elsewhere. */
    attend: attention.nudge,
    /** Whether the person is looking at Matter, on any connection. */
    focused: Effect.sync(connections.focused),
    /** Writes to a quark's own log. */
    log: (quarkId: string, level: LogLevel, message: string) =>
      logs.write(quarkId, level, message, undefined),
  };
  const answers = yield* NotificationAnswers;
  const confirmations = yield* Confirmations;
  /** Puts Matter's question about a quark to the person, in that quark's
   * place in the queue, so its asks never crowd out anyone else's, for the
   * scope it is asked in: its end closes the card unanswered. Nobody is behind
   * it: no agent hears the answer, and the person didn't start it. None where
   * the queue refused it at once, as too many of its questions wait. */
  const askPerson = (quark: Quark, input: ConfirmationInput, notification: QuarkNotification) =>
    Effect.gen(function* () {
      const put = yield* Deferred.make<void>();
      const asking = yield* Effect.forkScoped(
        confirmations.ask(
          input,
          quark,
          undefined,
          () => Deferred.doneUnsafe(put, Effect.void),
          notification,
        ),
        { startImmediately: true },
      );
      return Deferred.isDoneUnsafe(put)
        ? Option.some(Effect.map(Fiber.join(asking), (outcome) => outcome.decision))
        : Option.none();
    });
  const book = yield* SubscriptionRef.make<Book>({
    unseen: [],
    allowed: yield* answers.current,
    recent: new Map(),
    limited: new Map(),
    saidOff: new Set(),
    waiting: new Map(),
  });
  const asking = yield* FiberMap.make<string>();
  /** The quark whose window is in front in each connection. */
  const fronts = yield* perConnection<string | null>(() => null);
  const change = (edit: (now: Book) => Book) => SubscriptionRef.update(book, edit);
  const theirs = (now: Book, quarkId: string) =>
    now.unseen.filter((unseen) => unseen.quark.id === quarkId);
  const drop = (ids: readonly string[]) =>
    change((now) => ({ ...now, unseen: now.unseen.filter((each) => !ids.includes(each.id)) }));
  const answersNow = Effect.flatMap(answers.current, (allowed) =>
    change((now) => ({ ...now, allowed })),
  );

  /** Whether this notification is within the quark's a minute; its log says
   * once a minute when one isn't. */
  const inTime = (installation: string, quarkId: string) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis;
      const now = yield* SubscriptionRef.get(book);
      const times = (now.recent.get(installation) ?? []).filter((each) => at - each < MINUTE);
      if (times.length < QUARK_NOTIFICATIONS_PER_MINUTE)
        return yield* change((then) => ({
          ...then,
          recent: new Map([...then.recent, [installation, [...times, at]]]),
        }));
      const said = now.limited.get(installation);
      const saying = said === undefined || at - said >= MINUTE;
      yield* change((then) => ({
        ...then,
        recent: new Map([...then.recent, [installation, times]]),
        limited: saying ? new Map([...then.limited, [installation, at]]) : then.limited,
      }));
      if (saying)
        yield* desk.log(
          quarkId,
          "warn",
          `Notifications were dropped: more than ${QUARK_NOTIFICATIONS_PER_MINUTE} came in a minute.`,
        );
      return yield* new NotificationsLimit({ retryAt: (times[0] ?? at) + MINUTE });
    });

  /** The quark's log says, once a run, that its notifications are off. */
  const sayOff = (quark: Quark) =>
    Effect.gen(function* () {
      if ((yield* SubscriptionRef.get(book)).saidOff.has(quark.installation)) return;
      yield* change((now) => ({ ...now, saidOff: new Set([...now.saidOff, quark.installation]) }));
      yield* desk.log(
        quark.id,
        "info",
        "Notifications are off; its page in Settings turns them on.",
      );
    });

  const deliver = (quark: Quark, notification: QuarkNotification) =>
    Effect.gen(function* () {
      if (yield* lookingAt(quark.id)) return "shown" as const;
      const focused = yield* desk.focused;
      const now = yield* SubscriptionRef.get(book);
      const own = theirs(now, quark.id);
      const { key } = notification;
      const replaced =
        key === undefined ? undefined : own.find((each) => each.notification.key === key);
      const dropped = replaced ?? (own.length >= UNSEEN_PER_QUARK ? own[0] : undefined);
      const unseen: UnseenNotification = {
        id: randomUUID(),
        quark: { id: quark.id, title: quark.title, installation: quark.installation },
        notification,
        at: yield* Clock.currentTimeMillis,
      };
      // The window hears it is unseen before it is shown there.
      yield* change((then) => ({
        ...then,
        unseen: [...then.unseen.filter((each) => each !== dropped), unseen],
      }));
      if (focused) yield* desk.show(structuredClone(unseen));
      else yield* desk.attend;
      return focused ? ("shown" as const) : ("waiting" as const);
    });

  const allow = (installation: string, allowed: boolean) =>
    Effect.gen(function* () {
      const quark = yield* desk.quark(installation);
      if (!quark) return yield* new RemovedQuarkAllowed();
      // An answer holds once it is written: what follows from it waits for that.
      yield* answers.set(installation, allowed);
      if (allowed)
        yield* change((now) => ({ ...now, saidOff: withoutValue(now.saidOff, installation) }));
      else yield* drop(theirs(yield* SubscriptionRef.get(book), quark.id).map((each) => each.id));
      yield* answersNow;
    });

  /** Whether the quark the question was put for is still the one installed. */
  const stillThere = (quark: Quark) =>
    Effect.map(
      desk.quark(quark.installation),
      (now) => now?.id === quark.id && now.revision === quark.revision,
    );
  /** Takes the notification held while the question was open. */
  const takeWaiting = (installation: string) =>
    SubscriptionRef.modify(book, (now): [QuarkNotification | undefined, Book] => [
      now.waiting.get(installation),
      { ...now, waiting: without(now.waiting, installation) },
    ]);

  /** The question, open until the person answers or the quark goes: an answer
   * either way is kept, and the notification held meanwhile goes on only if
   * the person allows it. Put away with Later, it keeps waiting; ended
   * unanswered, it asks again at the next one. The quark's log says each
   * step, so an agent reading it knows where the question stands. */
  const question = (quark: Quark, notification: QuarkNotification) =>
    Effect.scoped(
      Effect.gen(function* () {
        const asked = yield* askPerson(
          quark,
          {
            title: `Let ${quark.title} notify you?`,
            rows: [],
            confirmLabel: "Allow",
            deliberate: true,
          },
          notification,
        );
        if (Option.isNone(asked)) {
          yield* takeWaiting(quark.installation);
          return yield* desk.log(
            quark.id,
            "info",
            "Matter couldn't ask the person whether it may notify them: too many of its questions wait; its next notification asks again.",
          );
        }
        yield* desk.log(
          quark.id,
          "info",
          "Asked the person whether it may notify them; its newest notification waits for the answer.",
        );
        const decision = yield* asked.value;
        // Answered, what follows runs whole: a question taken back now
        // (`look`, `collect`) waits for it rather than losing the answer.
        return yield* Effect.uninterruptible(answered(quark, notification, decision));
      }),
    );

  /** What the person's answer leads to: kept, then acted on. */
  const answered = (
    quark: Quark,
    notification: QuarkNotification,
    decision: ConfirmationDecision,
  ) =>
    Effect.gen(function* () {
      if (!(yield* stillThere(quark))) return yield* takeWaiting(quark.installation);
      if (decision !== "confirmed" && decision !== "cancelled") {
        yield* takeWaiting(quark.installation);
        return yield* desk.log(
          quark.id,
          "info",
          "The person didn't answer whether it may notify them; its next notification asks again.",
        );
      }
      // Acted on once it is saved, as the switch in Settings is. The question
      // stays open until then: a notification meanwhile waits with it instead
      // of asking again, and a quark removed meanwhile is shown nothing.
      const saved = yield* Effect.result(allow(quark.installation, decision === "confirmed"));
      const newest = (yield* takeWaiting(quark.installation)) ?? notification;
      if (saved._tag === "Failure")
        return yield* desk.log(
          quark.id,
          "warn",
          `Matter couldn't save the person's answer (${saved.failure.message}); its next notification asks again.`,
        );
      if (!(yield* stillThere(quark))) return;
      if (decision === "cancelled") return yield* sayOff(quark);
      yield* desk.log(quark.id, "info", "The person let it notify them.");
      yield* deliver(quark, newest);
    });

  const ask = (quark: Quark, notification: QuarkNotification) =>
    Effect.gen(function* () {
      if (!(yield* desk.quark(quark.installation))) return;
      yield* change((now) => ({
        ...now,
        waiting: new Map([...now.waiting, [quark.installation, notification]]),
      }));
      yield* FiberMap.run(asking, quark.installation, question(quark, notification), {
        startImmediately: true,
      });
    });

  /** The quarks the person is looking at: each in front in a connection
   * that has their focus. */
  const looked = Effect.map(fronts.all, (all) =>
    all.flatMap(([connection, front]) =>
      front !== null && connection.presence().focused ? [front] : [],
    ),
  );
  /** Whether the person is looking at the quark. */
  const lookingAt = (quarkId: string) => Effect.map(looked, (quarks) => quarks.includes(quarkId));

  /** The quark's question, open or waiting to be put, is taken back: the
   * person saw what it holds in the quark's window. Its next notification
   * asks again. */
  const takeBack = (quark: Quark) =>
    Effect.gen(function* () {
      const { installation } = quark;
      yield* FiberMap.remove(asking, installation);
      // An answer the person gave meanwhile was kept, and took what it held.
      const held = yield* takeWaiting(installation);
      if (held)
        yield* desk.log(
          quark.id,
          "info",
          "The person saw its notification in its window before answering whether it may notify them; its next notification asks again.",
        );
    });

  /** The person is looking at the quark in front: its notifications are
   * seen, and so is the one its question holds (`takeBack`). */
  const look = Effect.gen(function* () {
    for (const front of new Set(yield* looked)) {
      const now = yield* SubscriptionRef.get(book);
      yield* drop(theirs(now, front).map((each) => each.id));
      for (const installation of now.waiting.keys()) {
        const quark = yield* desk.quark(installation);
        if (quark?.id === front) yield* takeBack(quark);
      }
    }
  });

  return {
    view: Effect.map(SubscriptionRef.get(book), ({ unseen, allowed }) => ({
      unseen: structuredClone([...unseen]),
      allowed: { ...allowed },
    })),
    views: SubscriptionRef.changes(book).pipe(
      Stream.changesWith((a, b) => a.unseen === b.unseen && a.allowed === b.allowed),
      Stream.map(({ unseen, allowed }) => ({
        unseen: structuredClone([...unseen]),
        allowed: { ...allowed },
      })),
    ),
    receive: (identity, notification) =>
      Effect.gen(function* () {
        const quark = yield* desk.quark(identity.installation);
        if (!quark || quark.id !== identity.id || quark.revision !== identity.revision)
          return yield* new NotificationFromRemoved();
        const { installation } = identity;
        yield* inTime(installation, quark.id);
        const allowed = (yield* answers.current)[installation];
        if (allowed === true) return yield* deliver(quark, notification);
        if (allowed === false) {
          yield* sayOff(quark);
          return yield* new NotificationsOff();
        }
        // Seen where the person is looking: nothing to ask about.
        if (yield* lookingAt(quark.id)) return "shown" as const;
        // A question open holds its newest notification; none open asks one.
        const open = (yield* SubscriptionRef.get(book)).waiting.has(installation);
        if (open)
          yield* change((now) => ({
            ...now,
            waiting: new Map([...now.waiting, [installation, notification]]),
          }));
        else yield* ask(quark, notification);
        return "waiting" as const;
      }),
    seen: (id) => drop([id]),
    inFront: (quarkId) =>
      Effect.andThen(
        fronts.modify(() => [undefined, quarkId] as const),
        look,
      ),
    focused: look,
    allow,
    collect: (installed) =>
      Effect.gen(function* () {
        const gone = (id: string) => !installed(id);
        // A question open for a quark removed is withdrawn.
        for (const [id] of [...asking]) if (gone(id)) yield* FiberMap.remove(asking, id);
        // One installed later under its ID starts afresh: no limit, nothing said, nothing held.
        const kept = <V>(map: ReadonlyMap<string, V>) =>
          new Map([...map].filter(([id]) => !gone(id)));
        yield* change((then) => ({
          ...then,
          recent: kept(then.recent),
          limited: kept(then.limited),
          waiting: kept(then.waiting),
          saidOff: new Set([...then.saidOff].filter((id) => !gone(id))),
          unseen: then.unseen.filter((each) => !gone(each.quark.installation)),
        }));
        yield* answers.collect(installed);
        yield* answersNow;
      }),
  };
});
