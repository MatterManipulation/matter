import { randomUUID } from "node:crypto";
import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { expect, test } from "vitest";
import { turnFailure } from "../src/agent/engine-failures.ts";
import { SIDE_PLAN } from "../src/agent/own-conversations.ts";
import { HELPER_PLAN } from "../src/agent/subagents.ts";
import { stepOf } from "../src/ui/conversation/tool-steps.ts";
import { effectTest } from "./claude-effect.ts";
import { waitEvent } from "./claude-harness.ts";

/** An app's call its conversation lets go. */

import {
  asked,
  driverWith,
  events,
  fakeEngine,
  fixture,
  flushSdk,
  frame,
  hostFor,
  limit,
  listening,
  opened,
  ownWork,
  replay,
  type Said,
  START,
  startedIn,
} from "./claude-harness.ts";

test("a subagent resumed into a new run works under its first call, and only its new run's end ends it", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.read(frame.call("agent-call", "Agent"));
  stream.read(frame.task("task_started", "run-1", "agent-call"));
  stream.read(frame.returned("agent-call"));
  stream.read(frame.task("task_notification", "run-1", "agent-call"));
  // Sent a message, it runs again, started from that message's call.
  stream.read(frame.call("send-call", "SendMessage"));
  stream.read(frame.task("task_started", "run-2", "send-call"));
  expect(events(said, "subagent").at(-1)).toMatchObject({ started: true });
  stream.read(frame.task("task_started", "run-2", "send-call"));
  expect(events(said, "subagent").at(-1)).not.toHaveProperty("started");
  stream.read(frame.said("two", "agent-call"));
  stream.read(frame.task("task_notification", "run-1", "agent-call"));
  const lives = () =>
    events(said, "subagent").map((event) => [event.call, event.state, event.summary]);
  expect(lives().at(-1)).toEqual(["agent-call", "running", undefined]);
  expect(events(said, "text")).toEqual([
    expect.objectContaining({ parent: "agent-call", turn: "turn-1", delta: "two" }),
  ]);
  stream.read(frame.task("task_notification", "run-2", "send-call"));
  expect(lives().at(-1)).toEqual(["agent-call", "done", "ended run-2"]);
});

test("when the engine ends, the turn it ran fails, a steer no turn took is unknown, and a prompt it never took in is dropped", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.steered("s1", "steer-1");
  stream.prompted("p2", "turn-2");
  stream.gone("Claude Code exited with code 1");
  expect(said).toEqual([
    { started: "turn-1" },
    { turnEnded: "turn-1", end: { outcome: "failed", ended: true } },
    { steerSettled: "steer-1", outcome: "unknown" },
    { dropped: "turn-2", code: "ENGINE_ENDED" },
  ]);
});

