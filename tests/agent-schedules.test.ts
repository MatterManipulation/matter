import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as TestClock from "effect/testing/TestClock";
import { expect, onTestFinished, test } from "vitest";
import { Schedules } from "../src/home/schedules.ts";
import {
  type Caller,
  MATTER_AGENT,
  outsideCaller,
  quarkCaller,
  requestCallerFor,
} from "../src/quark-host/callers.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Scripts } from "../src/quark-host/scripts.ts";
import { askedIn, MATTER_REQUESTER } from "../src/sdk/confirmations.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { type ScheduleRepeat, scheduleName } from "../src/sdk/schedules.ts";
import { agentSchedules, scheduleRunLine } from "../src/server/agent-schedules.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { Scheduler, SchedulerPorts } from "../src/server/scheduler.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { type Answer, agentRequest, testTools } from "./endpoint-on.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const ZONE = "Europe/Brussels";
/** How the window writes clock times: 12-hour, as the person chose, in a language that writes 24. */
const CLOCK = { format: "12h", locale: "en-GB" } as const;
const RECORD = "a".repeat(32);
const BUILDER_AGENT = { installation: "code-1", key: "builder" };
const BUILDER = quarkCaller(BUILDER_AGENT, RECORD);
const WEEKDAYS_NINE: ScheduleRepeat = {
  kind: "days",
  days: ["mon", "tue", "wed", "thu", "fri"],
  hour: 9,
  minute: 0,
};
const ASK = { text: "Ask me what I'm working on today", repeat: WEEKDAYS_NINE };

/** Matter's schedule tools as the endpoint serves them, over main's
 * scheduler on a home of their own and Matter's waiting card, on a Monday
 * at 13:00 in Brussels. */
async function scheduleBench() {
  const home = await tempFolder("agent-schedules");
  /** The record under the builder's key now, which it can be made again under. */
  let record = RECORD;
  /** Each message a run handed its conversation, and under which run. */
  const submitted: { text: string; occurrence: string }[] = [];
  const queue = confirmationQueue();
  const runtime = ManagedRuntime.make(
    onHome(
      home,
      Scheduler.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Schedules.layer,
            Layer.succeed(SchedulerPorts, {
              zone: Effect.succeed(ZONE),
              recordOf: () => Effect.sync(() => record),
              readiness: () => Effect.succeed({ kind: "ready" as const }),
              prepare: () => Effect.void,
              submit: (_conversation, { text, schedule }) =>
                Effect.sync(() => {
                  submitted.push({ text, occurrence: schedule.occurrence });
                }),
              tell: () => Effect.void,
              quarksReady: () => Effect.succeed({ kind: "ready" as const }),
              nameOf: () => Effect.succeed(undefined),
              log: () => Effect.void,
            }),
            // No schedule here is a check: checks.test.ts has those.
            Layer.succeed(Scripts, {} as Scripts["Service"]),
            Layer.succeed(QuarkStates, {} as QuarkStates["Service"]),
            Layer.succeed(Confirmations, queue.service),
          ),
        ),
      ),
    ).pipe(Layer.provideMerge(TestClock.layer())),
  );
  onTestFinished(() => runtime.dispose());
  await runtime.runPromise(TestClock.setTime(Date.parse("2026-10-26T12:00:00Z")));
  const service = await runtime.runPromise(Scheduler.use(Effect.succeed));
  const scheduler = {
    views: () => runtime.runSync(service.views),
    add: (...args: Parameters<typeof service.add>) => runtime.runPromise(service.add(...args)),
    update: (...args: Parameters<typeof service.update>) =>
      runtime.runPromise(service.update(...args)),
    continueAt: (...args: Parameters<typeof service.continueAt>) =>
      runtime.runPromise(service.continueAt(...args)),
  };
  const answer: Answer<Parameters<typeof agentSchedules>[0]> = (request, signal, turns, asker) =>
    runtime.runPromise(
      agentSchedules(request, {
        ...(turns ? { turns } : {}),
        ...(asker ? { asker } : {}),
        clock: CLOCK,
      }),
      { signal },
    );
  const describeAgent = () =>
    Effect.succeed({ record, quark: { id: "code", title: "Code" }, name: "Builder" });
  const tools = testTools(home, {
    state: { hostStatus: "ready", quarks: [] } as never,
    main: { schedules: answer },
  });
  onTestFinished(() => tools.dispose());
  const { tasks } = tools;
  const json = (result: CallToolResult) =>
    JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
  return {
    scheduler,
    queue,
    submitted,
    /** Calls one of the schedule tools as `caller` does, answering what it answered. */
    async call(name: string, input: unknown, caller: Caller = MATTER_AGENT) {
      return json(
        await tools.call(name, input, {
          ...agentRequest(caller),
          // Who asks, as Matter's endpoint names the caller.
          asker: requestCallerFor(caller, describeAgent),
        }),
      );
    },
    /** What the agent hears once the task `answer` names ends. */
    async result(answer: Record<string, unknown>, caller: Caller = MATTER_AGENT) {
      const task = answer.task as string;
      await tasks.ended(task);
      return json(tasks.status(task, caller));
    },
    /** The one card waiting now. */
    card() {
      const [card, ...more] = queue.snapshot();
      if (!card || more.length) throw new Error("Not one card waits");
      return card;
    },
    answer(decision: "confirmed" | "cancelled") {
      expect(queue.resolve({ id: this.card().id, decision })).toBe(true);
    },
    /** The builder's key gets another record, as when its agent is made again. */
    remake() {
      record = "b".repeat(32);
    },
  };
}

