import { randomUUID } from "node:crypto";
import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { expect, test } from "vitest";
import { questionsOf } from "../src/agent/drivers/claude-requests.ts";
import { turnFailure } from "../src/agent/engine-failures.ts";
import { effectTest } from "./claude-effect.ts";
import {
  asked,
  driverWith,
  events,
  fakeEngine,
  flushSdk,
  frame,
  hostFor,
  limit,
  listening,
  opened,
  ownWork,
  type Said,
  START,
  startedIn,
  waitEvent,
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
  }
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

test("Claude's subscription refusal keeps the account signed in and the raw result in the log", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.read(apiFailure("oauth_org_not_allowed"));
  stream.read(failedResult(403, "private provider detail"));
  expect(identities(said)).toEqual([]);
  const [end] = ends(said);
  expect(end).toMatchObject({ outcome: "failed", denied: true, report: "private provider detail" });
  if (end?.outcome !== "failed") throw new Error("expected a failed turn");
  const line = turnFailure("claude", end);
  expect(line).toMatch(/subscription/i);
  expect(line).not.toMatch(/billing|payment|version/i);
  expect(line).not.toContain("private provider detail");
});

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

test("a run's end is background work until the turn it wakes begins, while a stopped run wakes none", () => {
  const running = listening();
  for (const each of [
    tasks("t1"),
    session("idle"),
    tasks(),
    notified("t1", "completed"),
    session("running"),
  ])
    running.stream.read(each);
  expect(worked(running.said)).toEqual(["works"]);
  running.stream.read(ownWork("It passed"));
  expect(worked(running.said)).toEqual(["works", "turn", "rests"]);
  running.stream.read(frame.result([]));
  running.stream.read(session("idle"));
  expect(worked(running.said)).toEqual(["works", "turn", "rests", "ended"]);

  const stopped = listening();
  for (const each of [tasks("t1"), session("idle"), tasks(), notified("t1", "stopped")])
    stopped.stream.read(each);
  expect(worked(stopped.said)).toEqual(["works", "rests"]);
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

const called = (id: string, name: string, input: object) =>
  ({
    type: "assistant",
    uuid: randomUUID(),
    session_id: "s",
    parent_tool_use_id: null,
    message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input }] },
  }) as unknown as SDKMessage;
const startedTask = (task_id: string, tool_use_id: string, task_type = "local_bash") =>
  system({ subtype: "task_started", task_id, tool_use_id, task_type, description: "run" });
const serve = called("serve", "Bash", {
  command: "pnpm dev\n--port 5173",
  description: "Start the server",
  run_in_background: true,
});
const testsCmd = called("tests", "Bash", { command: "pnpm test", run_in_background: true });

test("a shell task is a background command while Claude's roster holds it, told by its call with what it runs, and leaves as it ends", () => {
  const { said, stream } = listening();
  const told = () => events(said, "commands").map(({ commands }) => commands);
  for (const each of [serve, startedTask("t1", "serve"), testsCmd, startedTask("t2", "tests")])
    stream.read(each);
  // Started in the foreground, it isn't one until the roster holds it.
  expect(told()).toEqual([]);
  stream.read(tasks("t1"));
  stream.read(tasks("t1", "t2"));
  expect(told()).toEqual([
    [{ call: "serve", command: "pnpm dev\n--port 5173" }],
    [
      { call: "serve", command: "pnpm dev\n--port 5173" },
      { call: "tests", command: "pnpm test" },
    ],
  ]);
  stream.read(notified("t2", "completed"));
  expect(told().at(-1)).toEqual([{ call: "serve", command: "pnpm dev\n--port 5173" }]);
  // The roster saying the same tells nothing again.
  stream.read(tasks("t1"));
  expect(told()).toHaveLength(3);
  stream.read(tasks());
  expect(told().at(-1)).toEqual([]);
});

test("a subagent or a task no shell call started is no background command", () => {
  const { said, stream } = listening();
  stream.read(called("agent", "Agent", { description: "Survey", prompt: "Look" }));
  stream.read(startedTask("t1", "agent", "local_agent"));
  stream.read(called("watch", "Monitor", { command: "tail -f log" }));
  stream.read(startedTask("t2", "watch"));
  stream.read(tasks("t1", "t2"));
  expect(events(said, "commands")).toEqual([]);
});

effectTest(
  "the person's Stop of a background command stops its task and says so; one that ended is nothing to stop, and says it stopped none",
  async () => {
    const engine = fakeEngine();
    const { driver } = driverWith(engine);
    const session = await driver.open({ ...START, mode: "default" }, hostFor().host);
    for (const each of [serve, startedTask("t1", "serve"), tasks("t1")]) await engine.say(each);
    await expect(session.stopCommand("serve")).resolves.toEqual({ stopped: true });
    expect(engine.calls).toContainEqual(["stopTask", "t1"]);
    await engine.say(notified("t1", "stopped"));
    await engine.say(tasks());
    const before = engine.calls.length;
    await expect(session.stopCommand("serve")).resolves.toEqual({ stopped: false });
    expect(engine.calls).toHaveLength(before);
  },
);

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