test("a turn an API failure ends names the cause Claude Code gives it, and keeps its words for the log", () => {
  const said =
    'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"},"request_id":"req_011"}';
  const failure = (error: string, parent: string | null = null) =>
    ({
      type: "assistant",
      uuid: randomUUID(),
      session_id: "s",
      parent_tool_use_id: parent,
      error,
      message: { id: `m-${randomUUID()}`, content: [{ type: "text", text: said }] },
    }) as unknown as SDKMessage;
  const failed = { ...(frame.result(["p1"]) as SDKResultMessage), is_error: true, result: said };
  const causes = new Map<string, string | undefined>([
    ["overloaded", "overloaded"],
    ["rate_limit", "rateLimited"],
    ["authentication_failed", "signedOut"],
    ["server_error", undefined],
    ["unknown", undefined],
  ]);
  // Claude Code's words for a failure of its model, the model's server or a model not there.
  const ofModel = new Set(["server_error"]);
  const lines = new Set<string>();
  for (const [error, cause] of causes) {
    const { said: heard, stream } = listening();
    stream.prompted("p1", "turn-1");
    stream.read(frame.echo("p1"));
    stream.read(failure(error));
    stream.read(failed);
    const end = heard.flatMap((entry) => ("turnEnded" in entry ? [entry.end] : []));
    expect(end).toEqual([
      {
        outcome: "failed",
        ...(cause ? { cause } : {}),
        ...(ofModel.has(error) ? { model: true } : {}),
        report: said,
      },
    ]);
    // The person's line names Claude, or its model, and none of what the API said.
    const line = turnFailure("claude", end[0]?.outcome === "failed" ? end[0] : {});
    expect(line).toContain(ofModel.has(error) ? "model" : "Claude");
    for (const internal of ["529", "overloaded_error", "req_011", "{"])
      expect(line).not.toContain(internal);
    lines.add(line);
  }
  expect(lines.size).toBe(causes.size);
  // The next turn's failure names only its own cause.
  const { said: heard, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.read(failure("overloaded"));
  stream.read(failed);
  stream.prompted("p2", "turn-2");
  stream.read(frame.echo("p2"));
  stream.read({ ...failed, user_message_uuids: ["p2"] });
  expect(heard.flatMap((entry) => ("turnEnded" in entry ? [entry.end] : []))).toEqual([
    { outcome: "failed", cause: "overloaded", report: said },
    { outcome: "failed", report: said },
  ]);
  // A turn the engine leaves without a result keeps its own cause, and the next one starts without it.
  const idle = {
    type: "system",
    subtype: "session_state_changed",
    state: "idle",
    uuid: randomUUID(),
    session_id: "s",
  } as unknown as SDKMessage;
  const left = listening();
  left.stream.prompted("p1", "turn-1");
  left.stream.read(frame.echo("p1"));
  left.stream.read(failure("overloaded"));
  left.stream.read(idle);
  left.stream.prompted("p2", "turn-2");
  left.stream.read(frame.echo("p2"));
  left.stream.read({ ...failed, user_message_uuids: ["p2"] });
  expect(left.said.flatMap((entry) => ("turnEnded" in entry ? [entry.end] : []))).toEqual([
    { outcome: "failed", cause: "overloaded", report: "The turn ended without a result" },
    { outcome: "failed", report: said },
  ]);
});

/** Claude Code's assistant frame for an API failure, as it writes one. */
const apiFailure = (error: string, extra: object = {}) =>
  ({
    type: "assistant",
    uuid: randomUUID(),
    session_id: "s",
    parent_tool_use_id: null,
    error,
    ...extra,
    message: { id: `m-${randomUUID()}`, content: [{ type: "text", text: "API Error" }] },
  }) as unknown as SDKMessage;
/** The error result that follows it, with the HTTP status it carries, if any. */
const failedResult = (status: number | undefined, result: string): SDKMessage =>
  ({
    ...(frame.result(["p1"]) as SDKResultMessage),
    is_error: true,
    result,
    ...(status === undefined ? {} : { api_error_status: status }),
  }) as SDKMessage;
const identities = (said: Said[]) =>
  said.flatMap((entry) =>
    "event" in entry && entry.event.kind === "identity" ? [entry.event.signedIn] : [],
  );
const ends = (said: Said[]) => said.flatMap((entry) => ("turnEnded" in entry ? [entry.end] : []));

test("an authentication failure whose result says 403 is an account that may not do this: it stays signed in", () => {
  // Claude Code labels a 403 authentication_failed too.
  const words =
    "Failed to authenticate. API Error: 403 Your organization does not have access to this model.";
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.read(apiFailure("authentication_failed"));
  stream.read(failedResult(403, words));
  expect(identities(said)).toEqual([]);
  expect(ends(said)).toEqual([{ outcome: "failed", denied: true, report: words }]);
  const line = turnFailure("claude", { denied: true });
  expect(line).not.toContain("sign in");
  expect(line).not.toContain("403");
});

test("an authentication failure whose result says 401, or no status, is a sign-out", () => {
  for (const status of [401, undefined]) {
    const { said, stream } = listening();
    stream.prompted("p1", "turn-1");
    stream.read(frame.echo("p1"));
    stream.read(apiFailure("authentication_failed"));
    // Nothing is decided before the result says which it was.
    expect(identities(said)).toEqual([]);
    stream.read(failedResult(status, "API Error: 401 Credentials expired."));
    expect(identities(said)).toEqual([false]);
    expect(ends(said)).toEqual([
      { outcome: "failed", cause: "signedOut", report: "API Error: 401 Credentials expired." },
    ]);
  }
});

test("a rate limit whose error carries a rejected limit with its reset is a usage limit with that reset, for its turn alone", () => {
  const words = "API Error: 429 rate limited";
  for (const rateLimitType of ["five_hour", undefined]) {
    const { said, stream } = listening();
    stream.prompted("p1", "turn-1");
    stream.read(frame.echo("p1"));
    stream.read(
      apiFailure("rate_limit", {
        api_error_params: {
          rate_limit_info: {
            status: "rejected",
            ...(rateLimitType ? { rateLimitType } : {}),
            resetsAt: 1_800_000_000,
          },
        },
      }),
    );
    stream.read(failedResult(429, words));
    // The next turn's rate limit, with no limit in its error, is too many requests for now.
    stream.prompted("p2", "turn-2");
    stream.read(frame.echo("p2"));
    stream.read(apiFailure("rate_limit"));
    stream.read({ ...(failedResult(429, words) as SDKResultMessage), user_message_uuids: ["p2"] });
    expect(ends(said)).toEqual([
      { outcome: "failed", cause: "usageLimit", resetsAt: 1_800_000_000_000, report: words },
      { outcome: "failed", cause: "rateLimited", report: words },
    ]);
  }
});

test("a limit the error carries that extra usage covers is no usage limit", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.read(
    apiFailure("rate_limit", {
      api_error_params: {
        rate_limit_info: { status: "rejected", resetsAt: 1_800_000_000, overageStatus: "allowed" },
      },
    }),
  );
  stream.read(failedResult(429, "API Error: 429"));
  expect(ends(said)).toEqual([
    { outcome: "failed", cause: "rateLimited", report: "API Error: 429" },
  ]);
});