test("an agent's schedule is saved on the person's yes alone, exactly as the card showed it, in its own conversation", async () => {
  const bench = await scheduleBench();
  const answer = await bench.call(MATTER_TOOLS.scheduleSet, ASK);
  expect(answer).toMatchObject({ ok: true, status: "waiting" });
  const card = bench.card();
  expect(card).toMatchObject({ requester: MATTER_REQUESTER, caller: { kind: "matter-agent" } });
  // Its card draws in the conversation that asked.
  expect(askedIn(card)).toEqual({ kind: "matter" });
  expect(card.rows.map((row) => row.value)).toEqual(["Weekdays at 9:00 am"]);
  expect(card.details?.items.map((item) => item.body)).toEqual([ASK.text]);
  expect(bench.scheduler.views()).toEqual([]);

  bench.answer("confirmed");
  const { added } = await bench.result(answer);
  expect(bench.scheduler.views()).toMatchObject([
    { id: added, conversation: { kind: "matter" }, ...ASK, on: true },
  ]);
  // The agent reads it back, its next run on the computer's clock: Tuesday at 9:00.
  expect(await bench.call(MATTER_TOOLS.schedules, {})).toEqual({
    schedules: [{ name: ASK.text, id: added, ...ASK, on: true, next: "2026-10-27T09:00+01:00" }],
  });
});

test("a schedule the person declines is never saved", async () => {
  const bench = await scheduleBench();
  const answer = await bench.call(MATTER_TOOLS.scheduleSet, ASK);
  bench.answer("cancelled");
  expect(await bench.result(answer)).toMatchObject({ ok: false, code: "DECLINED" });
  expect(bench.scheduler.views()).toEqual([]);
});

test("an agent's schedule takes the rules of the person's form, refused before the person is asked", async () => {
  const bench = await scheduleBench();
  for (const input of [
    { ...ASK, text: "  " },
    { ...ASK, repeat: { ...WEEKDAYS_NINE, days: ["fri", "mon"] } },
    { ...ASK, repeat: { kind: "hours", every: 0 } },
  ])
    expect(await bench.call(MATTER_TOOLS.scheduleSet, input)).toMatchObject({
      ok: false,
      code: "INVALID_INPUT",
    });
  expect(bench.queue.snapshot()).toEqual([]);
});

