import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { expect, onTestFinished, test } from "vitest";
import { STRICT, writeFailure } from "../src/home/file.ts";
import {
  MISSED_MS,
  type Schedule,
  type ScheduledMessage,
  Schedules,
} from "../src/home/schedules.ts";
import { listeners } from "../src/listeners.ts";
import type { CodedFailure } from "../src/sdk/coded-error.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { MatterState } from "../src/sdk/contracts.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import type { ResetRule, ScheduleDraft, ScheduleView } from "../src/sdk/schedules.ts";
import { scheduleDraftSchema } from "../src/sdk/schedules-schema.ts";
import {
  continuesAtReset,
  helperReadiness,
  QUIT_BEFORE_SENT,
  QUIT_WHILE_SENDING,
  type Readiness,
  readinessOf,
  Scheduler,
  SchedulerPorts,
} from "../src/server/scheduler.ts";
import { onHome, runOnHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const at = (iso: string) => Date.parse(iso);
const ZONE = "Europe/Brussels";
/** The schedules as a Matter starting on `home` now reads them. */
const kept = (home: string) =>
  runOnHome(home, Schedules.layer)(Schedules.use((schedules) => schedules.current));
const RECORD = "a".repeat(32);
const BUILDER = { kind: "quark", installation: "code-1", key: "builder", record: RECORD } as const;
const DAILY_NINE: ScheduleDraft = {
  text: "What's on today?",
  repeat: {
    kind: "days",
    days: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"],
    hour: 9,
    minute: 0,
  },
  on: true,
};

/** A conversation's queue as the agent process keeps it. */
function conversationQueue() {
  const kept = new Map<string, ScheduledMessage>();
  const sent: string[] = [];
  return {
    kept,
    /** Every run sent, by its ID, each time it was. */
    sent,
    take(message: ScheduledMessage) {
      sent.push(message.schedule.occurrence);
      kept.set(message.schedule.occurrence, message);
    },
  };
}

/** Matter's main on `home` from `start`: its schedules on the home's store,
 * the clock a `TestClock` the test moves, and its conversations the test's. */
async function mainOn(
  home: string,
  start: number,
  queue: ReturnType<typeof conversationQueue>,
  options: {
    /** Takes the run as its conversation's queue would. */
    submit?: (message: ScheduledMessage) => Promise<void>;
    readiness?: () => Readiness | Promise<Readiness>;
    zone?: () => string;
    /** Whether main has started its schedules' runs, as it does once its notices listen. */
    started?: boolean;
    /** Readies the conversation, as opening a quark's agent. */
    prepare?: () => Promise<void>;
    /** Waits before each write reaches the disk, as a slow one does. */
    hold?: () => Promise<void>;
    /** Refuses a write, as a full disk does, given what it would write: by throwing. */
    refuse?: (next: readonly Schedule[]) => void;
  } = {},
) {
  const logs: string[] = [];
  const zone = options.zone ?? (() => ZONE);
  const counted = () => Effect.runSync(SubscriptionRef.make(0));
  /** How often a conversation was asked whether it takes a run, readied, and sent one. */
  const asked = counted();
  const prepared = counted();
  const sent = counted();
  const bump = (count: SubscriptionRef.SubscriptionRef<number>) =>
    SubscriptionRef.update(count, (now) => now + 1);
  /** The home's schedules, each write held and refused as the test says. */
  const store = Layer.effect(
    Schedules,
    Effect.gen(function* () {
      const kept = yield* Schedules;
      return Schedules.of({
        current: kept.current,
        change: (edit) =>
          Effect.andThen(
            Effect.promise(() => options.hold?.() ?? Promise.resolve()),
            kept.change((now) =>
              Effect.flatMap(edit(now), (next) =>
                Effect.try({
                  try: () => {
                    options.refuse?.(next);
                    return next;
                  },
                  catch: (error) => writeFailure(join(home, "schedules.json"), error),
                }),
              ),
            ),
          ),
      });
    }),
  ).pipe(Layer.provide(Schedules.layer));
  const ports = Layer.succeed(SchedulerPorts, {
    zone: Effect.sync(zone),
    recordOf: () => Effect.succeed(RECORD),
    readiness: () =>
      Effect.andThen(
        bump(asked),
        Effect.promise(async () => options.readiness?.() ?? { kind: "ready" as const }),
      ),
    prepare: () =>
      Effect.andThen(
        bump(prepared),
        Effect.tryPromise({
          try: () => options.prepare?.() ?? Promise.resolve(),
          catch: (error) => error as CodedFailure,
        }),
      ),
    // Counted as it goes in: a queue may keep it and never answer.
    submit: (_conversation, message) =>
      options.submit
        ? Effect.andThen(
            bump(sent),
            Effect.tryPromise({
              try: () => options.submit?.(message) ?? Promise.resolve(),
              catch: (error) => error as CodedFailure,
            }),
          )
        : Effect.andThen(
            Effect.sync(() => queue.take(message)),
            bump(sent),
          ),
    log: (text) => Effect.sync(() => void logs.push(text)),
  });
  /** The test's clock: timers on a `TestClock`, and the wall clock ahead of
   * them by `away`, as after the computer slept, when no timer ran. */
  let away = 0;
  let timers: Effect.Success<ReturnType<typeof TestClock.make>> | undefined;
  const clock = Layer.effect(
    Clock.Clock,
    Effect.map(TestClock.make(), (made): Clock.Clock => {
      timers = made;
      const wall = () => made.currentTimeMillisUnsafe() + away;
      return {
        currentTimeMillisUnsafe: wall,
        currentTimeMillis: Effect.sync(wall),
        currentTimeNanosUnsafe: () => BigInt(wall()) * 1_000_000n,
        currentTimeNanos: Effect.sync(() => BigInt(wall()) * 1_000_000n),
        monotonicTimeNanosUnsafe: made.monotonicTimeNanosUnsafe,
        monotonicTimeNanos: made.monotonicTimeNanos,
        sleep: made.sleep,
      };
    }),
  );
  const runtime = ManagedRuntime.make(
    onHome(home, Scheduler.layer.pipe(Layer.provideMerge(Layer.mergeAll(store, ports)))).pipe(
      Layer.provideMerge(clock),
    ),
  );
  onTestFinished(() => runtime.dispose());
  const run = <A, E>(effect: Effect.Effect<A, E, Scheduler | SchedulerPorts>) =>
    runtime.runPromise(effect);
  await run(Effect.void);
  const testClock = timers;
  if (!testClock) throw new Error("The test's clock wasn't made");
  await run(testClock.setTime(start));
  const scheduler = await run(
    Effect.gen(function* () {
      return yield* Scheduler;
    }),
  );
  if (options.started !== false) await run(scheduler.start);
  /** Settles once `count` reaches `at`, as it comes, not looked for again and again. */
  const reaches = (count: SubscriptionRef.SubscriptionRef<number>, at: number) =>
    run(
      Effect.asVoid(
        Stream.runHead(Stream.filter(SubscriptionRef.changes(count), (now) => now >= at)),
      ),
    );
  return {
    scheduler: {
      add: (conversation: ConversationAddress, draft: ScheduleDraft) =>
        run(scheduler.add(conversation, draft)),
      update: (id: string, draft: ScheduleDraft) => run(scheduler.update(id, draft)),
      remove: (id: string) => run(scheduler.remove(id)),
      runNow: (id: string) => run(scheduler.runNow(id)),
      continueAt: (conversation: ConversationAddress, reset: Omit<ResetRule, "kind">) =>
        run(scheduler.continueAt(conversation, reset)),
      collect: () => run(scheduler.collect),
      check: () => run(scheduler.check),
      start: () => run(scheduler.start),
      views: () => runtime.runSync(scheduler.views),
      /** Matter quits: its scope's end ends what is on its way. */
      close: () => runtime.dispose(),
    },
    /** The schedules as main shows them now, their next runs by the clock now. */
    shown: () => runtime.runSync(scheduler.views),
    /** Whether the panel says the schedules can't be saved now. */
    unsaved: () => runtime.runSync(scheduler.book).unsaved === true,
    /** Moves the clock on, each timer running at its time, or back. */
    advance: (ms: number) =>
      run(
        ms >= 0
          ? testClock.adjust(ms)
          : testClock.setTime(testClock.currentTimeMillisUnsafe() + ms),
      ),
    /** The computer sleeps for `ms`: the wall clock moves and no timer runs,
     * then it wakes, as a late timer does. */
    asleep: (ms: number) => {
      away += ms;
      return run(scheduler.check);
    },
    /** Settles once the schedules as published satisfy `fits`. */
    whenShown: (fits: (shown: readonly ScheduleView[]) => boolean) =>
      run(
        Effect.asVoid(
          Stream.runHead(
            Stream.filter(SubscriptionRef.changes(scheduler.published), (book) =>
              fits(book.schedules),
            ),
          ),
        ),
      ),
    /** The scheduler hearing an agent's usage limits, while main runs. */
    hearLimits: async (limited: Parameters<typeof continuesAtReset>[0]) => {
      const scope = await run(Scope.make());
      onTestFinished(() => runtime.runPromise(Scope.close(scope, Exit.void)));
      await run(Scope.provide(continuesAtReset(limited), scope));
    },
    /** Settles once what is on its way has gone or been let go. */
    settle: () => run(scheduler.idle),
    /** Lets every fiber take its turns, as far as each goes without waiting
     * on the disk or the test. */
    turns: () => run(Effect.repeat(Effect.yieldNow, { times: 50 })),
    asked: () => runtime.runSync(SubscriptionRef.get(asked)),
    prepared: () => runtime.runSync(SubscriptionRef.get(prepared)),
    whenAsked: (at: number) => reaches(asked, at),
    whenPrepared: (at: number) => reaches(prepared, at),
    whenSent: (at: number) => reaches(sent, at),
    logs,
  };
}

test("a run is recorded before it goes: a quit on its way never sends it again", async () => {
  const home = await tempFolder("schedule-crash");
  const queue = conversationQueue();
  const first = await mainOn(home, at("2026-10-26T07:00:00Z"), queue, {
    // The queue keeps it, then main ends before hearing so.
    submit: (message) => {
      queue.take(message);
      return new Promise<never>(() => {});
    },
  });
  await first.scheduler.add({ kind: "matter" }, DAILY_NINE);
  const [schedule] = first.scheduler.views();
  expect(schedule?.next).toBe(at("2026-10-26T08:00:00Z"));
  await first.advance(60 * 60_000);
  await first.whenSent(1);
  await first.scheduler.close();
  // Handled before it went: tomorrow's is next, and the schedule says it may
  // not have reached its conversation.
  expect((await kept(home))[0]?.last).toMatchObject({
    outcome: "skipped",
    reason: QUIT_WHILE_SENDING,
  });

  const second = await mainOn(home, at("2026-10-26T08:00:30Z"), queue);
  await second.scheduler.check();
  await second.settle();
  expect(queue.sent).toHaveLength(1);
  expect([...queue.kept.values()]).toEqual([
    { text: "What's on today?", schedule: { id: schedule?.id, occurrence: queue.sent[0] } },
  ]);
  expect(second.shown()[0]?.next).toBe(at("2026-10-27T08:00:00Z"));
  await second.scheduler.close();
});
test("runs missed while Matter was closed are skipped as it starts, saying so, then go on time", async () => {
  const home = await tempFolder("schedule-missed");
  const queue = conversationQueue();
  const before = await mainOn(home, at("2026-10-26T10:00:00Z"), queue);
  await before.scheduler.add({ kind: "matter" }, DAILY_NINE);
  await before.scheduler.close();

  // Closed from Monday to Friday noon.
  const after = await mainOn(home, at("2026-10-30T11:00:00Z"), queue);
  await after.settle();
  expect(after.shown()[0]).toMatchObject({
    last: { outcome: "skipped", reason: "It didn't go: Matter was closed then." },
    next: at("2026-10-31T08:00:00Z"),
  });
  expect(queue.sent).toEqual([]);
  // Saturday at nine, by the timer.
  await after.advance(21 * 60 * 60_000);
  await after.whenSent(1);
  await after.scheduler.close();
});

test("a run missed while the computer slept is skipped, saying so; one found due within the minute goes", async () => {
  const home = await tempFolder("schedule-asleep");
  const queue = conversationQueue();
  const main = await mainOn(home, at("2026-10-26T07:00:00Z"), queue);
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  // Asleep from seven to ten: nothing looks until it wakes.
  await main.asleep(3 * 60 * 60_000);
  await main.settle();
  expect(main.shown()[0]?.last).toEqual({
    outcome: "skipped",
    at: at("2026-10-26T10:00:00Z"),
    reason: "It didn't go: the computer was asleep then.",
  });
  expect(queue.sent).toEqual([]);
  // The next one, found due within the minute it was looked for, goes.
  await main.advance(22 * 60 * 60_000 + MISSED_MS / 2);
  await main.whenSent(1);
  await main.scheduler.close();
});
test("a run its quark can't take is skipped, saying why; one whose quark is starting waits for it, however late", async () => {
  const home = await tempFolder("schedule-quark");
  const queue = conversationQueue();
  let readiness: Readiness = { kind: "skip", reason: "Code is off." };
  const main = await mainOn(home, at("2026-10-26T07:00:00Z"), queue, {
    readiness: () => readiness,
  });
  await main.scheduler.add(BUILDER, DAILY_NINE);
  for (let minute = 0; minute < 60; minute++) await main.advance(60_000);
  await main.settle();
  expect(main.shown()[0]).toMatchObject({
    last: { outcome: "skipped", at: at("2026-10-26T08:00:00Z"), reason: "Code is off." },
    next: at("2026-10-27T08:00:00Z"),
  });
  expect(queue.sent).toEqual([]);

  readiness = { kind: "waiting" };
  const before = main.asked();
  for (let minute = 0; minute < 24 * 60; minute++) await main.advance(60_000);
  await main.whenAsked(before + 1);
  // Asked again each minute while it settles, past the time a run is missed by.
  for (let minute = 0; minute < 10; minute++) {
    await main.advance(60_000);
    await main.settle();
  }
  expect(main.asked()).toBe(before + 11);
  expect(queue.sent).toEqual([]);
  expect(main.shown()[0]?.next).toBe(at("2026-10-27T08:00:00Z"));
  // The quark has started: the run goes.
  readiness = { kind: "ready" };
  await main.scheduler.check();
  await main.whenSent(1);
  await main.scheduler.close();
});
test("a run that didn't reach its conversation is skipped with why, in the failure's own line, and not sent again", async () => {
  const home = await tempFolder("schedule-unsent");
  const queue = conversationQueue();
  let failure: Error = matterFailureOf({
    code: "AGENT_NO_ENGINE",
    message: "No engine is chosen.",
  });
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), queue, {
    submit: async (message) => {
      queue.sent.push(message.schedule.occurrence);
      throw failure;
    },
  });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  await main.advance(60_000);
  await main.settle();
  expect(main.shown()[0]?.last).toMatchObject({
    outcome: "skipped",
    reason: "It didn't go. No engine is chosen.",
  });
  for (let minute = 0; minute < 30; minute++) await main.advance(60_000);
  await main.settle();
  expect(queue.sent).toHaveLength(1);
  // An unexpected failure says only that it couldn't be sent; the log has the rest.
  failure = new Error("EPIPE: broken pipe");
  await main.advance(23 * 60 * 60_000 + 30 * 60_000);
  await main.settle();
  expect(main.shown()[0]?.last).toMatchObject({
    reason: "It didn't go: Matter couldn't send it.",
  });
  expect(main.logs.join("\n")).toContain("EPIPE");
  await main.scheduler.close();
});
test("Matter's agent with no engine chosen skips the run, saying why", async () => {
  const home = await tempFolder("schedule-no-engine");
  const queue = conversationQueue();
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), queue, {
    submit: async () => {
      throw matterFailureOf({ code: "AGENT_NO_ENGINE", message: "No engine is chosen" });
    },
  });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  await main.advance(60_000);
  await main.settle();
  expect(main.shown()[0]).toMatchObject({
    last: { outcome: "skipped" },
    next: at("2026-10-27T08:00:00Z"),
  });
  await main.scheduler.close();
});