test("a result alone with HTTP 529 or 429 ends its turn with what that status is", () => {
  for (const [status, cause] of [
    [529, "overloaded"],
    [429, "rateLimited"],
  ] as const) {
    const { said, stream } = listening();
    stream.prompted("p1", "turn-1");
    stream.read(frame.echo("p1"));
    stream.read(failedResult(status, `API Error: ${status}`));
    expect(ends(said)).toEqual([{ outcome: "failed", cause, report: `API Error: ${status}` }]);
  }
});

/** Claude Code's own work, as it answers a background task that finished. */
test("a message's frames that trail its turn's result begin no turn", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.read(frame.result(["p1"]));
  for (const event of [{ type: "message_delta", delta: {}, usage: {} }, { type: "message_stop" }])
    stream.read({
      type: "stream_event",
      uuid: randomUUID(),
      session_id: "s",
      parent_tool_use_id: null,
      event,
    } as unknown as SDKMessage);
  stream.read({
    type: "system",
    subtype: "session_state_changed",
    state: "idle",
    uuid: randomUUID(),
    session_id: "s",
  } as unknown as SDKMessage);
  expect(startedIn(said)).toEqual(["turn-1"]);
  expect(said.filter((entry) => "turnEnded" in entry)).toHaveLength(1);
});

test("a turn the engine began itself takes a steer, and Stop stops it", () => {
  const { said, stream } = listening();
  stream.read(ownWork("Checking"));
  const [own] = startedIn(said);
  expect(stream.busy).toBe(true);
  expect(stream.steered("s1", "steer-1")).toBe(true);
  stream.read(frame.echo("s1"));
  expect(stream.interrupting()).toBe(true);
  stream.read(frame.result(["s1"], "aborted_tools"));
  stream.interrupted([]);
  expect(said.filter((entry) => "steerSettled" in entry || "turnEnded" in entry)).toEqual([
    { steerSettled: "steer-1", outcome: "joined" },
    { turnEnded: own, end: expect.objectContaining({ outcome: "cancelled" }) },
  ]);
});

test("Matter's message the engine takes in while it runs a turn of its own ends that turn there, and starts Matter's", () => {
  const { said, stream } = listening();
  stream.read(ownWork("Checking"));
  const [own] = startedIn(said);
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.read(ownWork("And yours"));
  expect(events(said, "text").at(-1)).toMatchObject({ turn: "turn-1", delta: "And yours" });
  stream.read(frame.result(["p1"]));
  expect(startedIn(said)).toEqual([own, "turn-1"]);
  // Turns never overlap: the engine's ends as Matter's starts.
  expect(said.filter((entry) => "started" in entry || "turnEnded" in entry)).toEqual([
    { started: own },
    { turnEnded: own, end: { outcome: "completed" } },
    { started: "turn-1" },
    { turnEnded: "turn-1", end: expect.objectContaining({ outcome: "completed" }) },
  ]);
});

