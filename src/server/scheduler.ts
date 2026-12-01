import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { Unsaved } from "../home/file.ts";
import {
  MISSED_MS,
  type Schedule,
  type ScheduledMessage,
  Schedules,
  type SchedulesUnreadable,
  textOf,
} from "../home/schedules.ts";
import type { Listeners } from "../listeners.ts";
import type { CodedFailure } from "../sdk/coded-error.ts";
import type { MatterState } from "../sdk/contracts.ts";
import { type ConversationAddress, sameConversation } from "../sdk/conversations.ts";
import { failureAccount, problemOf } from "../sdk/errors.ts";
import type {
  ResetRule,
  ScheduleBook,
  ScheduleDraft,
  ScheduleLast,
  ScheduleView,
} from "../sdk/schedules.ts";
import { isThrown, type Thrown } from "../unmoved.ts";
import {
  AgentReplaced,
  LimitResetPast,
  ScheduleChanged,
  ScheduleExists,
  ScheduleFixed,
  ScheduleNotFound,
  SchedulePast,
  SchedulesUnsaved,
} from "./scheduler-failures.ts";

export { ScheduledQuarkNotInstalled } from "./scheduler-failures.ts";

import { dueOf, handled, nextSlot, occurrenceOf, passed, startAt } from "./schedule-times.ts";

/** A schedule's next run: its slot, and when that is due by the clock now. */
interface Due {
  slot: number;
  at: number;
}

/** Whether a schedule's conversation takes a run now. */
export type Readiness =
  | { kind: "ready" }
  /** Its quark is starting or stopping: the run waits until it has. */
  | { kind: "waiting" }
  /** It takes none: the run is skipped, and the schedule says why. */
  | { kind: "skip"; reason: string }
  /** The agent's record is gone, and the schedule goes with it. */
  | { kind: "gone" };

/** A helper's conversation: gone with its files (`kept`), with the life
 * of the quark agent its tree is, or, in a tree another computer started,
 * once that tree no longer acts (`acts`: closed, or its device unpaired);
 * else it takes runs as its tree does. */
export function helperReadiness(
  helper: Extract<ConversationAddress, { kind: "helper" }>,
  kept: boolean,
  record: string | undefined,
  state: Pick<MatterState, "quarks" | "hostStatus">,
  acts: boolean,
): Readiness {
  if (!kept) return { kind: "gone" };
  if (helper.parent.kind === "computer") return acts ? { kind: "ready" } : { kind: "gone" };
  return helper.parent.kind === "quark"
    ? readinessOf(helper.parent, record, state)
    : { kind: "ready" };
}

/** A quark agent's conversation, from the record now under its key and its quark's state. */
export function readinessOf(
  conversation: Extract<ConversationAddress, { kind: "quark" }>,
  record: string | undefined,
  state: Pick<MatterState, "quarks" | "hostStatus">,
): Readiness {
  if (record !== conversation.record) return { kind: "gone" };
  const quark = state.quarks.find((each) => each.installation === conversation.installation);
  if (!quark) return { kind: "skip", reason: "It didn't go: its quark isn't installed." };
  const { title } = quark.manifest;
  if (quark.status === "ready") return { kind: "ready" };
  if (quark.status === "disabled")
    return { kind: "skip", reason: `It didn't go: ${title} is off.` };
  const settling = quark.status === "starting" || quark.status === "stopping";
  const hostRuns = ["starting", "ready", "stopping"].includes(state.hostStatus);
  return settling && hostRuns
    ? { kind: "waiting" }
    : { kind: "skip", reason: `It didn't go: ${title} isn't running.` };
}

/** How reaching a conversation fails: a coded failure of Matter's, or of
 * code not yet an Effect (`unmoved`). */
type SendFailure = CodedFailure | Thrown;

/** What the scheduler reaches outside itself. */
export class SchedulerPorts extends Context.Service<
  SchedulerPorts,
  {
    /** The computer's time zone now. */
    readonly zone: Effect.Effect<string>;
    /** The record under a quark agent's key now, if any. */
    readonly recordOf: (
      conversation: Extract<ConversationAddress, { kind: "quark" }>,
    ) => Effect.Effect<string | undefined, SendFailure>;
    readonly readiness: (conversation: ConversationAddress) => Effect.Effect<Readiness>;
    /** Makes the conversation ready to take a run, as opening a quark's agent. */
    readonly prepare: (conversation: ConversationAddress) => Effect.Effect<void, SendFailure>;
    /** Writes the run in its conversation's queue as the person's message,
     * once the queue has it; a coded failure says why it didn't. */
    readonly submit: (
      conversation: ConversationAddress,
      message: ScheduledMessage,
    ) => Effect.Effect<void, SendFailure>;
    readonly log: (text: string) => Effect.Effect<void>;
  }