test("the person's changes are kept: off, on again from now, a new repeat, removed", async () => {
  const home = await tempFolder("schedule-changes");
  const queue = conversationQueue();
  const main = await mainOn(home, at("2026-10-26T10:00:00Z"), queue);
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  const id = main.shown()[0]?.id ?? "";
  await main.scheduler.update(id, { ...DAILY_NINE, on: false });
  expect(main.shown()[0]).toMatchObject({ on: false });
  expect(main.shown()[0]?.next).toBeUndefined();
  await main.advance(30 * 60_000);
  await main.scheduler.update(id, { ...DAILY_NINE, text: "Plan the day" });
  expect(main.shown()[0]).toMatchObject({
    text: "Plan the day",
    on: true,
    next: at("2026-10-27T08:00:00Z"),
  });
  // Another repeat counts from now.
  await main.advance(30 * 60_000);
  await main.scheduler.update(id, {
    ...DAILY_NINE,
    text: "Plan the day",
    repeat: { kind: "hours", every: 2 },
  });
  expect(main.shown()[0]?.next).toBe(at("2026-10-26T13:00:00Z"));
  expect((await kept(home))[0]).toMatchObject({
    repeat: { kind: "hours", every: 2 },
    on: true,
    after: at("2026-10-26T11:00:00Z"),
  });
  await main.scheduler.remove(id);
  expect(main.shown()).toEqual([]);
  await expect(main.scheduler.remove(id)).rejects.toMatchObject({ code: "SCHEDULE_NOT_FOUND" });
  await expect(main.scheduler.update(id, DAILY_NINE)).rejects.toMatchObject({
    code: "SCHEDULE_NOT_FOUND",
  });
  await main.scheduler.close();
});