test("when the engine ends, a turn it began itself fails", () => {
  const { said, stream } = listening();
  stream.read(ownWork("Checking"));
  const [own] = startedIn(said);
  stream.gone("Claude Code exited with code 1");
  expect(said.filter((entry) => "turnEnded" in entry)).toEqual([
    { turnEnded: own, end: { outcome: "failed", ended: true } },
  ]);
});

const system = (message: Record<string, unknown>) =>
  ({ type: "system", uuid: randomUUID(), session_id: "s", ...message }) as unknown as SDKMessage;
const tasks = (...ids: string[]) =>
  system({
    subtype: "background_tasks_changed",
    tasks: ids.map((task_id) => ({ task_id, task_type: "local_bash", description: "sleep" })),
  });
const session = (state: "running" | "idle") => system({ subtype: "session_state_changed", state });
const notified = (task_id: string, status: "completed" | "stopped") =>
  system({ subtype: "task_notification", task_id, status, output_file: "", summary: "" });
/** What was said of background work and of turns, in order. */
const worked = (said: Said[]) =>
  said.flatMap((entry) =>
    "event" in entry && entry.event.kind === "background"
      ? [entry.event.running ? "works" : "rests"]
      : "started" in entry
        ? ["turn"]
        : "turnEnded" in entry
          ? ["ended"]
          : [],
  );

test("Claude's background work is told as it starts and once all of it has ended and Claude is idle", () => {
  const { said, stream } = listening();
  for (const each of [tasks("t1"), tasks("t1", "t2"), tasks("t2"), session("running"), tasks()])
    stream.read(each);
  expect(worked(said)).toEqual(["works"]);
  stream.read(session("idle"));
  expect(worked(said)).toEqual(["works", "rests"]);
});

// The order Claude Code wrote (2.1.281, 2.1.319): the level empties before or
// after the task's notification, and its turn's first words come seconds later.
test.each([
  ["before", [tasks(), notified("t1", "completed")]],
  ["after", [notified("t1", "completed"), tasks()]],
] as const)(
  "a run's end is background work until the turn it wakes begins: the level empties %s its notification",
  (_order, ends) => {
    const { said, stream } = listening();
    for (const each of [tasks("t1"), session("idle"), ...ends, session("running")])
      stream.read(each);
    expect(worked(said)).toEqual(["works"]);
    stream.read(ownWork("It passed"));
    expect(worked(said)).toEqual(["works", "turn", "rests"]);
    stream.read(frame.result([]));
    stream.read(session("idle"));
    expect(worked(said)).toEqual(["works", "turn", "rests", "ended"]);
  },
);

test.each([
  ["before", [tasks(), notified("t1", "stopped")]],
  ["after", [notified("t1", "stopped"), tasks()]],
] as const)(
  "a run that was stopped wakes no turn, so it is no background work: the level empties %s its notification",
  (_order, ends) => {
    const { said, stream } = listening();
    for (const each of [tasks("t1"), session("idle"), ...ends]) stream.read(each);
    expect(worked(said)).toEqual(["works", "rests"]);
  },
);

test("a recorded subagent's end stays background work until the turn it wakes", () => {
  expect(worked(replay(fixture("subagent")))).toEqual([
    "turn",
    "works",
    "ended",
    "turn",
    "rests",
    "ended",
  ]);
});

test("a task Claude marks ambient isn't background work, alone or beside one that is", () => {
  const { said, stream } = listening();
  const task = (task_id: string, ambient?: true) => ({
    task_id,
    task_type: "local_bash",
    description: "watch",
    ...(ambient ? { ambient } : {}),
  });
  const watcher = task("w1", true);
  const heard = (tasks: ReturnType<typeof task>[]) => {
    stream.read({
      type: "system",
      subtype: "background_tasks_changed",
      tasks,
      uuid: randomUUID(),
      session_id: "s",
    } as unknown as SDKMessage);
    return events(said, "background").length;
  };
  expect(heard([watcher])).toBe(0);
  expect(heard([watcher, task("t1")])).toBe(1);
  // The one that is ends: what is left is no background work.
  heard([watcher]);
  stream.read(session("idle"));
  expect(events(said, "background")).toEqual([
    { kind: "background", running: true },
    { kind: "background", running: false },
  ]);
});

test("a steer with no turn to go into isn't taken", () => {
  const { stream } = listening();
  expect(stream.steered("s1", "steer-1")).toBe(false);
});

