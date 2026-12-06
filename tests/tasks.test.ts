import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, expect, test } from "vitest";
import { MATTER_AGENT, outsideCaller, quarkCaller } from "../src/quark-host/callers.ts";
import { taskReport } from "../src/quark-host/task-report.ts";
import { type Task, Tasks, toolResult } from "../src/quark-host/tasks.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { codedFailureIn, failureContent, jsonContent } from "../src/sdk/mcp-results.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { testEndpoint } from "./endpoint-on.ts";
import { fixture } from "./fixture.ts";
import type { QuarkHost } from "./host-fixture.ts";
import { testHost } from "./host-fixture.ts";
import { outsideSession } from "./outside-session.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** How long a call runs here before it becomes a task: Matter's 30 s, shortened. */
const AFTER_MS = 200;

/** A quark whose one tool calls `member`, served on Matter's endpoint with
 * Matter's tools, the person answering through `queue`. */
async function served(member: string) {
  const root = await tempFolder("tasks");
  const installed = await fixture(root, { operationMember: member });
  const queue = confirmationQueue();
  const host: QuarkHost = testHost(installed.installed, installed.home, {
    confirmations: (quarkId, input, signal) =>
      queue.request(
        input,
        { id: quarkId.id, installation: quarkId.installation, title: "Fixture" },
        signal,
      ),
  });
  cleanups.push(() => host.dispose());
  await host.start();
  const endpoint = await testEndpoint(host, installed.home, { matter: true });
  const { tasks } = endpoint;
  const ended: Task[] = [];
  tasks.onEnded((task) => ended.push(task));
  cleanups.push(() => endpoint.close());
  const token = (await readFile(join(installed.home, "mcp-token"), "utf8")).trim();
  /** A tool call, as an agent makes it: one outside Matter's, or Matter's own. */
  const session = await outsideSession(endpoint.url, token);
  const call = async (name: string, args: unknown = {}, as: "other" | "matter" = "other") => {
    const response = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${as === "matter" ? endpoint.agentToken : token}`,
        ...(as === "matter" ? {} : session),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    expect(response.status).toBe(200);
    const result = (await response.json()).result as { content: { text: string }[] };
    return JSON.parse(result.content[0]?.text ?? "null");
  };
  const state = async () =>
    (await callNow(host, "fixture", {
      service: "fixture.workspace",
      member: "getState",
      input: {},
    })) as { waiting: number; cancellations: number };
  return { queue, tasks, ended, call, state };
}

test("a call that asks the person answers at once with a task, whose result comes once they answer", async () => {
  const { queue, call, ended } = await served("deploy");
  const started = await call("matter_fixture_get");
  expect(started).toEqual({
    ok: true,
    task: expect.stringMatching(/^t-[0-9a-f]{8}$/),
    status: "waiting",
    guidance: expect.stringContaining("matter_task"),
  });
  expect(queue.snapshot().map(({ title }) => title)).toEqual(["Deploy web-app?"]);
  expect(await call("matter_task", { task: started.task })).toEqual({
    ok: true,
    task: started.task,
    status: "waiting",
  });

  queue.resolve({ id: queue.snapshot()[0]?.id ?? "", decision: "confirmed" });
  await expect
    .poll(() => call("matter_task", { task: started.task }))
    .toEqual({
      deployed: "web-app",
    });
  // Any other agent checks for itself: Matter tells no one.
  expect(ended.map((task) => task.caller)).toEqual([
    // Named as its client called itself as it connected.
    { kind: "outside", session: expect.any(String), name: "test" },
  ]);
});

test("Matter's agent is told how its task ended, in Matter's words with the result as data", async () => {
  const { queue, call, ended } = await served("deploy");
  const started = await call("matter_fixture_get", {}, "matter");
  expect(started.guidance).toEqual(expect.any(String));
  await expect.poll(() => queue.snapshot()).toHaveLength(1);
  queue.resolve({ id: queue.snapshot()[0]?.id ?? "", decision: "cancelled", note: "Not today" });
  await expect.poll(() => ended).toHaveLength(1);
  const [task] = ended;
  expect(task).toMatchObject({ id: started.task, caller: MATTER_AGENT, status: "declined" });
  const report = taskReport(task as Task);
  expect(report.text).toContain(started.task);
  expect(report.text).toContain("matter_fixture_get");
  expect(JSON.parse(report.data ?? "")).toMatchObject({ ok: false, code: "DECLINED" });
  // The person reads the task by what it was, not in the agent's words.
  expect(report.task).toEqual({
    id: started.task,
    owner: { id: expect.any(String), title: expect.any(String) },
    tool: "matter_fixture_get",
    status: "declined",
  });
});

test("a failed task's report says why, from the call's coded failure or its first line, and one that worked says nothing more", () => {
  const task = (status: Task["status"], result?: Task["result"]): Task => ({
    id: "t-1",
    owner: { id: "outbox", title: "Outbox" },
    tool: "matter_outbox_send",
    caller: MATTER_AGENT,
    status,
    startedAt: 1,
    ...(result ? { result } : {}),
  });
  const about = { id: "t-1", owner: { id: "outbox", title: "Outbox" }, tool: "matter_outbox_send" };
  expect(taskReport(task("done", jsonContent({ sent: true }))).task).toEqual({
    ...about,
    status: "done",
  });
  const coded = failureContent(
    matterFailureOf({ code: "SMTP_DOWN", message: "The mail server didn't answer" }),
  );
  expect(taskReport(task("failed", coded)).task).toEqual({
    ...about,
    status: "failed",
    reason: "The mail server didn't answer",
  });
  const plain = { isError: true, content: [{ type: "text" as const, text: "\nboom\nat line 3" }] };
  expect(taskReport(task("failed", plain)).task).toEqual({
    ...about,
    status: "failed",
    reason: "boom",
  });
  expect(taskReport(task("failed")).task).toEqual({ ...about, status: "failed" });
});

test("cancelling a task that waits for the person takes its request off the queue", async () => {
  const { queue, call } = await served("deploy");
  const started = await call("matter_fixture_get");
  expect(queue.snapshot()).toHaveLength(1);
  await call("matter_task_cancel", { task: started.task });
  await expect.poll(() => queue.snapshot()).toEqual([]);
});

/** One call as the endpoint runs one, which answers `{ answered: true }` after `ms`. */
const call = { owner: { id: "fixture", title: "Fixture" }, tool: "matter_fixture_get" };
const answering = (ms: number, started: Deferred.Deferred<void>) => () =>
  Deferred.succeed(started, undefined).pipe(
    Effect.andThen(Effect.sleep(ms)),
    Effect.as(jsonContent({ answered: true })),
  );
const json = (result: CallToolResult) => {
  const [first] = result.content;
  return JSON.parse(first?.type === "text" ? first.text : "null");
};

it.effect(
  "a call still running after its time answers with a task, which its own answer ends",
  () =>
    Effect.gen(function* () {
      const tasks = yield* Tasks;
      const ended: Task[] = [];
      yield* tasks.heard((task) => ended.push(task));
      const started = yield* Deferred.make<void>();
      const pending = yield* tasks
        .answer({ ...call, caller: MATTER_AGENT }, answering(AFTER_MS * 3, started), 60_000)
        .pipe(Effect.map(toolResult), Effect.forkScoped);
      yield* Deferred.await(started);
      yield* TestClock.adjust(AFTER_MS);
      const task = json(yield* Fiber.join(pending));
      expect(task).toMatchObject({ ok: true, status: "running" });
      yield* TestClock.adjust(AFTER_MS * 2);
      yield* tasks.ended(task.task);
      expect(ended).toMatchObject([{ id: task.task, status: "done" }]);
      expect(json(yield* tasks.status(task.task, MATTER_AGENT))).toEqual({ answered: true });
      const ran = yield* Deferred.make<void>();
      const quick = yield* tasks
        .answer({ ...call, caller: outsideCaller("s1") }, answering(0, ran), 60_000)
        .pipe(Effect.map(toolResult), Effect.forkScoped);
      yield* Deferred.await(ran);
      yield* TestClock.adjust(0);
      expect(json(yield* Fiber.join(quick))).toEqual({ answered: true });
    }).pipe(Effect.provide(Tasks.layerAfter(AFTER_MS))),
);

it.effect(
  "a task's own answer meets the bound a direct answer does, before it is kept or told",
  () =>
    Effect.gen(function* () {
      const tasks = yield* Tasks;
      const ended: Task[] = [];
      yield* tasks.heard((task) => ended.push(task));
      const started = yield* Deferred.make<void>();
      const large = () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.sleep(AFTER_MS * 3)),
          Effect.as(jsonContent({ text: "x".repeat(70_000) })),
        );
      const pending = yield* tasks
        .answer({ ...call, caller: MATTER_AGENT, effect: "write" }, large, 60_000)
        .pipe(Effect.map(toolResult), Effect.forkScoped);
      yield* Deferred.await(started);
      yield* TestClock.adjust(AFTER_MS);
      const task = json(yield* Fiber.join(pending));
      yield* TestClock.adjust(AFTER_MS * 2);
      yield* tasks.ended(task.task);
      const read = json(yield* tasks.status(task.task, MATTER_AGENT));
      expect(read).toMatchObject({ ok: false, code: "RESULT_TOO_LARGE" });
      expect(read.guidance).toContain("Check what it changed");
      expect(json(ended[0]?.result as CallToolResult)).toMatchObject({ code: "RESULT_TOO_LARGE" });
    }).pipe(Effect.provide(Tasks.layerAfter(AFTER_MS))),
);

it.effect("a call with its own deadline suppresses task conversion", () =>
  Effect.gen(function* () {
    const tasks = yield* Tasks;
    const started = yield* Deferred.make<void>();
    const pending = yield* tasks
      .answer({ ...call, caller: outsideCaller("s1") }, answering(AFTER_MS * 2, started), AFTER_MS)
      .pipe(Effect.map(toolResult), Effect.forkScoped);
    yield* Deferred.await(started);
    yield* TestClock.adjust(AFTER_MS * 2);
    expect(json(yield* Fiber.join(pending))).toEqual({ answered: true });
  }).pipe(Effect.provide(Tasks.layerAfter(AFTER_MS))),
);

it.effect(
  "a call becomes a task the moment it asks the person, before any of its time has run",
  () =>
    Effect.gen(function* () {
      const tasks = yield* Tasks;
      // No time passes: only its asking can have made it a task.
      const outcome = yield* tasks.answer(
        { ...call, caller: MATTER_AGENT },
        (turns) => Effect.sync(() => turns("asking")).pipe(Effect.andThen(Effect.never)),
        60_000,
      );
      expect(json(toolResult(outcome))).toMatchObject({ ok: true, status: "waiting" });
    }).pipe(Effect.provide(Tasks.layerAfter(AFTER_MS))),
);

/** Tasks in a scope of the test's own, which closing is Matter quitting. */
const quitting = Effect.gen(function* () {
  const scope = yield* Scope.make();
  const tasks = Context.get(yield* Layer.buildWithScope(Tasks.layer, scope), Tasks);
  return { tasks, quit: Scope.close(scope, Exit.void) };
});

it.effect("once Matter is quitting, a call is answered that nothing ran, and nothing does", () =>
  Effect.gen(function* () {
    const { tasks, quit } = yield* quitting;
    yield* quit;
    const ran: string[] = [];
    const outcome = yield* tasks.answer(
      { ...call, caller: MATTER_AGENT },
      () =>
        Effect.sync(() => {
          ran.push("the call");
          return jsonContent({ answered: true });
        }),
      60_000,
    );
    expect(json(toolResult(outcome))).toMatchObject({ ok: false, code: "MATTER_QUITTING" });
    expect(ran).toEqual([]);
  }),
);

it.effect("the last 200 tasks that ended are kept, and the ones before them forgotten", () =>
  Effect.gen(function* () {
    const tasks = yield* Tasks;
    /** A task that ended with `n` as its answer: its ID. */
    const finished = (n: number) =>
      Effect.gen(function* () {
        const finish = yield* Deferred.make<void>();
        const started = json(
          toolResult(
            yield* tasks.answer(
              { ...call, caller: MATTER_AGENT },
              // Asking the person makes it a task at once.
              (turns) =>
                Effect.sync(() => turns("asking")).pipe(
                  Effect.andThen(Deferred.await(finish)),
                  Effect.as(jsonContent({ n })),
                ),
              60_000,
            ),
          ),
        ) as { task: string };
        yield* Deferred.succeed(finish, undefined);
        yield* tasks.ended(started.task);
        return started.task;
      });
    const ids: string[] = [];
    for (let n = 0; n <= 200; n += 1) ids.push(yield* finished(n));
    expect(yield* Effect.flip(tasks.status(ids[0] ?? "", MATTER_AGENT))).toMatchObject({
      code: "UNKNOWN_TASK",
    });
    expect(json(yield* tasks.status(ids[1] ?? "", MATTER_AGENT))).toEqual({ n: 1 });
    expect(json(yield* tasks.status(ids[200] ?? "", MATTER_AGENT))).toEqual({ n: 200 });
  }).pipe(Effect.provide(Tasks.layer)),
);

it.effect("quitting ends a call that isn't a task yet, and it never becomes one", () =>
  Effect.gen(function* () {
    const { tasks, quit } = yield* quitting;
    const stopped = yield* Deferred.make<void>();
    const reached = yield* Deferred.make<void>();
    const answer = yield* tasks
      .answer(
        {
          owner: { id: "fixture", title: "Fixture" },
          tool: "matter_fixture_get",
          caller: outsideCaller("s1"),
        },
        // It asks the person just as it is stopped.
        (turns) =>
          Deferred.succeed(reached, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() =>
              Effect.sync(() => turns("asking")).pipe(
                Effect.andThen(Deferred.succeed(stopped, undefined)),
              ),
            ),
          ),
        60_000,
      )
      .pipe(Effect.map(toolResult), Effect.forkScoped);
    yield* Deferred.await(reached);
    yield* quit;
    expect(yield* Deferred.isDone(stopped)).toBe(true);
    const [content] = (yield* Fiber.join(answer)).content;
    expect(JSON.parse(content?.type === "text" ? content.text : "null")).toMatchObject({
      ok: false,
      code: "MATTER_QUITTING",
    });
  }),
);

test("a task is read and cancelled by the agent it answers alone: to another there is no such task, and it runs on", async () => {
  const { queue, call, state } = await served("deploy");
  // An agent outside Matter starts it; Matter's own agent knows its ID.
  const started = await call("matter_fixture_get");
  expect(started.status).toBe("waiting");
  const unknown = { ok: false, code: "UNKNOWN_TASK" };
  expect(await call("matter_task", { task: started.task }, "matter")).toMatchObject(unknown);
  expect(await call("matter_task_cancel", { task: started.task }, "matter")).toMatchObject(unknown);
  // Nothing of it was touched: it still waits for the person, for its own agent.
  expect(queue.snapshot()).toHaveLength(1);
  expect((await state()).cancellations).toBe(0);
  expect(await call("matter_task", { task: started.task })).toMatchObject({
    ok: true,
    status: "waiting",
  });
  expect(await call("matter_task_cancel", { task: started.task })).toMatchObject({
    ok: true,
    status: "cancelled",
  });
});

it.effect(
  "a task belongs to the life of the agent that started it: one made again under its key neither reads it nor is told of it",
  () =>
    Effect.gen(function* () {
      const tasks = yield* Tasks;
      const told: Task[] = [];
      yield* tasks.heard((task) => told.push(task));
      const agent = { installation: "inst-a", key: "builder" };
      const first = quarkCaller(agent, "life-1");
      const again = quarkCaller(agent, "life-2");
      const finish = yield* Deferred.make<CallToolResult>();
      const started = json(
        toolResult(
          yield* tasks.answer(
            { ...call, caller: first },
            (turns) =>
              Effect.sync(() => turns("asking")).pipe(Effect.andThen(Deferred.await(finish))),
            60_000,
          ),
        ),
      );
      expect(started).toMatchObject({ ok: true, status: "waiting" });
      expect((yield* Effect.flip(tasks.status(started.task, again))).message).toBe(
        "That task isn't available.",
      );
      expect((yield* Effect.flip(tasks.cancel(started.task, again))).message).toBe(
        "That task isn't available.",
      );
      yield* Deferred.succeed(finish, jsonContent({ answered: true }));
      yield* tasks.ended(started.task);
      // Whoever is told reads which life it answers: main sends the report to that one alone.
      expect(told.map((task) => task.caller)).toEqual([first]);
      expect(json(yield* tasks.status(started.task, first))).toEqual({ answered: true });
    }).pipe(Effect.provide(Tasks.layerAfter(AFTER_MS))),
);

it.effect(
  "working tracks every agent conversation with a live task and drops it when its last task finishes, cancels, fails or Matter quits",
  () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const tasks = Context.get(
        yield* Layer.buildWithScope(Tasks.layerAfter(AFTER_MS), scope),
        Tasks,
      );
      const agent = { installation: "inst-a", key: "builder" };
      const life1 = quarkCaller(agent, "life-1");
      const life2 = quarkCaller(agent, "life-2");
      const outside = outsideCaller("ext-1");
      const work = () =>
        Effect.gen(function* () {
          const finish = yield* Deferred.make<CallToolResult>();
          return {
            finish,
            run: (turns: (t: "asking") => void) =>
              Effect.sync(() => turns("asking")).pipe(Effect.andThen(Deferred.await(finish))),
          };
        });
      // An outside caller's task never enters working.
      const ext = yield* work();
      const extOut = yield* tasks.answer({ ...call, caller: outside }, ext.run, 60_000);
      expect(extOut.kind).toBe("task");
      expect(yield* SubscriptionRef.get(tasks.working)).toEqual([]);

      // Two tasks from the same quark agent life: deduplicated, stays until both end.
      const a1 = yield* work();
      const a2 = yield* work();
      const out1 = yield* tasks.answer({ ...call, caller: life1 }, a1.run, 60_000);
      const out2 = yield* tasks.answer({ ...call, caller: life1 }, a2.run, 60_000);
      expect(out1.kind).toBe("task");
      expect(out2.kind).toBe("task");
      expect(yield* SubscriptionRef.get(tasks.working)).toEqual([
        { kind: "quark", installation: "inst-a", key: "builder", record: "life-1" },
      ]);

      // A second life under the same key is tracked apart from the first.
      const b = yield* work();
      const outB = yield* tasks.answer({ ...call, caller: life2 }, b.run, 60_000);
      expect(outB.kind).toBe("task");
      expect(yield* SubscriptionRef.get(tasks.working)).toEqual([
        { kind: "quark", installation: "inst-a", key: "builder", record: "life-1" },
        { kind: "quark", installation: "inst-a", key: "builder", record: "life-2" },
      ]);

      // Ending the first of life1's two tasks keeps life1 working.
      yield* Deferred.succeed(a1.finish, jsonContent({ ok: true }));
      if (out1.kind === "task") yield* tasks.ended(out1.task.id);
      expect(yield* SubscriptionRef.get(tasks.working)).toEqual([
        { kind: "quark", installation: "inst-a", key: "builder", record: "life-1" },
        { kind: "quark", installation: "inst-a", key: "builder", record: "life-2" },
      ]);

      // Cancelling life1's second task drops life1 immediately.
      if (out2.kind === "task") yield* tasks.cancel(out2.task.id, life1);
      expect(yield* SubscriptionRef.get(tasks.working)).toEqual([
        { kind: "quark", installation: "inst-a", key: "builder", record: "life-2" },
      ]);

      // A failure (as when a quark stops or is removed) drops life2.
      yield* Deferred.succeed(
        b.finish,
        failureContent(matterFailureOf({ code: "QUARK_NOT_RUNNING", message: "Stopped" })),
      );
      if (outB.kind === "task") yield* tasks.ended(outB.task.id);
      expect(yield* SubscriptionRef.get(tasks.working)).toEqual([]);

      // Quitting (closing the scope) clears any still-running agent task.
      const m = yield* work();
      yield* tasks.answer({ ...call, caller: MATTER_AGENT }, m.run, 60_000);
      expect(yield* SubscriptionRef.get(tasks.working)).toEqual([{ kind: "matter" }]);
      yield* Scope.close(scope, Exit.void);
      expect(yield* SubscriptionRef.get(tasks.working)).toEqual([]);
    }),
);

const done = jsonContent({ done: true });

it.effect(
  "closing Tasks' scope ends each running task as interrupted, told to no one, and a call after answers MATTER_QUITTING",
  () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const tasks = Context.get(yield* Layer.buildWithScope(Tasks.layerAfter(1_000), scope), Tasks);
      const told: Task[] = [];
      yield* tasks.heard((task) => told.push(task));
      const interrupted = yield* Deferred.make<void>();
      const outcome = yield* tasks.answer(
        { ...call, caller: MATTER_AGENT },
        (turns) =>
          Effect.sync(() => turns("asking")).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
        60_000,
      );
      if (outcome.kind !== "task") return expect.unreachable("it asked the person");
      yield* Scope.close(scope, Exit.void);
      yield* Deferred.await(interrupted);
      expect(yield* tasks.status(outcome.task.id, MATTER_AGENT).pipe(Effect.flip)).toMatchObject({
        code: "TASK_INTERRUPTED",
      });
      expect(told).toEqual([]);
      const after = yield* tasks.answer(
        { ...call, caller: MATTER_AGENT },
        () => Effect.succeed(done),
        60_000,
      );
      if (after.kind !== "answer") return expect.unreachable("nothing runs after quit");
      expect(codedFailureIn(after.result)).toMatchObject({
        code: "MATTER_QUITTING",
        message: "Matter is quitting; nothing was run.",
      });
    }),
);

it.effect("a cancel interrupted once the task reads cancelled still ends its call", () =>
  Effect.gen(function* () {
    const tasks = yield* Tasks;
    const interrupted = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let wrote = false;
    const outcome = yield* tasks.answer(
      { ...call, caller: MATTER_AGENT },
      (turns) =>
        Effect.sync(() => turns("asking")).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(
            Effect.sync(() => {
              wrote = true;
            }),
          ),
          Effect.as(done),
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
        ),
      60_000,
    );
    if (outcome.kind !== "task") return expect.unreachable("it asked the person");
    // A small operation budget lets the cancel be interrupted between its steps.
    const cancelling = yield* tasks
      .cancel(outcome.task.id, MATTER_AGENT)
      .pipe(Effect.provideService(References.MaxOpsBeforeYield, 16), Effect.forkScoped);
    yield* tasks.ended(outcome.task.id);
    yield* Fiber.interrupt(cancelling);
    // A cancelled task's reply may already have reached its agent: its call must end.
    yield* Deferred.succeed(release, undefined);
    for (let n = 0; n < 10; n++) yield* Effect.yieldNow;
    expect(wrote).toBe(false);
    expect(yield* Deferred.isDone(interrupted)).toBe(true);
  }).pipe(Effect.provide(Tasks.layerAfter(1_000))),
);

it.effect("a task whose call ends interrupted with no cancel or quit is ended interrupted", () =>
  Effect.gen(function* () {
    const tasks = yield* Tasks;
    const stop = yield* Deferred.make<void>();
    const outcome = yield* tasks.answer(
      { ...call, caller: MATTER_AGENT },
      (turns) =>
        Effect.sync(() => turns("asking")).pipe(
          Effect.andThen(Deferred.await(stop)),
          Effect.andThen(Effect.interrupt),
        ),
      60_000,
    );
    if (outcome.kind !== "task") return expect.unreachable("it asked the person");
    yield* Deferred.succeed(stop, undefined);
    yield* tasks.ended(outcome.task.id);
    expect(yield* tasks.status(outcome.task.id, MATTER_AGENT).pipe(Effect.flip)).toMatchObject({
      code: "TASK_INTERRUPTED",
    });
  }).pipe(Effect.provide(Tasks.layerAfter(1_000))),
);