test("a schedule goes with its agent's record", async () => {
  const home = await tempFolder("schedule-collect");
  const queue = conversationQueue();
  let readiness: Readiness = { kind: "ready" };
  const main = await mainOn(home, at("2026-10-26T10:00:00Z"), queue, {
    readiness: () => readiness,
  });
  await main.scheduler.add(BUILDER, DAILY_NINE);
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  readiness = { kind: "gone" };
  await main.scheduler.collect();
  expect(main.shown().map((view) => view.conversation)).toEqual([{ kind: "matter" }]);
  await main.scheduler.close();
});

test("an agent deleted while a run of its schedule is due takes the schedule with it before the run goes", async () => {
  const home = await tempFolder("schedule-deleted-due");
  const queue = conversationQueue();
  let deleted = false;
  let answer: (readiness: Readiness) => void = () => {};
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), queue, {
    // Its record read as the run comes due, answered once the agent is gone.
    readiness: () =>
      deleted
        ? { kind: "gone" }
        : new Promise((resolve) => {
            answer = resolve;
          }),
  });
  await main.scheduler.add(BUILDER, DAILY_NINE);
  await main.advance(60_000);
  await main.whenAsked(1);
  // Deleted as main deletes one: its record goes, then the schedules are collected.
  deleted = true;
  await main.scheduler.collect();
  expect(main.shown()).toEqual([]);
  // What was read before it went says it was ready: the run is let go all the same.
  answer({ kind: "ready" });
  await main.settle();
  expect(queue.sent).toEqual([]);
  expect(main.prepared()).toBe(0);
  await main.scheduler.close();
});