/** Claude Code's reading, with the windows its public type doesn't declare yet. */
test("a rate limit is the plan's usage limit only while the plan's reading says it is reached, and too many requests for now otherwise", () => {
  const rateLimited = {
    type: "assistant",
    uuid: randomUUID(),
    session_id: "s",
    parent_tool_use_id: null,
    error: "rate_limit",
    message: { id: "m-limit", content: [{ type: "text", text: "API Error: 429" }] },
  } as unknown as SDKMessage;
  const failed = { ...(frame.result(["p1"]) as SDKResultMessage), is_error: true, result: "429" };
  const causeAfter = (reading?: SDKMessage) => {
    const { said, stream } = listening();
    if (reading) stream.read(reading);
    stream.prompted("p1", "turn-1");
    stream.read(frame.echo("p1"));
    stream.read(rateLimited);
    stream.read(failed);
    const [end] = said.flatMap((entry) => ("turnEnded" in entry ? [entry.end] : []));
    return end?.outcome === "failed" ? end.cause : undefined;
  };
  expect(causeAfter()).toBe("rateLimited");
  expect(
    causeAfter(limit({ status: "rejected", rateLimitType: "five_hour", utilization: 1 })),
  ).toBe("usageLimit");
  expect(
    causeAfter(limit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.2 })),
  ).toBe("rateLimited");
});

test("a usage limit's turn resets when the limit that refused it does, whatever another window says", () => {
  const { said, stream } = listening();
  // Refused by the five-hour window; a model's window is used up too, with no reset.
  stream.read(
    limit({
      status: "rejected",
      rateLimitType: "five_hour",
      utilization: 1,
      resetsAt: 1800000000,
      unifiedWindows: {
        five_hour: { utilization: 1, resetsAt: 1800000000 },
        seven_day_sonnet: { utilization: 1 },
      },
    }),
  );
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.read({
    type: "assistant",
    uuid: randomUUID(),
    session_id: "s",
    parent_tool_use_id: null,
    error: "rate_limit",
    message: { id: "m-limit", content: [{ type: "text", text: "API Error: 429" }] },
  } as unknown as SDKMessage);
  const failed = { ...(frame.result(["p1"]) as SDKResultMessage), is_error: true, result: "429" };
  stream.read(failed);
  const [end] = said.flatMap((entry) => ("turnEnded" in entry ? [entry.end] : []));
  expect(end).toMatchObject({ outcome: "failed", cause: "usageLimit", resetsAt: 1800000000000 });
});

test("each limit window keeps its latest reading", () => {
  const { said, stream } = listening();
  stream.read(
    limit({
      status: "allowed",
      rateLimitType: "five_hour",
      unifiedWindows: {
        five_hour: { utilization: 0.5, resetsAt: 1800000000 },
        seven_day: { utilization: 0.25, resetsAt: 1800500000 },
      },
    }),
  );
  stream.read(limit({ status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.9 }));
  const reading = events(said, "quota").at(-1)?.reading;
  expect(reading?.state).toBe("near");
  expect(reading?.windows.map((window) => [window.id, window.usedPercent])).toEqual([
    ["five_hour", 90],
    ["seven_day", 25],
  ]);
});

test("a person's words typed in another client arrive as theirs", () => {
  const { said, stream } = listening();
  const uuid = randomUUID();
  stream.read({
    type: "user",
    uuid,
    session_id: "s",
    parent_tool_use_id: null,
    isReplay: true,
    origin: { kind: "human" },
    message: { role: "user", content: [{ type: "text", text: "From my phone" }] },
  });
  expect(events(said, "remote-message")).toEqual([
    { kind: "remote-message", message: uuid, delta: "From my phone" },
  ]);
});

/** A stand-in for `query()`: it hands the test what Matter wrote and the
 * callbacks Matter gave, and says what the test tells it to. */