test("an agent outside Matter has no conversation to schedule in, and the person is never asked", async () => {
  const bench = await scheduleBench();
  const id = await bench.scheduler.add({ kind: "matter" }, { ...ASK, on: true });
  for (const [name, input] of [
    [MATTER_TOOLS.schedules, {}],
    [MATTER_TOOLS.scheduleSet, ASK],
    [MATTER_TOOLS.scheduleSet, { id, on: false }],
    [MATTER_TOOLS.scheduleRemove, { id }],
    [MATTER_TOOLS.scheduleRun, { id }],
  ] as const)
    expect(await bench.call(name, input, outsideCaller("s1")), name).toMatchObject({
      ok: false,
      code: "SCHEDULE_NO_CONVERSATION",
    });
  expect(bench.queue.snapshot()).toEqual([]);
  expect(bench.scheduler.views()).toHaveLength(1);
});

test("a helper schedules in its own conversation, its card waiting over its tree's", async () => {
  const bench = await scheduleBench();
  const helper = {
    kind: "helper" as const,
    parent: { kind: "matter" as const },
    helper: "c".repeat(32),
  };
  const caller = { kind: "agent" as const, conversation: helper };
  const answer = await bench.call(
    MATTER_TOOLS.scheduleSet,
    { text: "Check the build", repeat: { kind: "hours", every: 3 } },
    caller,
  );
  expect(answer).toMatchObject({ ok: true, status: "waiting" });
  // As every card of a helper's: where its tree's agent's would be.
  expect(askedIn(bench.card())).toEqual({ kind: "matter" });
  bench.answer("confirmed");
  const { added } = await bench.result(answer, caller);
  expect(bench.scheduler.views()).toMatchObject([{ id: added, conversation: helper }]);
});

test("a quark's agent schedules in its own conversation, and sees and removes only that conversation's schedules", async () => {
  const bench = await scheduleBench();
  const mine = await bench.scheduler.add({ kind: "matter" }, { ...ASK, on: true });
  const answer = await bench.call(
    MATTER_TOOLS.scheduleSet,
    { text: "Check the build", repeat: { kind: "hours", every: 3 } },
    BUILDER,
  );
  const asking = { kind: "quark", ...BUILDER_AGENT, record: RECORD };
  // Named for the agent, its card draws in the life of the conversation that asked.
  expect(bench.card().caller).toMatchObject({
    kind: "quark-agent",
    quark: "Code",
    name: "Builder",
  });
  expect(askedIn(bench.card())).toEqual(asking);
  bench.answer("confirmed");
  const { added } = await bench.result(answer, BUILDER);
  expect(bench.scheduler.views().find((view) => view.id === added)?.conversation).toEqual(asking);
  const listed = async (caller: Caller) =>
    ((await bench.call(MATTER_TOOLS.schedules, {}, caller)).schedules as { id: string }[]).map(
      (each) => each.id,
    );
  expect(await listed(BUILDER)).toEqual([added]);
  expect(await listed(MATTER_AGENT)).toEqual([mine]);
  // Another conversation's schedule is no schedule of its own: nobody is
  // asked, and the agent is told its own next step.
  expect(await bench.call(MATTER_TOOLS.scheduleRemove, { id: mine }, BUILDER)).toMatchObject({
    ok: false,
    code: "SCHEDULE_NOT_FOUND",
    guidance: `List them with ${MATTER_TOOLS.schedules}.`,
  });
  expect(bench.queue.snapshot()).toEqual([]);
});

test("a quark's agent made again while the person decides doesn't get the schedule its last life asked for", async () => {
  const bench = await scheduleBench();
  const answer = await bench.call(MATTER_TOOLS.scheduleSet, ASK, BUILDER);
  bench.remake();
  bench.answer("confirmed");
  expect(await bench.result(answer, BUILDER)).toMatchObject({ ok: false, code: "AGENT_REPLACED" });
  expect(bench.scheduler.views()).toEqual([]);
});