test("when the computer's time zone changes, the next run is its time by the new clock, with nothing written", async () => {
  const home = await tempFolder("schedule-zone");
  const queue = conversationQueue();
  let zone = ZONE;
  const main = await mainOn(home, at("2026-10-26T10:00:00Z"), queue, { zone: () => zone });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  expect(main.shown()[0]?.next).toBe(at("2026-10-27T08:00:00Z"));
  const stored = await readFile(join(home, "schedules.json"), "utf8");
  // Set at 11:00 on Monday: Tuesday's nine, now New York's.
  zone = "America/New_York";
  expect(main.shown()[0]?.next).toBe(at("2026-10-27T13:00:00Z"));
  await main.scheduler.check();
  expect(await readFile(join(home, "schedules.json"), "utf8")).toBe(stored);
  await main.scheduler.close();
});

test("a day's time that ran by one zone's clock doesn't run again when another zone reaches it", async () => {
  const home = await tempFolder("schedule-zone-again");
  const queue = conversationQueue();
  let zone = ZONE;
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), queue, { zone: () => zone });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  await main.advance(60_000);
  await main.settle();
  expect(main.shown()[0]?.last?.outcome).toBe("sent");
  // Flown west: New York reaches Monday's nine five hours later.
  zone = "America/New_York";
  await main.scheduler.check();
  await main.advance(5 * 60 * 60_000);
  await main.settle();
  expect(main.shown()[0]?.next).toBe(at("2026-10-27T13:00:00Z"));
  expect(queue.sent).toHaveLength(1);
  await main.scheduler.close();
});

test("a run whose time a clock set back hasn't come yet waits for it", async () => {
  const home = await tempFolder("schedule-clock-back");
  const queue = conversationQueue();
  let answer: () => void = () => {};
  let holding = true;
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), queue, {
    readiness: async () => {
      if (holding)
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
      return { kind: "ready" };
    },
  });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  await main.advance(60_000);
  await main.whenAsked(1);
  // The clock is set back an hour while the run's conversation is asked.
  await main.advance(-60 * 60_000);
  holding = false;
  answer();
  await main.settle();
  expect(queue.sent).toEqual([]);
  await main.advance(60 * 60_000);
  await main.whenSent(1);
  await main.scheduler.close();
});

test("a day's time skipped by one zone's clock isn't run when another zone reaches it", async () => {
  const home = await tempFolder("schedule-skip-zone");
  const queue = conversationQueue();
  let zone = ZONE;
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), queue, {
    zone: () => zone,
    readiness: () => ({ kind: "skip", reason: "Code is off." }),
  });
  await main.scheduler.add(BUILDER, DAILY_NINE);
  await main.advance(60_000);
  await main.settle();
  expect(main.shown()[0]?.last?.outcome).toBe("skipped");
  const asked = main.asked();
  zone = "America/New_York";
  await main.scheduler.check();
  await main.advance(5 * 60 * 60_000);
  await main.settle();
  expect(main.asked()).toBe(asked);
  expect(main.shown()[0]?.next).toBe(at("2026-10-27T13:00:00Z"));
  await main.scheduler.close();
});

test("a rule switched on again or given another repeat counts from now, whatever ran before", async () => {
  const home = await tempFolder("schedule-reset");
  const queue = conversationQueue();
  const main = await mainOn(home, at("2026-10-27T08:00:00Z"), queue);
  const every = (hours: number): ScheduleDraft => ({
    ...DAILY_NINE,
    repeat: { kind: "hours", every: hours },
  });
  await main.scheduler.add({ kind: "matter" }, every(2));
  await main.advance(2 * 60 * 60_000);
  await main.settle();
  expect(main.shown()[0]?.last?.outcome).toBe("sent");
  // The clock is corrected back a day, then the rule changes.
  await main.advance(-24 * 60 * 60_000);
  const id = main.shown()[0]?.id ?? "";
  await main.scheduler.update(id, every(3));
  expect(main.shown()[0]?.next).toBe(at("2026-10-26T13:00:00Z"));
  await main.scheduler.update(id, { ...every(3), on: false });
  await main.scheduler.update(id, every(3));
  expect(main.shown()[0]?.next).toBe(at("2026-10-26T13:00:00Z"));
  await main.scheduler.close();
});

test("a zone change first seen as a run comes due moves the run before anything goes", async () => {
  const home = await tempFolder("schedule-zone-due");
  const queue = conversationQueue();
  let zone = ZONE;
  const main = await mainOn(home, at("2026-10-26T07:00:00Z"), queue, { zone: () => zone });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  zone = "America/New_York";
  // Nine in Brussels: the timer set for it is the first to hear of New York.
  await main.advance(60 * 60_000);
  await main.settle();
  expect(main.shown()[0]?.next).toBe(at("2026-10-26T13:00:00Z"));
  expect(queue.sent).toEqual([]);
  await main.advance(5 * 60 * 60_000);
  await main.whenSent(1);
  await main.scheduler.close();
});

test("a run its schedule was switched off, removed or changed under, while its conversation was asked, is let go", async () => {
  const home = await tempFolder("schedule-stale");
  const queue = conversationQueue();
  let answer: (readiness: Readiness) => void = () => {};
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), queue, {
    readiness: () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  const id = main.shown()[0]?.id ?? "";
  const asked = (count: number) => main.whenAsked(count);

  await main.advance(60_000);
  await asked(1);
  await main.scheduler.update(id, { ...DAILY_NINE, text: "Plan the day" });
  answer({ kind: "ready" });
  // Let go, the run goes again at once, as the schedule now says.
  await asked(2);
  answer({ kind: "ready" });
  await main.whenSent(1);
  expect([...queue.kept.values()].map((message) => message.text)).toEqual(["Plan the day"]);

  await main.advance(24 * 60 * 60_000);
  await asked(3);
  await main.scheduler.update(id, { ...DAILY_NINE, on: false });
  answer({ kind: "ready" });
  await main.advance(48 * 60 * 60_000);
  await main.settle();
  expect(queue.sent).toHaveLength(1);

  await main.scheduler.update(id, DAILY_NINE);
  await main.advance(24 * 60 * 60_000);
  await asked(4);
  await main.scheduler.remove(id);
  answer({ kind: "ready" });
  await main.settle();
  expect(queue.sent).toHaveLength(1);
  await main.scheduler.close();
});