effectTest(
  "a report that arrives while a plan waits leaves it waiting: only the person's reply refines it",
  async () => {
    const { engine, session } = await opened("plan");
    void session.prompt([{ kind: "text", text: "Plan hello.txt" }], "turn-1", "person");
    await flushSdk();
    await engine.say({
      type: "user",
      uuid: engine.written[0]?.uuid,
      session_id: "s",
      parent_tool_use_id: null,
      isReplay: true,
      message: { role: "user", content: "Plan hello.txt" },
    });
    await flushSdk();
    const plan = engine.canUseTool("ExitPlanMode", { plan: "1. Write it" }, asked("toolu_p1"));
    let answered = false;
    void plan.then(() => (answered = true));
    await flushSdk();
    void session.steer([{ kind: "text", text: "Task done." }], "report", "other");
    await flushSdk();
    expect(answered).toBe(false);
    expect(engine.written.at(-1)).toMatchObject({
      priority: "next",
      origin: { kind: "task-notification" },
    });
    await expect(
      session.steer([{ kind: "text", text: "One line, please." }], "m1", "person"),
    ).resolves.toEqual({ kind: "joined" });
    await expect(plan).resolves.toEqual({ behavior: "deny", message: "One line, please." });
  },
);

effectTest(
  "in plan mode the plan is a proposal: Implement naming it carries the turn on, a reply refines it, a mode change alone does neither",
  async () => {
    const { engine, session, events: seen } = await opened("plan");
    void session.prompt([{ kind: "text", text: "Plan hello.txt" }], "turn-1", "person");
    await flushSdk();
    await engine.say({
      type: "user",
      uuid: engine.written[0]?.uuid,
      session_id: "s",
      parent_tool_use_id: null,
      isReplay: true,
      message: { role: "user", content: "Plan hello.txt" },
    });
    await flushSdk();
    const first = engine.canUseTool(
      "ExitPlanMode",
      { plan: "1. Write hello.txt" },
      asked("toolu_p1"),
    );
    await flushSdk();
    await waitEvent(seen, (event) => event.kind === "proposal");
    expect(seen.filter((event) => event.kind === "proposal")).toEqual([
      { kind: "proposal", turn: "turn-1", id: "toolu_p1", text: "1. Write hello.txt" },
    ]);
    await expect(
      session.steer([{ kind: "text", text: "One line, please." }], "m1", "person"),
    ).resolves.toEqual({
      kind: "joined",
    });
    await expect(first).resolves.toEqual({ behavior: "deny", message: "One line, please." });

    const second = engine.canUseTool(
      "ExitPlanMode",
      { plan: "Write hello.txt" },
      asked("toolu_p2"),
    );
    let answered = false;
    void second.then(() => (answered = true));
    await flushSdk();
    await session.setMode("acceptEdits");
    await flushSdk();
    expect(answered).toBe(false);
    await expect(session.implement("toolu_p2", "acceptEdits")).resolves.toEqual({
      carriesOn: true,
    });
    await expect(second).resolves.toEqual({
      behavior: "allow",
      updatedInput: { plan: "Write hello.txt" },
      updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
    });
    // The engine leaves plan mode itself, as the answer says.
    expect(engine.calls).toEqual([["setPermissionMode", "acceptEdits"]]);
    expect(seen.some((event) => event.kind === "tool")).toBe(false);
  },
);

for (const [who, words] of [
  ["a side question's", SIDE_PLAN],
  ["a helper's", HELPER_PLAN],
] as const)
  effectTest(
    `${who} plan is shown and declined at once, with its words, so its turn ends`,
    async () => {
      const engine = fakeEngine();
      const { host, events: seen } = hostFor();
      const { endpoint: _none, ...side } = START;
      const session = await driverWith(engine).driver.open(
        { ...side, mode: "plan", declinePlans: words },
        host,
      );
      const plan = engine.canUseTool("ExitPlanMode", { plan: "1. Rename it" }, asked("toolu_s1"));
      await expect(plan).resolves.toMatchObject({ behavior: "deny", message: words });
      await waitEvent(seen, (event) => event.kind === "proposal");
      expect(seen.filter((event) => event.kind === "proposal")).toEqual([
        expect.objectContaining({ id: "toolu_s1", text: "1. Rename it" }),
      ]);
      await session.close("done");
    },
  );