/** A stand-in for `query()`: it hands the test what Matter wrote and the
 * callbacks Matter gave, and says what the test tells it to. */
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
  "a fork starts a new session from the other's, cut after its message, written nowhere for a side question, and one Claude no longer keeps is gone",
  async () => {
    const engine = fakeEngine({ sessions: ["s-1"] });
    const { driver } = driverWith(engine);
    const fork = { kind: "fork", session: "s-1", at: "m-9", ephemeral: true } as const;
    const session = await driver.open({ ...START, mode: "default", from: fork }, hostFor().host);
    expect(session.fresh).toBe(false);
    expect(session.id).not.toBe("s-1");
    expect(engine.options).toMatchObject({
      resume: "s-1",
      forkSession: true,
      resumeSessionAt: "m-9",
      sessionId: session.id,
      persistSession: false,
    });
    await session.close("done");
    const gone = fakeEngine({ sessions: [] });
    await expect(
      driverWith(gone).driver.open(
        { ...START, mode: "default", from: { kind: "fork", session: "s-1", at: "m-9" } },
        hostFor().host,
      ),
    ).rejects.toMatchObject({ _tag: "ENGINE_SESSION_GONE" });
    expect(gone.state.started).toBe(false);
  },
);

effectTest(
  "a session with no Matter endpoint, as a side question's, has no Matter server and refuses one of the person's under its name, whatever their allow rules",
  async () => {
    const engine = fakeEngine();
    const { driver } = driverWith(engine);
    const { endpoint: _none, ...side } = START;
    const session = await driver.open({ ...side, mode: "plan" }, hostFor().host);
    expect(engine.options?.mcpServers).toBeUndefined();
    expect(engine.options).toMatchObject({
      settingSources: ["user", "project", "local"],
      disallowedTools: ["mcp__matter"],
    });
    await session.close("done");
    // With Matter's endpoint, Matter's server is its own, and its schedules
    // stand in for Claude Code's timers.
    const main = fakeEngine();
    const openedMain = await driverWith(main).driver.open(
      { ...START, mode: "plan" },
      hostFor().host,
    );
    expect(main.options?.disallowedTools).toEqual([
      "CronCreate",
      "CronDelete",
      "CronList",
      "ScheduleWakeup",
    ]);
    await openedMain.close("done");
  },
);

effectTest(
  "a resume that fails for another reason stays a failure, and nothing of it keeps running",
  async () => {
    const engine = fakeEngine({
      sessions: ["s-1"],
      init: () => Promise.reject(new Error("The settings don't parse")),
    });
    const { driver, processes } = driverWith(engine);
    const opening = driver.open(
      { ...START, mode: "default", from: { kind: "resume", session: "s-1" } },
      hostFor().host,
    );
    await expect(opening).rejects.toMatchObject({
      _tag: "ENGINE_UNREADABLE",
      cause: { request: "initialize", cause: { message: "The settings don't parse" } },
    });
    await expect(opening).rejects.not.toMatchObject({ _tag: "ENGINE_SESSION_GONE" });
    expect(processes.started.at(-1)?.ended).toBe(true);
  },
);

effectTest(
  "who is signed in shows as a session starts, and with nobody signed in nothing starts",
  async () => {
    const { events: seen } = await opened();
    expect(seen[0]).toEqual({ kind: "identity", signedIn: true, label: "person@example.com" });

    const engine = fakeEngine();
    const { driver } = driverWith(engine, { loggedIn: false });
    const { host, events: told } = hostFor();
    await expect(driver.open({ ...START, mode: "default" }, host)).rejects.toMatchObject({
      _tag: "ENGINE_SIGNED_OUT",
    });
    expect(told).toEqual([]);
    expect(engine.state.started).toBe(false);
  },
);

test("Claude's own questions are choices that take the person's own words, each under its header", () => {
  const input = {
    questions: [
      {
        question: "Which database?",
        header: "Database",
        options: [
          { label: "SQLite", description: "A file" },
          { label: "Postgres", description: "A server" },
        ],
      },
      {
        question: "Which platforms?",
        header: "",
        multiSelect: true,
        options: [
          { label: "macOS", description: "" },
          { label: "Linux", description: "" },
        ],
      },
    ],
  };
  const questions = questionsOf("r1", "toolu_1", input);
  if (!questions) throw new Error("not shown");
  // No words of the form's own: each field carries its question.
  expect(questions.request).toEqual({
    kind: "agent",
    id: "r1",
    call: "toolu_1",
    fields: [
      {
        key: "q0",
        title: "Database",
        description: "Which database?",
        required: true,
        kind: "choice",
        options: [
          { value: "SQLite", title: "SQLite", description: "A file" },
          { value: "Postgres", title: "Postgres", description: "A server" },
        ],
        own: true,
      },
      {
        key: "q1",
        title: "Which platforms?",
        required: true,
        kind: "choices",
        options: [
          { value: "macOS", title: "macOS" },
          { value: "Linux", title: "Linux" },
        ],
        own: true,
      },
    ],
  });
  expect(
    questions.answer({
      action: "accept",
      content: { q0: "SQLite", q1: { picked: ["macOS"], own: "Windows" } },
    }),
  ).toEqual({
    behavior: "allow",
    updatedInput: {
      ...input,
      answers: { "Which database?": "SQLite", "Which platforms?": "macOS, Windows" },
    },
  });
  expect(
    questions.answer({ action: "accept", content: { q0: { own: "DuckDB" }, q1: ["Linux"] } }),
  ).toMatchObject({
    updatedInput: { answers: { "Which database?": "DuckDB", "Which platforms?": "Linux" } },
  });
  expect(questions.answer({ action: "cancel" }).behavior).toBe("deny");
  // Declined: Claude reads only the answers, so each says the person's no.
  expect(questions.answer({ action: "decline" })).toMatchObject({
    behavior: "allow",
    updatedInput: {
      answers: {
        "Which database?": "The person declined to answer.",
        "Which platforms?": "The person declined to answer.",
      },
    },
  });
});