test("a run is let go when its schedule is still being written as it would go; once it goes, a change doesn't call it back", async () => {
  const home = await tempFolder("schedule-submission");
  const queue = conversationQueue();
  const gate = () => {
    let open = () => {};
    const shut = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { shut, open };
  };
  let readying: ReturnType<typeof gate> | undefined;
  let asking: ReturnType<typeof gate> | undefined;
  let writing: ReturnType<typeof gate> | undefined;
  let _prepared = 0;
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), queue, {
    prepare: () => {
      _prepared += 1;
      return readying?.shut ?? Promise.resolve();
    },
    readiness: async () => {
      await asking?.shut;
      return { kind: "ready" };
    },
    hold: () => writing?.shut ?? Promise.resolve(),
  });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  const id = main.shown()[0]?.id ?? "";

  // Switched off, its write still on its way as the run would go.
  asking = gate();
  await main.advance(60_000);
  await main.whenAsked(1);
  writing = gate();
  const off = main.scheduler.update(id, { ...DAILY_NINE, on: false });
  asking.open();
  // The run comes to the writes' lane, which the change holds.
  await main.turns();
  writing.open();
  await off;
  await main.advance(60_000);
  await main.settle();
  expect(queue.sent).toEqual([]);

  // Switched off while its agent opens: handled already, it goes.
  asking = undefined;
  writing = undefined;
  await main.scheduler.update(id, DAILY_NINE);
  readying = gate();
  await main.advance(24 * 60 * 60_000 - 60_000);
  await main.whenPrepared(1);
  await main.scheduler.update(id, { ...DAILY_NINE, on: false });
  readying.open();
  await main.whenSent(1);
  await main.scheduler.close();
});
test("a run whose conversation is being asked when the zone changes goes at the new zone's time", async () => {
  const home = await tempFolder("schedule-zone-asked");
  const queue = conversationQueue();
  let zone = ZONE;
  let answer: () => void = () => {};
  let holding = true;
  const main = await mainOn(home, at("2026-10-26T07:00:00Z"), queue, {
    zone: () => zone,
    readiness: async () => {
      if (holding)
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
      return { kind: "ready" };
    },
  });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  await main.advance(60 * 60_000);
  await main.whenAsked(1);
  zone = "America/New_York";
  await main.scheduler.check();
  expect(main.shown()[0]?.next).toBe(at("2026-10-26T13:00:00Z"));
  holding = false;
  answer();
  await main.settle();
  expect(queue.sent).toEqual([]);
  await main.advance(5 * 60 * 60_000);
  await main.whenSent(1);
  await main.scheduler.close();
});

test("a zone change needs no write: with the disk refusing every one, nothing goes at the old zone's time", async () => {
  const home = await tempFolder("schedule-zone-refused");
  const queue = conversationQueue();
  let zone = ZONE;
  let refusing = false;
  const main = await mainOn(home, at("2026-10-26T07:00:00Z"), queue, {
    zone: () => zone,
    refuse: () => {
      if (refusing) throw new Error("ENOSPC: no space left on device");
    },
  });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  refusing = true;
  zone = "America/New_York";
  // Nine in Brussels, three in New York: nothing goes at the old time.
  for (let minute = 0; minute < 60; minute++) await main.advance(60_000);
  await main.settle();
  expect(queue.sent).toEqual([]);
  // A run that can't be recorded first doesn't go.
  refusing = true;
  for (let minute = 0; minute < 5 * 60; minute++) await main.advance(60_000);
  await main.settle();
  expect(queue.sent).toEqual([]);
  expect(main.logs.join("\n")).toContain("ENOSPC");
  await main.scheduler.close();
});
test("nothing runs before main starts its schedules, and what comes due once it has goes", async () => {
  const home = await tempFolder("schedule-start");
  const queue = conversationQueue();
  const before = await mainOn(home, at("2026-10-26T07:00:00Z"), queue);
  await before.scheduler.add({ kind: "matter" }, DAILY_NINE);
  await before.scheduler.close();
  const main = await mainOn(home, at("2026-10-26T07:59:30Z"), queue, { started: false });
  await main.scheduler.check();
  await main.settle();
  await main.scheduler.start();
  await main.advance(30_000);
  await main.whenSent(1);
  await main.scheduler.close();
});

test("a run due before Matter started its runs is skipped however recent: Matter was closed then", async () => {
  const home = await tempFolder("schedule-reopened");
  const queue = conversationQueue();
  const before = await mainOn(home, at("2026-10-26T07:00:00Z"), queue);
  await before.scheduler.add({ kind: "matter" }, DAILY_NINE);
  await before.scheduler.close();
  // Opened again thirty seconds after nine.
  const after = await mainOn(home, at("2026-10-26T08:00:30Z"), queue);
  await after.settle();
  expect(after.shown()[0]?.last).toMatchObject({
    outcome: "skipped",
    reason: "It didn't go: Matter was closed then.",
  });
  expect(queue.sent).toEqual([]);
  await after.scheduler.close();
});

test("while the schedules can't be saved, no run goes, the panel says so, and the timer looks again a minute on until a write succeeds", async () => {
  const home = await tempFolder("schedule-unwritten");
  const queue = conversationQueue();
  let refusing = false;
  let refused = 0;
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), queue, {
    refuse: () => {
      if (!refusing) return;
      refused += 1;
      throw new Error("ENOSPC: no space left on device");
    },
  });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  refusing = true;
  await main.advance(60_000);
  await main.settle();
  expect(main.unsaved()).toBe(true);
  expect(refused).toBe(1);
  expect(queue.sent).toEqual([]);
  // Never at once again: a minute on.
  await main.advance(30_000);
  await main.settle();
  expect(refused).toBe(1);
  refusing = false;
  await main.advance(30_000);
  await main.whenSent(1);
  await main.settle();
  expect(main.unsaved()).toBe(false);
  expect(main.logs.join("\n")).toContain("ENOSPC");
  await main.scheduler.close();
});

test("a run handed over as the agent process ended may or may not have gone: the schedule says so, and it isn't sent again", async () => {
  const home = await tempFolder("schedule-agent-ended");
  let tries = 0;
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), conversationQueue(), {
    submit: async () => {
      tries += 1;
      throw matterFailureOf({
        code: "AGENT_ENDED",
        message: "Matter's agents stopped before answering.",
      });
    },
  });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  await main.advance(60_000);
  await main.settle();
  expect(main.shown()[0]?.last).toMatchObject({
    outcome: "skipped",
    reason: "Matter's agent stopped while sending it, so it may not have gone.",
  });
  for (let minute = 0; minute < 10; minute++) await main.advance(60_000);
  await main.settle();
  expect(tries).toBe(1);
  await main.scheduler.close();
});
test("a schedule set on an agent that was made again under its key is refused, and none is kept", async () => {
  const home = await tempFolder("schedule-replaced");
  const main = await mainOn(home, at("2026-10-26T07:00:00Z"), conversationQueue());
  await expect(
    main.scheduler.add({ ...BUILDER, record: "b".repeat(32) }, DAILY_NINE),
  ).rejects.toMatchObject({ code: "AGENT_REPLACED" });
  expect(main.scheduler.views()).toEqual([]);
  await main.scheduler.close();
});