test("a schedule goes on the person's yes to the card showing it, and stays when they changed it meanwhile", async () => {
  const bench = await scheduleBench();
  const first = await bench.scheduler.add({ kind: "matter" }, { ...ASK, on: true });
  const second = await bench.scheduler.add(
    { kind: "matter" },
    { text: "Plan the week", repeat: WEEKDAYS_NINE, on: true },
  );

  const removing = await bench.call(MATTER_TOOLS.scheduleRemove, { id: first });
  expect(bench.card().details?.items.map((item) => item.body)).toEqual([ASK.text]);
  expect(bench.scheduler.views()).toHaveLength(2);
  bench.answer("confirmed");
  expect(await bench.result(removing)).toEqual({ name: ASK.text, removed: first });
  expect(bench.scheduler.views().map((view) => view.id)).toEqual([second]);

  const changing = await bench.call(MATTER_TOOLS.scheduleRemove, { id: second });
  await bench.scheduler.update(second, {
    text: "Plan the month",
    repeat: WEEKDAYS_NINE,
    on: true,
  });
  bench.answer("confirmed");
  expect(await bench.result(changing)).toMatchObject({ ok: false, code: "SCHEDULE_CHANGED" });
  expect(bench.scheduler.views()).toMatchObject([{ id: second, text: "Plan the month" }]);
});

test("an agent changes its own schedule on the person's yes: only the fields it gave change, and off pauses it", async () => {
  const bench = await scheduleBench();
  const id = await bench.scheduler.add({ kind: "matter" }, { ...ASK, on: true });

  const pausing = await bench.call(MATTER_TOOLS.scheduleSet, { id, on: false });
  expect(bench.card()).toMatchObject({ title: "Pause a schedule?", confirmLabel: "Pause" });
  expect(bench.card().rows.map((row) => row.value)).toEqual(["Weekdays at 9:00 am"]);
  expect(bench.scheduler.views()).toMatchObject([{ id, on: true }]);
  bench.answer("confirmed");
  expect(await bench.result(pausing)).toEqual({ name: ASK.text, changed: id });
  expect(bench.scheduler.views()).toMatchObject([{ id, ...ASK, on: false }]);

  // A new message and repeat, the card showing each as it was and will be; it stays paused.
  const changing = await bench.call(MATTER_TOOLS.scheduleSet, {
    id,
    text: "Plan the week",
    repeat: { kind: "hours", every: 3 },
  });
  expect(bench.card()).toMatchObject({ title: "Change a schedule?", confirmLabel: "Change" });
  expect(bench.card().rows.map((row) => row.value)).toEqual([
    "Every 3 hours (was Weekdays at 9:00 am)",
  ]);
  expect(bench.card().details?.items).toEqual([
    { title: "Now", body: "Plan the week" },
    { title: "Was", body: ASK.text },
  ]);
  bench.answer("confirmed");
  expect(await bench.result(changing)).toEqual({ name: "Plan the week", changed: id });
  expect(bench.scheduler.views()).toMatchObject([
    { id, text: "Plan the week", repeat: { kind: "hours", every: 3 }, on: false },
  ]);

  const resuming = await bench.call(MATTER_TOOLS.scheduleSet, { id, on: true });
  expect(bench.card().title).toBe("Resume a schedule?");
  bench.answer("cancelled");
  expect(await bench.result(resuming)).toMatchObject({ ok: false, code: "DECLINED" });
  expect(bench.scheduler.views()).toMatchObject([{ id, on: false }]);
});

test("a one-off that had its run starts again when its agent gives it another repeat; one paused before it stays paused", async () => {
  const bench = await scheduleBench();
  const once = { text: "Stretch", repeat: { kind: "once", at: "2026-10-26T15:00" } } as const;
  const hourly = { kind: "hours", every: 2 } as const;
  const change = async (id: string) => {
    const changing = await bench.call(MATTER_TOOLS.scheduleSet, { id, repeat: hourly });
    const rows = bench.card().rows.map((row) => row.value);
    bench.answer("confirmed");
    return { rows, answer: await bench.result(changing) };
  };
  // Paused before its time: an earlier run, here Run now's, isn't that one's.
  const paused = await bench.scheduler.add({ kind: "matter" }, { ...once, on: false });
  await bench.call(MATTER_TOOLS.scheduleRun, { id: paused });
  expect((await change(paused)).rows).toHaveLength(1);
  expect(bench.scheduler.views()).toMatchObject([{ id: paused, repeat: hourly, on: false }]);

  const noon = { kind: "once", at: "2026-10-26T12:00" } as const;
  const ran = await bench.scheduler.add({ kind: "matter" }, { ...once, repeat: noon, on: false });
  await bench.call(MATTER_TOOLS.scheduleRun, { id: ran });
  const { rows, answer } = await change(ran);
  // Its card says that it runs.
  expect(rows).toEqual([expect.stringContaining("Every 2 hours"), "On"]);
  expect(answer).toMatchObject({ changed: ran, next: "2026-10-26T15:00+01:00" });
  expect(bench.scheduler.views()[1]).toMatchObject({ id: ran, repeat: hourly, on: true });
});