effectTest(
  "a request withdrawn before it shows is refused unseen, and one withdrawn while it waits isn't allowed",
  async () => {
    const withdrawn = new AbortController();
    const {
      engine,
      session,
      approvals,
      events: seen,
    } = await opened("plan", () => {
      // The person answers as the engine withdraws it.
      withdrawn.abort();
      return { option: "allow" };
    });
    const gone = new AbortController();
    gone.abort();
    const early = { ...asked("toolu_w1"), signal: gone.signal };
    await expect(engine.canUseTool("Bash", { command: "ls" }, early)).resolves.toMatchObject({
      behavior: "deny",
    });
    await expect(
      engine.canUseTool("ExitPlanMode", { plan: "Do it" }, { ...early, toolUseID: "toolu_w2" }),
    ).resolves.toMatchObject({ behavior: "deny" });
    expect(approvals).toEqual([]);
    expect(seen.filter((event) => event.kind === "tool" || event.kind === "proposal")).toEqual([]);
    // A later Implement finds no plan waiting.
    await expect(session.implement("toolu_w2", "default")).resolves.toEqual({ carriesOn: false });
    expect(engine.calls).toEqual([["setPermissionMode", "default"]]);

    const late = { ...asked("toolu_w3"), signal: withdrawn.signal };
    await expect(engine.canUseTool("Bash", { command: "ls" }, late)).resolves.toMatchObject({
      behavior: "deny",
    });
    expect(approvals).toHaveLength(1);
  },
);

effectTest("a permission from a subagent that isn't running is refused unseen", async () => {
  const { engine, approvals, events: seen } = await opened();
  await expect(
    engine.canUseTool("Bash", { command: "ls" }, { ...asked("toolu_s1"), agentID: "a-gone" }),
  ).resolves.toMatchObject({ behavior: "deny" });
  expect(approvals).toEqual([]);
  expect(seen.filter((event) => event.kind === "tool")).toEqual([]);
});

effectTest("an older context reading never replaces a newer one", async () => {
  const readings: ((value: { totalTokens: number; maxTokens: number }) => void)[] = [];
  const engine = fakeEngine({ usage: () => new Promise((resolve) => readings.push(resolve)) });
  const { events: seen } = await opened("default", undefined, engine);
  await engine.say({
    type: "result",
    subtype: "success",
    uuid: randomUUID(),
    session_id: "s",
    is_error: false,
    stop_reason: "end_turn",
    result: "",
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  });
  await flushSdk();
  expect(readings).toHaveLength(2);
  readings[1]?.({ totalTokens: 2000, maxTokens: 200000 });
  await flushSdk();
  readings[0]?.({ totalTokens: 1000, maxTokens: 200000 });
  await flushSdk();
  expect(seen.filter((event) => event.kind === "usage")).toEqual([
    { kind: "usage", used: 2000, size: 200000 },
  ]);
});

effectTest(
  "no option changes what Claude may do unasked: every model, effort and Fast mode leaves its permission mode, and a mode asked for as an option is refused",
  async () => {
    const engine = fakeEngine({
      models: [
        { value: "default", displayName: "Default", description: "" },
        { value: "haiku", displayName: "Haiku", description: "" },
        // Last, so its efforts and Fast mode are offered once it is set.
        {
          value: "opus",
          displayName: "Opus",
          description: "",
          supportsEffort: true,
          supportedEffortLevels: ["low", "high"],
          supportsFastMode: true,
        },
      ],
    });
    const { session } = await opened("default", undefined, engine);
    // Each value of each option, as `setEveryChoice` sets them (`every-choice.ts`).
    const done = new Set<string>();
    let set = 0;
    for (;;) {
      const option = session.catalogue().options.find((each) => !done.has(each.id));
      if (!option) break;
      done.add(option.id);
      for (const { value } of option.values) {
        await session.setOption(option.id, value);
        set += 1;
      }
    }
    expect(set).toBe(6);
    for (const id of ["mode", "permissionMode"])
      for (const mode of session.catalogue().modes)
        await expect(session.setOption(id, mode.id)).rejects.toMatchObject({
          _tag: "OPTION_REFUSED",
        });
    expect(session.catalogue().mode).toBe("default");
    expect(engine.calls.filter(([call]) => call === "setPermissionMode")).toEqual([]);
  },
);