test("a quark agent's conversation takes a run while its quark runs, waits while it settles, and is gone with its record", () => {
  const conversation = {
    kind: "quark" as const,
    installation: "code-1",
    key: "builder",
    record: "a".repeat(32),
  };
  const state = (
    status: MatterState["quarks"][number]["status"],
    hostStatus: MatterState["hostStatus"] = "ready",
  ) =>
    ({
      hostStatus,
      quarks: [{ installation: "code-1", status, manifest: { title: "Code" } }],
    }) as Pick<MatterState, "quarks" | "hostStatus">;
  expect(readinessOf(conversation, "a".repeat(32), state("ready")).kind).toBe("ready");
  expect(readinessOf(conversation, "a".repeat(32), state("starting")).kind).toBe("waiting");
  expect(readinessOf(conversation, "a".repeat(32), state("stopping")).kind).toBe("waiting");
  expect(readinessOf(conversation, "a".repeat(32), state("starting", "failed")).kind).toBe("skip");
  expect(readinessOf(conversation, "a".repeat(32), state("disabled")).kind).toBe("skip");
  expect(readinessOf(conversation, "a".repeat(32), state("failed")).kind).toBe("skip");
  expect(readinessOf(conversation, "b".repeat(32), state("ready")).kind).toBe("gone");
  expect(readinessOf(conversation, undefined, state("ready")).kind).toBe("gone");
});

test("a helper's schedule goes with its files, and with the life of the quark agent its tree is; else it runs as its tree takes runs", () => {
  const life = {
    kind: "quark" as const,
    installation: "code-1",
    key: "builder",
    record: "a".repeat(32),
  };
  const state = (status: MatterState["quarks"][number]["status"]) =>
    ({
      hostStatus: "ready",
      quarks: [{ installation: "code-1", status, manifest: { title: "Code" } }],
    }) as Pick<MatterState, "quarks" | "hostStatus">;
  const ofMatter = {
    kind: "helper" as const,
    parent: { kind: "matter" as const },
    helper: "c".repeat(32),
  };
  const ofQuark = { kind: "helper" as const, parent: life, helper: "c".repeat(32) };
  expect(helperReadiness(ofMatter, true, undefined, state("ready"), false).kind).toBe("ready");
  expect(helperReadiness(ofMatter, false, undefined, state("ready"), false).kind).toBe("gone");
  expect(helperReadiness(ofQuark, true, "a".repeat(32), state("ready"), false).kind).toBe("ready");
  expect(helperReadiness(ofQuark, true, "a".repeat(32), state("starting"), false).kind).toBe(
    "waiting",
  );
  expect(helperReadiness(ofQuark, true, "b".repeat(32), state("ready"), false).kind).toBe("gone");
  expect(helperReadiness(ofQuark, false, "a".repeat(32), state("ready"), false).kind).toBe("gone");
  // Of a tree another computer started: it takes runs only while that tree acts.
  const ofTree = {
    kind: "helper" as const,
    parent: {
      kind: "computer" as const,
      device: "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60",
      tree: "c".repeat(32),
    },
    helper: "c".repeat(32),
  };
  expect(helperReadiness(ofTree, true, undefined, state("ready"), true).kind).toBe("ready");
  expect(helperReadiness(ofTree, true, undefined, state("ready"), false).kind).toBe("gone");
});

test("a one-off runs once at its time on the clock and is then off; one for a time gone is refused", async () => {
  const home = await tempFolder("schedule-once");
  const queue = conversationQueue();
  const once: ScheduleDraft = {
    text: "Remind me to call the bank",
    repeat: { kind: "once", at: "2026-10-26T09:30" },
    on: true,
  };
  // Monday at 8:00 in Brussels.
  const main = await mainOn(home, at("2026-10-26T07:00:00Z"), queue);
  const id = await main.scheduler.add({ kind: "matter" }, once);
  expect(main.shown()[0]?.next).toBe(at("2026-10-26T08:30:00Z"));
  await main.advance(90 * 60_000);
  await main.settle();
  expect(main.shown()[0]).toMatchObject({ on: false, last: { outcome: "sent" } });
  expect(main.shown()[0]?.next).toBeUndefined();
  await main.advance(7 * 24 * 60 * 60_000);
  expect(queue.sent).toHaveLength(1);
  // Its time gone, it can't be switched on again as it is, nor another set for a time gone.
  await expect(main.scheduler.update(id, once)).rejects.toMatchObject({ code: "SCHEDULE_PAST" });
  await expect(
    main.scheduler.add(
      { kind: "matter" },
      { ...once, repeat: { kind: "once", at: "2026-10-26T09:00" } },
    ),
  ).rejects.toMatchObject({ code: "SCHEDULE_PAST" });
  expect(main.shown()).toMatchObject([{ id, on: false }]);
  await main.scheduler.close();
});

test("a one-off whose time came while Matter was closed is skipped as it starts, saying so, and is off", async () => {
  const home = await tempFolder("schedule-once-missed");
  const queue = conversationQueue();
  const before = await mainOn(home, at("2026-10-26T07:00:00Z"), queue);
  await before.scheduler.add(
    { kind: "matter" },
    { text: "Water the plants", repeat: { kind: "once", at: "2026-10-26T12:00" }, on: true },
  );
  await before.scheduler.close();

  const after = await mainOn(home, at("2026-10-27T07:00:00Z"), queue);
  await after.settle();
  expect(after.shown()[0]).toMatchObject({
    on: false,
    last: { outcome: "skipped", reason: "It didn't go: Matter was closed then." },
  });
  expect(queue.sent).toEqual([]);
  await after.scheduler.close();
});
test("Continue at reset sends continue once, at the reset instant whatever the zone, bound to its turn, and one per turn", async () => {
  const home = await tempFolder("schedule-continue");
  const queue = conversationQueue();
  const main = await mainOn(home, at("2026-10-26T13:20:00Z"), queue, {
    zone: () => "America/New_York",
  });
  const resets = at("2026-10-26T14:00:00Z");
  const continues = { turn: "t-9", engine: "claude" } as const;
  const reset = { at: resets, ...continues };
  await main.scheduler.continueAt({ kind: "matter" }, reset);
  await expect(main.scheduler.continueAt({ kind: "matter" }, reset)).rejects.toMatchObject({
    code: "SCHEDULE_EXISTS",
  });
  // Another conversation's turn of the same ID is its own.
  await main.scheduler.continueAt(
    { kind: "quark", installation: "i".repeat(32), key: "k", record: RECORD },
    reset,
  );
  expect(main.shown()[0]).toMatchObject({
    text: "continue",
    repeat: { kind: "reset", ...reset },
    next: resets,
    on: true,
  });
  await main.advance(40 * 60_000);
  await main.whenSent(2);
  expect([...queue.kept.values()][0]).toMatchObject({ text: "continue", continues });
  // Its one run had, it is off.
  await main.settle();
  expect(main.shown()[0]).toMatchObject({ on: false, last: { outcome: "sent" } });
  expect(main.shown()[0]?.next).toBeUndefined();
  await main.scheduler.close();
});