test("an agent's change goes only over what its card showed: the person's own change meanwhile stays", async () => {
  const bench = await scheduleBench();
  const id = await bench.scheduler.add({ kind: "matter" }, { ...ASK, on: true });
  const pausing = await bench.call(MATTER_TOOLS.scheduleSet, { id, on: false });
  await bench.scheduler.update(id, { ...ASK, text: "Plan the month", on: true });
  bench.answer("confirmed");
  expect(await bench.result(pausing)).toMatchObject({ ok: false, code: "SCHEDULE_CHANGED" });
  expect(bench.scheduler.views()).toMatchObject([{ id, text: "Plan the month", on: true }]);
});

test("a change of another conversation's schedule, or of Continue at reset, is refused before the person is asked", async () => {
  const bench = await scheduleBench();
  const mine = await bench.scheduler.add({ kind: "matter" }, { ...ASK, on: true });
  expect(
    await bench.call(MATTER_TOOLS.scheduleSet, { id: mine, on: false }, BUILDER),
  ).toMatchObject({ ok: false, code: "SCHEDULE_NOT_FOUND" });
  const reset = await bench.scheduler.continueAt(
    { kind: "matter" },
    { turn: "t1", engine: "claude", at: Date.parse("2026-10-26T15:00:00Z") },
  );
  expect(await bench.call(MATTER_TOOLS.scheduleSet, { id: reset, on: false })).toMatchObject({
    ok: false,
    code: "SCHEDULE_FIXED",
  });
  expect(bench.queue.snapshot()).toEqual([]);
});

test("an agent runs its own schedule now, unasked: its message goes in as the person's, under a run of its own", async () => {
  const bench = await scheduleBench();
  const id = await bench.scheduler.add({ kind: "matter" }, { ...ASK, on: false });
  expect(await bench.call(MATTER_TOOLS.scheduleRun, { id })).toEqual({ name: ASK.text, sent: id });
  expect(bench.queue.snapshot()).toEqual([]);
  expect(bench.submitted).toEqual([
    { text: ASK.text, occurrence: expect.stringMatching(new RegExp(`^${id}@now:`)) },
  ]);
  // Its next run and its switch stay as they were.
  expect(bench.scheduler.views()).toMatchObject([{ id, on: false, last: { outcome: "sent" } }]);
  // Another conversation's is no schedule of the caller's.
  expect(await bench.call(MATTER_TOOLS.scheduleRun, { id }, BUILDER)).toMatchObject({
    ok: false,
    code: "SCHEDULE_NOT_FOUND",
  });
  expect(bench.submitted).toHaveLength(1);
});

test("a run-now approval names the caller's schedule as Settings does, never another conversation's", () => {
  const id = "a0000000-0000-4000-8000-000000000001";
  const views = [
    {
      id,
      text: "Time to stretch.\nAsk about priorities",
      repeat: WEEKDAYS_NINE,
      on: false,
      conversation: { kind: "matter" as const },
    },
  ];
  expect(scheduleRunLine(JSON.stringify({ id }), MATTER_AGENT, views)).toBe(
    "Run “Time to stretch.” now",
  );
  for (const caller of [BUILDER, outsideCaller("s1"), undefined])
    expect(scheduleRunLine(JSON.stringify({ id }), caller, views)).toBeUndefined();
  for (const input of [
    undefined,
    "{",
    JSON.stringify({ id: "unknown" }),
    JSON.stringify({ id: "b0000000-0000-4000-8000-000000000002" }),
  ])
    expect(scheduleRunLine(input, MATTER_AGENT, views)).toBeUndefined();
});

test("a long message's name ends after a word", () => {
  expect(scheduleName(`${"word ".repeat(20)}\nmore`)).toBe(`${"word ".repeat(15)}word…`);
  expect(scheduleName("Plan the week")).toBe("Plan the week");
});