effectTest(
  "Implement on a plan the engine replaced answers neither plan, and only changes the mode",
  async () => {
    const { engine, session } = await opened("plan");
    const first = engine.canUseTool("ExitPlanMode", { plan: "Plan one" }, asked("toolu_p1"));
    await flushSdk();
    const second = engine.canUseTool("ExitPlanMode", { plan: "Plan two" }, asked("toolu_p2"));
    let answered = false;
    void second.then(() => (answered = true));
    await expect(first).resolves.toMatchObject({ behavior: "deny" });
    await expect(session.implement("toolu_p1", "default")).resolves.toEqual({ carriesOn: false });
    await flushSdk();
    expect(answered).toBe(false);
    expect(engine.calls).toEqual([["setPermissionMode", "default"]]);
    // The plan that waits is still the person's to answer.
    await expect(session.implement("toolu_p2", "default")).resolves.toEqual({ carriesOn: true });
    await expect(second).resolves.toMatchObject({ behavior: "allow" });
  },
);

effectTest(
  "an approval offers the remembered rule the engine suggests, and choosing it carries the rule back",
  async () => {
    const rule = {
      type: "addRules" as const,
      rules: [{ toolName: "Bash", ruleContent: "npm test:*" }],
      behavior: "allow" as const,
      destination: "localSettings" as const,
    };
    const { engine, approvals } = await opened("default", (request) => ({
      option: request.options.find((option) => option.kind === "allow_always")?.id ?? "",
    }));
    const result = await engine.canUseTool(
      "Bash",
      { command: "npm test", description: "Run the tests" },
      { ...asked("toolu_b1"), suggestions: [rule] },
    );
    // What the person allows is the command itself, not Claude's words for it.
    expect(approvals[0]).toMatchObject({
      title: "npm test",
      toolKind: "execute",
      options: [
        { kind: "allow_once" },
        { kind: "allow_always", name: "Always allow npm test:*" },
        { kind: "reject_once" },
      ],
    });
    expect(result).toEqual({
      behavior: "allow",
      updatedInput: { command: "npm test", description: "Run the tests" },
      updatedPermissions: [rule],
    });
    await engine.canUseTool(
      "Bash",
      { command: "rm -r /" },
      { ...asked("toolu_b2"), suggestions: [rule], suppressAlwaysAllowRule: true },
    );
    expect(approvals[1]?.options.map((option) => option.kind)).toEqual([
      "allow_once",
      "reject_once",
    ]);
    // A request that names itself still shows the command it would run.
    await engine.canUseTool(
      "Bash",
      { command: "rm -rf scratch", description: "Clean scratch" },
      { ...asked("toolu_b3"), title: "Clean scratch" },
    );
    expect(approvals[2]?.title).toBe("rm -rf scratch");
  },
);

effectTest(
  "Claude's suggestion to accept edits for the session is offered as choosing that mode, which the card's option names",
  async () => {
    const edits = {
      type: "setMode" as const,
      mode: "acceptEdits" as const,
      destination: "session" as const,
    };
    const { engine, approvals } = await opened("default", (request) => ({
      option: request.options.find((option) => option.kind === "allow_always")?.id ?? "",
    }));
    const result = await engine.canUseTool(
      "Edit",
      { file_path: "/work/a.ts", old_string: "a", new_string: "b" },
      { ...asked("toolu_e1"), suggestions: [edits] },
    );
    expect(approvals[0]?.options[1]).toMatchObject({
      kind: "allow_always",
      name: "Allow edits for this conversation",
      mode: "acceptEdits",
    });
    expect(result).toMatchObject({ behavior: "allow", updatedPermissions: [edits] });
  },
);

effectTest(
  "a suggestion to move Claude to any other mode offers nothing to remember: the card has Allow once and Deny, and the person has the Permissions chip for the rest",
  async () => {
    const { engine, approvals } = await opened("default", () => ({ cancelled: true }));
    const suggest = (mode: "bypassPermissions" | "plan" | "acceptEdits", id: string) =>
      engine.canUseTool(
        "Edit",
        { file_path: "/work/a.ts", old_string: "a", new_string: "b" },
        { ...asked(id), suggestions: [{ type: "setMode", mode, destination: "session" }] },
      );
    await suggest("bypassPermissions", "toolu_s1");
    await suggest("plan", "toolu_s2");
    // Mixed with a rule, it can't be named in a button either.
    await engine.canUseTool(
      "Edit",
      { file_path: "/work/a.ts", old_string: "a", new_string: "b" },
      {
        ...asked("toolu_s3"),
        suggestions: [
          { type: "setMode", mode: "acceptEdits", destination: "session" },
          {
            type: "addRules",
            rules: [{ toolName: "Bash", ruleContent: "npm test:*" }],
            behavior: "allow",
            destination: "session",
          },
        ],
      },
    );
    await suggest("acceptEdits", "toolu_s4");
    expect(approvals.map((approval) => approval.options.map((option) => option.name))).toEqual([
      ["Allow once", "Decline"],
      ["Allow once", "Decline"],
      ["Allow once", "Decline"],
      ["Allow once", "Allow edits for this conversation", "Decline"],
    ]);
  },
);