>()("@matter/SchedulerPorts") {}

/** The longest the scheduler sleeps while any schedule has a run to come: a
 * change of the clock or its zone, or a wake from sleep, is seen by then,
 * twice within a run's `MISSED_MS`. */
const LOOK_MS = 60_000;
/** Why a run Matter quit on its way didn't reach its conversation. */
export const QUIT_BEFORE_SENT = "Matter quit before it was sent.";
export const QUIT_WHILE_SENDING =
  "Matter quit while sending it; it may not have reached the conversation.";

/** How a change of the schedules fails: refused, or not written. */
type ChangeFailure = ScheduleNotFound | ScheduleChanged | Unsaved | SchedulesUnreadable;
/** How a person's or an agent's change of the schedules fails. */
export type SchedulerFailure =
  | ChangeFailure
  | SchedulePast
  | LimitResetPast
  | ScheduleExists
  | ScheduleFixed
  | AgentReplaced
  | SchedulesUnsaved
  | SendFailure;

/**
 * Main's schedules: what the person sets on a conversation, and each run as
 * it comes due. A schedule keeps its rule and the slot its runs come after;
 * its next slot, and when that is due by the computer's clock, are worked out
 * whenever needed, so a change of time zone moves a run with nothing written,
 * and a slot handled, sent or skipped, never comes again wherever the
 * computer is. One fiber sleeps to the next due run on the Clock, at most a
 * minute while any schedule has one, and a change or `check` wakes it. A run
 * goes in at its time: one missed while the computer slept or Matter was
 * closed is skipped, saying so. A run is a fiber of the service's scope, and
 * is recorded as handled before it goes, so a crash or Matter quitting never
 * sends it twice; what then became of it is its `last`. Changes are written
 * one at a time, and a run checks it is still due, and records itself
 * handled, in the same turn.
 */
export class Scheduler extends Context.Service<
  Scheduler,
  {
    readonly views: Effect.Effect<ScheduleView[]>;
    /** The schedules as Matter's window shows them, and whether they can't be saved now. */
    readonly book: Effect.Effect<ScheduleBook>;
    /** The book as of each change. */
    readonly published: SubscriptionRef.SubscriptionRef<ScheduleBook>;
    /** A new schedule on `conversation`, exactly as the person's window, or
     * their answer to an agent's card, named it: a quark agent's record that
     * went, or was made again, is refused. Answers its ID. */
    readonly add: (
      conversation: ConversationAddress,
      draft: ScheduleDraft,
    ) => Effect.Effect<string, SchedulerFailure>;
    /** Continue at reset: "continue", once, at the instant the usage limit
     * that failed `turn` resets, bound to that turn on `engine`. One per
     * turn; a reset already past is refused. */
    readonly continueAt: (
      conversation: ConversationAddress,
      reset: Omit<ResetRule, "kind">,
    ) => Effect.Effect<string, SchedulerFailure>;
    /** Sets the schedule to `draft`. Switched on, or given another repeat, its
     * runs start from now, whatever ran before. With `shown`, only while its
     * message, repeat and switch are still what the person was shown. */
    readonly update: (
      id: string,
      draft: ScheduleDraft,
      shown?: Pick<ScheduleView, "text" | "repeat" | "on">,
    ) => Effect.Effect<void, SchedulerFailure>;
    /** Removes the schedule; with `shown`, only while its message and repeat
     * are still what the person was shown. */
    readonly remove: (
      id: string,
      shown?: Pick<ScheduleView, "text" | "repeat">,
    ) => Effect.Effect<void, SchedulerFailure>;
    /** Sends the schedule's message once, now, as a run of it under an ID
     * of its own, also while it is off; its next run stays where it was.
     * What it did is its `last`, as any run's. Continue at reset's has no
     * such run (`SCHEDULE_FIXED`), and none goes while runs can't be
     * recorded (`SCHEDULES_UNSAVED`). Answers that `last`. */
    readonly runNow: (id: string) => Effect.Effect<ScheduleLast, SchedulerFailure>;
    /** Lets go of the schedules whose agent's record is gone: a schedule
     * lives as long as the record it was set on. */
    readonly collect: Effect.Effect<void, ChangeFailure>;
    /** Looks again now: what is due runs, what waited for its quark is asked again. */
    readonly check: Effect.Effect<void>;
    /** Runs begin: what is due goes now, what was missed is skipped, and the
     * scheduler sleeps to the rest. Nothing runs before. */
    readonly start: Effect.Effect<void>;
    /** Settles once no run is on its way, a look that a run's end woke included. */
    readonly idle: Effect.Effect<void>;
  }