test("a reset run whose conversation moved on is skipped, saying so", async () => {
  const home = await tempFolder("schedule-moved-on");
  const queue = conversationQueue();
  const main = await mainOn(home, at("2026-10-26T13:20:00Z"), queue, {
    submit: async () => {
      throw matterFailureOf({
        code: "CONVERSATION_MOVED_ON",
        message: "The conversation went on since it stopped.",
      });
    },
  });
  await main.scheduler.continueAt(
    { kind: "matter" },
    { at: at("2026-10-26T14:00:00Z"), turn: "t-9", engine: "codex" },
  );
  await main.advance(40 * 60_000);
  await main.settle();
  expect(main.shown()[0]).toMatchObject({ on: false, last: { outcome: "skipped" } });
  await main.scheduler.close();
});

test("Continue at reset's schedule can't be edited into another, nor can a window or an agent set one", async () => {
  const home = await tempFolder("schedule-reset-fixed");
  const queue = conversationQueue();
  const main = await mainOn(home, at("2026-10-26T13:20:00Z"), queue);
  const reset = { at: at("2026-10-26T14:00:00Z"), turn: "t-9", engine: "claude" } as const;
  const id = await main.scheduler.continueAt({ kind: "matter" }, reset);
  const days: ScheduleDraft["repeat"] = { kind: "days", days: ["mon"], hour: 9, minute: 0 };
  await expect(
    main.scheduler.update(id, { text: "standup", repeat: days, on: true }),
  ).rejects.toMatchObject({ code: "SCHEDULE_FIXED" });
  expect(main.shown()[0]).toMatchObject({ text: "continue", repeat: { kind: "reset", ...reset } });
  // What a window or an agent sends names only the person's own repeats.
  for (const repeat of [
    { kind: "reset", ...reset },
    { kind: "instant", at: reset.at },
  ])
    expect(
      Schema.decodeUnknownResult(scheduleDraftSchema)(
        { text: "continue", repeat, on: true },
        STRICT,
      )._tag === "Success",
    ).toBe(false);
  // Removing it is how it goes.
  await main.scheduler.remove(id);
  expect(main.shown()).toEqual([]);
  await main.scheduler.close();
});

test("Run now sends the message once, now, under an ID of its own, also while it is off; its next run stays, and a second Run now is a second run", async () => {
  const home = await tempFolder("schedule-run-now");
  const queue = conversationQueue();
  const main = await mainOn(home, at("2026-10-26T10:00:00Z"), queue);
  const id = await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  const next = main.shown()[0]?.next;
  await main.advance(60_000);
  await main.scheduler.runNow(id);
  expect(queue.sent).toHaveLength(1);
  const [first] = queue.sent;
  expect(queue.kept.get(first ?? "")).toMatchObject({
    text: "What's on today?",
    schedule: { id },
  });
  expect(main.shown()[0]).toMatchObject({
    next,
    last: { outcome: "sent", at: at("2026-10-26T10:01:00Z") },
  });
  // Off, it still runs now, and stays off.
  await main.scheduler.update(id, { ...DAILY_NINE, on: false });
  await main.scheduler.runNow(id);
  expect(queue.sent).toHaveLength(2);
  expect(new Set(queue.sent).size).toBe(2);
  expect(main.shown()[0]).toMatchObject({ on: false });
  expect(main.shown()[0]?.next).toBeUndefined();
  // Back on, its runs come at their own times: Run now moved none.
  await main.scheduler.update(id, DAILY_NINE);
  expect(main.shown()[0]?.next).toBe(next);
  await main.scheduler.close();
});

test("Run now that its conversation can't take records why, as a run's; Continue at reset has none, and none goes while the schedules can't be saved", async () => {
  const home = await tempFolder("schedule-run-now-refused");
  const queue = conversationQueue();
  let readiness: Readiness = { kind: "skip", reason: "It didn't go: Code is off." };
  let refusing = false;
  const main = await mainOn(home, at("2026-10-26T10:00:00Z"), queue, {
    readiness: () => readiness,
    refuse: () => {
      if (refusing) throw new Error("ENOSPC: no space left on device");
    },
  });
  const id = await main.scheduler.add(BUILDER, DAILY_NINE);
  await main.scheduler.runNow(id);
  expect(queue.sent).toEqual([]);
  expect(main.shown()[0]).toMatchObject({
    last: { outcome: "skipped", reason: "It didn't go: Code is off." },
    next: at("2026-10-27T08:00:00Z"),
  });
  const reset = await main.scheduler.continueAt(BUILDER, {
    at: at("2026-10-26T14:00:00Z"),
    turn: "t-1",
    engine: "claude",
  });
  await expect(main.scheduler.runNow(reset)).rejects.toMatchObject({ code: "SCHEDULE_FIXED" });
  readiness = { kind: "ready" };
  refusing = true;
  await expect(main.scheduler.update(id, { ...DAILY_NINE, text: "Plan" })).rejects.toBeDefined();
  await expect(main.scheduler.runNow(id)).rejects.toMatchObject({ code: "SCHEDULES_UNSAVED" });
  expect(queue.sent).toEqual([]);
  await main.scheduler.close();
});