effectTest("a decline carries the person's reason to Claude in its own denial", async () => {
  const { engine } = await opened("default", (request) => ({
    option: request.options.find((option) => option.kind === "reject_once")?.id ?? "",
    note: "Use the staging database",
  }));
  const result = await engine.canUseTool("Bash", { command: "psql prod" }, asked("toolu_n1"));
  expect(result).toMatchObject({
    behavior: "deny",
    message: expect.stringContaining("Use the staging database"),
  });
});

effectTest(
  "an MCP tool's approval names the tool as its step does, never by Claude's name for it",
  async () => {
    const { engine, approvals } = await opened("default", () => ({ cancelled: true }));
    const remember = (toolName: string) => [
      {
        type: "addRules" as const,
        rules: [{ toolName }],
        behavior: "allow" as const,
        destination: "localSettings" as const,
      },
    ];
    const ask = (name: string, rule: string, id: string) =>
      engine.canUseTool(
        name,
        {},
        { ...asked(id), title: `Claude wants to use ${name}`, suggestions: remember(rule) },
      );
    await ask("mcp__standin__forecast", "mcp__standin__forecast", "toolu_m1");
    await ask("mcp__matter__matter_windows", "mcp__matter__matter_windows", "toolu_m2");
    await ask("mcp__standin__forecast", "mcp__standin", "toolu_m3");
    const shown = approvals.map((approval) => [
      approval.title,
      approval.options.find((option) => option.kind === "allow_always")?.name ?? "",
    ]);
    for (const words of shown.flat()) expect(words).not.toContain("mcp__");
    expect(shown.map(([title]) => title)).toEqual([
      stepOf({ title: "", mcp: { server: "standin", tool: "forecast" } }).label,
      stepOf({ title: "", mcp: { server: "matter", tool: "matter_windows" } }).label,
      stepOf({ title: "", mcp: { server: "standin", tool: "forecast" } }).label,
    ]);
    // A rule for the step itself leaves its name to the step the card sits
    // under; one for a whole server names the server.
    expect(shown[0]?.[1]).not.toContain(shown[0]?.[0]);
    expect(shown[1]?.[1]).not.toContain(shown[1]?.[0]);
    expect(shown[2]?.[1]).toContain("standin");
  },
);

effectTest(
  "the one tool that calls any quark's operation offers no always, which would allow them all",
  async () => {
    const { engine, approvals } = await opened("default", () => ({ cancelled: true }));
    const ask = (name: string, id: string) =>
      engine.canUseTool(
        name,
        {},
        {
          ...asked(id),
          suggestions: [
            {
              type: "addRules" as const,
              rules: [{ toolName: name }],
              behavior: "allow" as const,
              destination: "localSettings" as const,
            },
          ],
        },
      );
    await ask("mcp__matter__matter_quark_call", "toolu_q1");
    await ask("mcp__matter__matter_windows", "toolu_q2");
    const kinds = approvals.map((approval) => approval.options.map((option) => option.kind));
    expect(kinds[0]).toEqual(["allow_once", "reject_once"]);
    expect(kinds[1]).toEqual(["allow_once", "allow_always", "reject_once"]);
  },
);

effectTest(
  "a write the person says no to ends declined: its error result is their answer",
  async () => {
    const { engine, events: seen } = await opened("default", (request) => ({
      option: request.options.find((option) => option.kind === "reject_once")?.id ?? "",
    }));
    const write = { file_path: "/work/a.txt", content: "ok" };
    await expect(engine.canUseTool("Write", write, asked("toolu_w9"))).resolves.toMatchObject({
      behavior: "deny",
    });
    await engine.say({
      type: "user",
      session_id: "s",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_w9", content: "No.", is_error: true }],
      },
    });
    await flushSdk();
    const reports = seen.flatMap((event) =>
      event.kind === "tool" && event.call === "toolu_w9" ? [event.report] : [],
    );
    expect(reports.at(-1)?.status).toBe("declined");
  },
);