>()("@matter/Scheduler") {
  static readonly layer = Layer.effect(
    Scheduler,
    Effect.suspend(() => make),
  );
}

const make = Effect.gen(function* () {
  const store = yield* Schedules;
  const ports = yield* SchedulerPorts;
  /** Changes, one at a time: a run's last look and its record share a turn. */
  const writes = yield* Semaphore.make(1);
  /** Runs on their way, by schedule: none goes twice at once. */
  const runs = yield* FiberMap.make<string, void, never>();
  /** Runs found due in time whose quark is settling, by schedule, with their
   * slot: each goes once its quark has, however late, never missed. */
  const waiting = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
  /** When a write of the schedules last failed, until one succeeds: no run
   * goes until a minute on, as none can be recorded first. */
  const unsaved = yield* Ref.make<number | undefined>(undefined);
  /** What wakes the sleeping scheduler to look: a change, or a look asked. */
  const wake = yield* Queue.sliding<void>(1);
  /** What has it work out its sleep again without looking: a run's end, or a
   * change that couldn't be written. */
  const rearm = yield* Queue.sliding<void>(1);
  const looking = yield* FiberHandle.make<void, never>();
  const now = Clock.currentTimeMillis;

  /** `schedule`'s next run, due by the computer's clock in `zone`; none while it is off. */
  const next = (schedule: Schedule, zone: string): Due | undefined => {
    if (!schedule.on) return undefined;
    const slot = nextSlot(schedule.repeat, schedule.after);
    return slot === undefined ? undefined : { slot, at: dueOf(schedule.repeat, slot, zone) };
  };
  const views = Effect.gen(function* () {
    const zone = yield* ports.zone;
    return (yield* store.current).map((schedule): ScheduleView => {
      const due = next(schedule, zone);
      return {
        id: schedule.id,
        conversation: schedule.conversation,
        text: textOf(schedule),
        repeat: schedule.repeat,
        on: schedule.on,
        ...(due ? { next: due.at } : {}),
        ...(schedule.last ? { last: schedule.last } : {}),
      };
    });
  });
  const book = Effect.gen(function* () {
    const failed = (yield* Ref.get(unsaved)) !== undefined;
    return { schedules: yield* views, ...(failed ? { unsaved: true as const } : {}) };
  });
  const published = yield* SubscriptionRef.make<ScheduleBook>(yield* book);
  const publish = Effect.flatMap(book, (now) => SubscriptionRef.set(published, now));

  /** Writes a change, in this turn of the lane, then shows it and wakes the
   * scheduler. With `id`, the schedule must be there. A write that failed
   * shows on the panel until one goes through. */
  const written = (
    edit: (now: readonly Schedule[]) => Effect.Effect<readonly Schedule[], ChangeFailure>,
    id?: string,
  ) =>
    store
      .change((schedules) =>
        id !== undefined && !schedules.some((schedule) => schedule.id === id)
          ? Effect.fail(new ScheduleNotFound({}))
          : edit(schedules),
      )
      .pipe(
        Effect.tapError((failure) =>
          failure._tag === "HOME_FILE_WRITE_FAILED" || failure._tag === "HOME_RECORD_INVALID"
            ? Effect.andThen(
                Effect.flatMap(now, (at) => Ref.set(unsaved, at)),
                publish,
              )
            : Effect.void,
        ),
        Effect.tap(() =>
          Effect.andThen(
            Ref.set(unsaved, undefined),
            Effect.andThen(publish, Queue.offer(wake, undefined)),
          ),
        ),
        Effect.tapError(() => Queue.offer(rearm, undefined)),
      );
  const change = (
    edit: (now: readonly Schedule[]) => Effect.Effect<readonly Schedule[], ChangeFailure>,
    id?: string,
  ) => writes.withPermit(written(edit, id));
  const pure =
    (edit: (now: readonly Schedule[]) => readonly Schedule[]) => (now: readonly Schedule[]) =>
      Effect.succeed(edit(now));

  /** A one-off set on for a time gone has nothing to run: it is refused. */
  const refusePassed = Effect.fn("Scheduler.refusePassed")(function* (draft: ScheduleDraft) {
    if (draft.on && passed(draft.repeat, yield* now, yield* ports.zone))
      return yield* new SchedulePast({});
  });
  /** A quark agent's record that went, or was made again, gets no schedule. */
  const refuseReplaced = Effect.fn("Scheduler.refuseReplaced")(function* (
    conversation: ConversationAddress,
  ) {
    if (
      conversation.kind === "quark" &&
      (yield* ports.recordOf(conversation)) !== conversation.record
    )
      return yield* new AgentReplaced({});
  });
  const keep = (schedule: Schedule) =>
    Effect.as(change(pure((now) => [...now, schedule])), schedule.id);

  /** A run was handled, with what it did when that is known now: its
   * schedule runs next after its slot and after now, the runs missed until
   * then with it; a one-off, its one run had, is off. A rule the person
   * reset meanwhile keeps its own start. */
  const ranEdit = (run: Schedule, due: Due, at: number, zone: string, last?: ScheduleLast) =>
    pure((kept) =>
      kept.map((schedule) =>
        schedule.id !== run.id
          ? schedule
          : {
              ...schedule,
              ...(last ? { last } : {}),
              ...(schedule.after === run.after
                ? {
                    after: handled(schedule.repeat, due.slot, at, zone),
                    ...(schedule.repeat.kind === "once" || schedule.repeat.kind === "reset"
                      ? { on: false }
                      : {}),
                  }
                : {}),
            },
      ),
    );
  /** Whether a run may go now, asked in the writes' lane: its schedule is as
   * the run found it, and by the clock now its slot is due at the same time,
   * which a change of zone moves, and that time has come, which a clock set
   * back undoes. */
  const still = Effect.fn("Scheduler.still")(function* (schedule: Schedule, due: Due) {
    const kept = (yield* store.current).find((each) => each.id === schedule.id);
    const again = kept && next(kept, yield* ports.zone);
    return (
      // Two schedules, plain data, compared by value: they stringify.
      // @effect-diagnostics-next-line globalJsonInEffect:off
      JSON.stringify(kept) === JSON.stringify(schedule) &&
      again?.slot === due.slot &&
      again.at === due.at &&
      due.at <= (yield* now)
    );
  });
  const forget = (id: string) =>
    Ref.update(waiting, (now) => new Map([...now].filter(([each]) => each !== id)));
  /** What a run handled did, once known: its schedule's `last`, while it is there. */
  /** Whether `schedule` still has the message, repeat and switch the person was shown. */
  const stillShown = (
    schedule: Schedule | undefined,
    shown: Pick<ScheduleView, "text" | "repeat" | "on">,
  ) =>
    schedule !== undefined &&
    textOf(schedule) === shown.text &&
    schedule.on === shown.on &&
    JSON.stringify(schedule.repeat) === JSON.stringify(shown.repeat);
  const note = (id: string, last: ScheduleLast) =>
    change(
      pure((kept) =>
        kept.map((schedule) => (schedule.id === id ? { ...schedule, last } : schedule)),
      ),
    );

  const collect = Effect.gen(function* () {
    const gone = new Set<string>();
    for (const schedule of yield* store.current)
      if (
        schedule.conversation.kind !== "matter" &&
        (yield* ports.readiness(schedule.conversation)).kind === "gone"
      )
        gone.add(schedule.id);
    if (gone.size === 0) return;
    yield* change(pure((now) => now.filter((schedule) => !gone.has(schedule.id))));
  });

  const run = Effect.fn("Scheduler.run")(function* (schedule: Schedule, due: Due) {
    // Install the quit handler before a pending interrupt can leave a
    // handled slot without an account. Agent waits stay interruptible.
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const readiness = yield* restore(ports.readiness(schedule.conversation));
        if (readiness.kind === "gone") return yield* collect;
        if (readiness.kind === "waiting")
          return yield* Ref.update(waiting, (now) => new Map(now).set(schedule.id, due.slot));
        yield* forget(schedule.id);
        // Changed while its conversation was asked (switched off, removed,
        // edited, moved by a change of zone): this run is let go, and the
        // scheduler looks at the schedule as it is. Handled before it goes: a
        // crash or a quit on its way never sends it again.
        const zone = yield* ports.zone;
        const at = yield* now;
        const going = yield* writes.withPermit(
          Effect.gen(function* () {
            if (!(yield* still(schedule, due))) return false;
            const skipped: ScheduleLast | undefined =
              readiness.kind === "skip"
                ? { outcome: "skipped", at, reason: readiness.reason }
                : undefined;
            yield* written(ranEdit(schedule, due, at, zone, skipped));
            return skipped === undefined;
          }),
        );
        if (!going) return;
        // Whether its message began to go, for a quit that ends it on its way.
        const sending = yield* Ref.make(false);
        const last = yield* restore(
          ports.prepare(schedule.conversation).pipe(
            Effect.andThen(Ref.set(sending, true)),
            Effect.andThen(
              ports.submit(schedule.conversation, {
                text: textOf(schedule),
                schedule: { id: schedule.id, occurrence: occurrenceOf(schedule, due.slot) },
                ...(schedule.repeat.kind === "reset"
                  ? { continues: { turn: schedule.repeat.turn, engine: schedule.repeat.engine } }
                  : {}),
              }),
            ),
            Effect.andThen(
              Effect.map(now, (sentAt): ScheduleLast => ({ outcome: "sent", at: sentAt })),
            ),
            Effect.catch((error) =>
              Effect.gen(function* () {
                yield* ports.log(
                  `A schedule's run didn't reach its conversation: ${failureAccount(isThrown(error) ? error.error : error)}`,
                );
                // Not sent again: the schedule says why, in the failure's own plain line.
                return { outcome: "skipped" as const, at: yield* now, reason: unsentReason(error) };
              }),
            ),
          ),
        ).pipe(
          // Matter quit on its way: handled, so never sent again, and the
          // schedule says so rather than nothing.
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              const began = yield* Ref.get(sending);
              const reason = began ? QUIT_WHILE_SENDING : QUIT_BEFORE_SENT;
              yield* Effect.ignore(
                note(schedule.id, { outcome: "skipped", at: yield* now, reason }),
              );
            }),
          ),
        );
        yield* note(schedule.id, last);
      }),
    );
  });
  /** A run missed at its time is skipped, saying why. */
  const skip = Effect.fn("Scheduler.skip")(function* (
    schedule: Schedule,
    due: Due,
    last: ScheduleLast,
  ) {
    yield* forget(schedule.id);
    yield* change(ranEdit(schedule, due, yield* now, yield* ports.zone, last));
  });
  /** A run in the service's scope, once per schedule at a time; its record
   * that couldn't be written is the log's (`unsaved` holds the next). */
  const go = (id: string, work: Effect.Effect<void, ChangeFailure>, what: string) =>
    FiberMap.run(
      runs,
      id,
      work.pipe(
        Effect.catch((error) => ports.log(`${what} wasn't recorded: ${failureAccount(error)}`)),
        Effect.ensuring(Queue.offer(rearm, undefined)),
      ),
      { onlyIfMissing: true },
    );

  /** Looks once: what is due runs, what was missed is skipped. `started` is
   * when runs began: one due before it was missed while Matter was closed. */
  const look = Effect.fn("Scheduler.look")(function* (started: number) {
    const at = yield* now;
    const failed = yield* Ref.get(unsaved);
    // A write failed: the next look is a minute on.
    if (failed !== undefined && at < failed + LOOK_MS) return;
    const zone = yield* ports.zone;
    for (const schedule of yield* store.current) {
      const due = next(schedule, zone);
      if (!due || due.at > at || (yield* FiberMap.has(runs, schedule.id))) continue;
      const held = (yield* Ref.get(waiting)).get(schedule.id) === due.slot;
      const skipped = (reason: string) =>
        go(
          schedule.id,
          skip(schedule, due, { outcome: "skipped", at, reason }),
          "A schedule's missed run",
        );
      // Due before Matter started its runs, it was missed however recent.
      if (!held && due.at < started) yield* skipped("It didn't go: Matter was closed then.");
      else if (held || at - due.at <= MISSED_MS)
        yield* go(schedule.id, run(schedule, due), "A schedule's run");
      else
        yield* skipped(
          failed === undefined
            ? "It didn't go: the computer was asleep then."
            : "It didn't go: Matter couldn't save its schedules then.",
        );
    }
  });
  /** How long to sleep: to the soonest run not on its way or waiting for its
   * quark, at most `LOOK_MS` while any schedule has a run to come; none to
   * sleep to while none has one. */
  const sleepFor = Effect.gen(function* () {
    const zone = yield* ports.zone;
    let soonest = Number.POSITIVE_INFINITY;
    let any = false;
    const held = yield* Ref.get(waiting);
    for (const schedule of yield* store.current) {
      const due = next(schedule, zone);
      if (!due) continue;
      any = true;
      if ((yield* FiberMap.has(runs, schedule.id)) || held.has(schedule.id)) continue;
      soonest = Math.min(soonest, due.at);
    }
    if (!any) return undefined;
    const failed = yield* Ref.get(unsaved);
    // A write failed: nothing goes until a minute on.
    if (failed !== undefined) soonest = Math.max(soonest, failed + LOOK_MS);
    return Math.min(LOOK_MS, Math.max(0, soonest - (yield* now)));
  });
  /** The scheduler from `started` on: it looks, sleeps to what comes next,
   * and looks again when that comes or something wakes it. */
  const scheduling = (started: number) =>
    Effect.forever(
      Effect.gen(function* () {
        yield* writes.withPermit(look(started));
        // Sleeps to what comes next, worked out again whenever a run ends.
        for (;;) {
          const wait = yield* writes.withPermit(sleepFor);
          const woken = Effect.as(Queue.take(wake), "look" as const);
          const until = yield* Effect.raceAll([
            woken,
            Effect.as(Queue.take(rearm), "rearm" as const),
            ...(wait === undefined
              ? []
              : [Effect.as(Effect.sleep(Duration.millis(wait)), "look" as const)]),
          ]);
          if (until === "look") return;
        }
      }),
    );

  return Scheduler.of({
    views,
    book,
    published,
    add: (conversation, draft) =>
      Effect.gen(function* () {
        yield* refuseReplaced(conversation);
        yield* refusePassed(draft);
        return yield* keep({
          id: randomUUID(),
          conversation,
          text: draft.text,
          repeat: draft.repeat,
          on: draft.on,
          after: startAt(draft.repeat, yield* now, yield* ports.zone),
        });
      }),
    continueAt: (conversation, reset) =>
      Effect.gen(function* () {
        if (
          (yield* store.current).some(
            ({ repeat, conversation: on }) =>
              repeat.kind === "reset" &&
              repeat.turn === reset.turn &&
              sameConversation(on, conversation),
          )
        )
          return yield* new ScheduleExists({});
        const repeat: ResetRule = { kind: "reset", ...reset };
        const at = yield* now;
        if (passed(repeat, at, yield* ports.zone)) return yield* new LimitResetPast({});
        yield* refuseReplaced(conversation);
        return yield* keep({ id: randomUUID(), conversation, repeat, on: true, after: at });
      }),
    update: (id, draft, shown) =>
      Effect.gen(function* () {
        if ((yield* store.current).find((each) => each.id === id)?.repeat.kind === "reset")
          return yield* new ScheduleFixed({});
        yield* refusePassed(draft);
        const at = yield* now;
        const zone = yield* ports.zone;
        yield* change(
          (kept) =>
            shown &&
            !stillShown(
              kept.find((each) => each.id === id),
              shown,
            )
              ? Effect.fail(new ScheduleChanged({}))
              : Effect.succeed(
                  kept.map((schedule) => {
                    // Continue at reset's is refused above, and stays as it is.
                    if (schedule.id !== id || schedule.repeat.kind === "reset") return schedule;
                    const afresh =
                      draft.on !== schedule.on ||
                      JSON.stringify(schedule.repeat) !== JSON.stringify(draft.repeat);
                    return {
                      ...schedule,
                      text: draft.text,
                      repeat: draft.repeat,
                      on: draft.on,
                      after: afresh ? startAt(draft.repeat, at, zone) : schedule.after,
                    };
                  }),
                ),
          id,
        );
      }),
    remove: (id, shown) =>
      Effect.gen(function* () {
        yield* change((kept) => {
          const schedule = kept.find((each) => each.id === id);
          if (shown && schedule && !stillShown(schedule, { ...shown, on: schedule.on }))
            return Effect.fail(new ScheduleChanged({}));
          return Effect.succeed(kept.filter((each) => each.id !== id));
        }, id);
        yield* forget(id);
      }),
    runNow: Effect.fn("Scheduler.runNow")(function* (id: string) {
      const schedule = (yield* store.current).find((each) => each.id === id);
      if (!schedule) return yield* new ScheduleNotFound({});
      if (schedule.repeat.kind === "reset") return yield* new ScheduleFixed({});
      if ((yield* Ref.get(unsaved)) !== undefined) return yield* new SchedulesUnsaved({});
      const readiness = yield* ports.readiness(schedule.conversation);
      if (readiness.kind === "gone") {
        yield* collect;
        return yield* new ScheduleNotFound({});
      }
      if (readiness.kind !== "ready") {
        const skipped: ScheduleLast = {
          outcome: "skipped",
          at: yield* now,
          reason:
            readiness.kind === "skip"
              ? readiness.reason
              : "It didn't go: its quark was starting or stopping.",
        };
        yield* note(id, skipped);
        return skipped;
      }
      // Its own ID, never a slot's: a second Run now is a second run, and
      // the conversation keeps each once.
      const last = yield* ports.prepare(schedule.conversation).pipe(
        Effect.andThen(
          ports.submit(schedule.conversation, {
            text: textOf(schedule),
            schedule: { id, occurrence: `${id}@now:${randomUUID()}` },
          }),
        ),
        Effect.andThen(Effect.map(now, (at): ScheduleLast => ({ outcome: "sent", at }))),
        Effect.catch((error) =>
          Effect.gen(function* () {
            yield* ports.log(
              `Run now didn't reach its conversation: ${failureAccount(isThrown(error) ? error.error : error)}`,
            );
            return { outcome: "skipped" as const, at: yield* now, reason: unsentReason(error) };
          }),
        ),
      );
      yield* note(id, last);
      return last;
    }),
    collect,
    check: Queue.offer(wake, undefined).pipe(Effect.asVoid),
    start: Effect.gen(function* () {
      const started = yield* now;
      yield* FiberHandle.run(looking, scheduling(started), { onlyIfMissing: true });
    }),
    idle: Effect.gen(function* () {
      // A run's end wakes a look, which may start another: settled once a
      // turn of every fiber leaves none on its way.
      for (;;) {
        yield* Effect.yieldNow;
        if ((yield* FiberMap.size(runs)) === 0) {
          yield* Effect.yieldNow;
          if ((yield* FiberMap.size(runs)) === 0) return;
        }
        yield* Effect.ignore(FiberMap.awaitEmpty(runs));
      }
    }),
  });
}).pipe(Effect.withSpan("Scheduler.make"));