test("Matter quitting while a run asks its conversation ends the run there: nothing is recorded, nothing sent", async () => {
  const home = await tempFolder("schedule-quit-run");
  const queue = conversationQueue();
  const answered = Promise.withResolvers<Readiness>();
  const main = await mainOn(home, at("2026-10-26T07:59:00Z"), queue, {
    readiness: () => answered.promise,
  });
  await main.scheduler.add({ kind: "matter" }, DAILY_NINE);
  const [before] = await kept(home);
  await main.advance(60_000);
  await main.whenAsked(1);
  await main.scheduler.close();
  // Its quark answers once Matter has quit: no run is left to hear it.
  answered.resolve({ kind: "ready" });
  await answered.promise;
  // Not handled: the next Matter finds it as it was, and says it was closed then.
  expect(await kept(home)).toEqual([before]);
  expect(queue.sent).toEqual([]);
});

test("a usage limit the agent tells, which nothing took over, continues at its reset through the scheduler's own hearing", async () => {
  const home = await tempFolder("schedule-limited");
  const queue = conversationQueue();
  const main = await mainOn(home, at("2026-10-26T13:20:00Z"), queue);
  const limited = listeners<{ owner: ConversationAddress; reset: Omit<ResetRule, "kind"> }>();
  await main.hearLimits(limited);
  const reset = { at: at("2026-10-26T14:00:00Z"), turn: "t-9", engine: "claude" } as const;
  await Effect.runPromise(limited.tell({ owner: { kind: "matter" }, reset }));
  await main.whenShown((shown) => shown.length === 1);
  expect(main.shown()).toMatchObject([{ repeat: { kind: "reset", ...reset }, on: true }]);
  await main.advance(40 * 60_000);
  await main.whenSent(1);
});

it.effect("quitting after a run's record begins accounts for it and never sends it again", () =>
  Effect.gen(function* () {
    const kept = yield* Ref.make<readonly Schedule[]>([]);
    const recording = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
    const release = yield* Deferred.make<void>();
    const sent: ScheduledMessage[] = [];
    const layer = Scheduler.layer.pipe(
      Layer.provide(
        Layer.succeed(Schedules, {
          current: Ref.get(kept),
          change: (edit) =>
            Effect.gen(function* () {
              const before = yield* Ref.get(kept);
              const next = yield* edit(before);
              if (before[0] && next[0]?.after !== before[0].after) {
                yield* Effect.withFiber((fiber) => Deferred.succeed(recording, fiber));
                yield* Deferred.await(release);
              }
              yield* Ref.set(kept, next);
            }).pipe(Effect.uninterruptible),
        }),
      ),
      Layer.provide(
        Layer.succeed(SchedulerPorts, {
          zone: Effect.succeed("UTC"),
          readiness: () => Effect.succeed({ kind: "ready" }),
          recordOf: () => Effect.succeed(undefined),
          prepare: () => Effect.void,
          submit: (_to, message) => Effect.sync(() => void sent.push(message)),
          log: () => Effect.void,
        }),
      ),
    );
    const start = yield* Clock.currentTimeMillis;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const scheduler = Context.get(yield* Layer.build(layer), Scheduler);
        yield* scheduler.add(
          { kind: "matter" },
          { text: "check", on: true, repeat: { kind: "hours", every: 1 } },
        );
        yield* scheduler.start;
        yield* TestClock.adjust("1 hour");
        // The atomic record has begun, before preparation or submission.
        const run = yield* Deferred.await(recording);
        yield* Effect.sync(() => run.interruptUnsafe());
        yield* Deferred.succeed(release, undefined);
        yield* scheduler.idle;
      }),
    );
    const [schedule] = yield* Ref.get(kept);
    expect(schedule?.after).toBe(start + 3_600_000);
    expect(schedule?.last).toMatchObject({ outcome: "skipped", reason: QUIT_BEFORE_SENT });
    expect(sent).toEqual([]);
    // The next Matter starts on the same saved state, with the run handled.
    const reopened = Context.get(yield* Layer.build(layer), Scheduler);
    yield* reopened.start;
    yield* reopened.idle;
    expect(yield* Ref.get(kept)).toEqual([schedule]);
    expect(sent).toEqual([]);
  }),
);

/** A one-off run due in a minute whose preparation (or, with `inSubmit`,
 * whose sending) never ends, and Matter quitting meanwhile: what its
 * schedule says once Matter opens again, and how many sends began. */
const quitWhileRunning = (inSubmit: boolean) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("schedule-quit"));
    const scope = yield* Scope.make();
    const begun = yield* Deferred.make<void>();
    let submissions = 0;
    const layer = Scheduler.layer.pipe(
      Layer.provideMerge(Schedules.layer),
      Layer.provide(
        Layer.succeed(SchedulerPorts, {
          zone: Effect.succeed("UTC"),
          readiness: () => Effect.succeed({ kind: "ready" as const }),
          recordOf: () => Effect.succeed(undefined),
          prepare: () =>
            inSubmit
              ? Effect.void
              : Effect.andThen(Deferred.succeed(begun, undefined), Effect.never),
          submit: () =>
            Effect.andThen(
              Effect.sync(() => {
                submissions++;
              }),
              inSubmit
                ? Effect.andThen(Deferred.succeed(begun, undefined), Effect.never)
                : Effect.void,
            ),
          log: () => Effect.void,
        }),
      ),
    );
    const services = yield* Layer.build(onHome(home, layer)).pipe(Scope.provide(scope));
    const scheduler = Context.get(services, Scheduler);
    const at = yield* Clock.currentTimeMillis;
    yield* scheduler.add(
      { kind: "matter" },
      {
        text: "check",
        on: true,
        repeat: { kind: "once", at: new Date(at + 60_000).toISOString().slice(0, 16) },
      },
    );
    yield* scheduler.start;
    yield* TestClock.adjust("1 minute");
    yield* Deferred.await(begun);
    yield* Scope.close(scope, Exit.void);
    const reopened = yield* Schedules.use((store) => store.current).pipe(
      Effect.provide(onHome(home, Schedules.layer)),
    );
    return { submissions, schedule: reopened[0] };
  });

it.effect(
  "a run Matter quits before sending is handled, never sent again, and says Matter quit first",
  () =>
    Effect.gen(function* () {
      const { submissions, schedule } = yield* quitWhileRunning(false);
      expect(submissions).toBe(0);
      expect(schedule?.on).toBe(false);
      expect(schedule?.last).toMatchObject({ outcome: "skipped", reason: QUIT_BEFORE_SENT });
    }),
);

it.effect("a run Matter quits while sending says it may not have reached its conversation", () =>
  Effect.gen(function* () {
    const { submissions, schedule } = yield* quitWhileRunning(true);
    expect(submissions).toBe(1);
    expect(schedule?.last).toMatchObject({ outcome: "skipped", reason: QUIT_WHILE_SENDING });
  }),
);