/** Why a run that didn't reach its conversation was skipped, in the person's
 * words: its failure's own line; the agent process ending as it went in
 * leaves its fate unknown, which is never sent again. */
function unsentReason(failure: SendFailure): string {
  const { code, message } = problemOf(isThrown(failure) ? failure.error : failure);
  if (code === undefined) return "It didn't go: Matter couldn't send it.";
  if (code === "AGENT_ENDED")
    return "Matter's agent stopped while sending it, so it may not have gone.";
  return didntGo(message);
}

/** A run's skip, from a failure's own line, which may name anything: said
 * as a sentence of its own after "It didn't go". */
export const didntGo = (message: string) => `It didn't go. ${message}`;

/** A usage limit nothing took over continues at its reset by itself, as
 * Continue at reset sets it; the person cancels it in the conversation. The
 * scheduler hears the agent's limits for the scope it is asked in. */
export const continuesAtReset = Effect.fn("Scheduler.continuesAtReset")(function* (
  limited: Listeners<{ owner: ConversationAddress; reset: Omit<ResetRule, "kind"> }>,
) {
  const scheduler = yield* Scheduler;
  const ports = yield* SchedulerPorts;
  const inTurn = yield* FiberSet.makeRuntime<never>();
  yield* limited.heard(
    ({ owner, reset }) =>
      void inTurn(
        scheduler
          .continueAt(owner, reset)
          .pipe(
            Effect.catch((error) =>
              ports.log(`A usage limit won't continue by itself: ${failureAccount(error)}`),
            ),
          ),
      ),
  );
});
