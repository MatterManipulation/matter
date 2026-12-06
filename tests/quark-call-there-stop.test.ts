// How a cancel of a quark call on another computer learns what is left
// there: the call settles it however it ends, a cancel before its follow
// began says it isn't known, and the task's own lifetime records it, which
// the cancel's answer and every read take.
import { expect, it } from "@effect/vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { ComputerToolCall } from "../src/agent/protocol.ts";
import type { ComputerToolAnswer } from "../src/contract/computer-agents.ts";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import { quarkCallThere } from "../src/quark-host/matter-tools/there.ts";
import { MainRequests, type PortFailure } from "../src/quark-host/ports.ts";
import { Tasks } from "../src/quark-host/tasks.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";

const MAC = { id: "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f", name: "Mac" };
const LEFT = "Stopped following here. Check the call on Mac.";
const said = (text: string, task?: ComputerToolAnswer["task"]): ComputerToolAnswer => ({
  content: [{ type: "text", text }],
  ...(task ? { task } : {}),
});
const waitingThere = said("waiting there", { id: "t-0a0b0c0d", status: "waiting" });
const unreachable = matterFailureOf({
  code: "COMPUTER_UNREACHABLE",
  message: "Matter couldn't reach Mac.",
});
const json = (result: CallToolResult) =>
  JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;

/** The Mac's door as `answer` plays it, each call it was asked in order. */
const macDoor = (
  answer: (call: ComputerToolCall) => Effect.Effect<ComputerToolAnswer, PortFailure>,
) => {
  const asked: ComputerToolCall[] = [];
  const main = {
    computerTool: (_computer: string, call: ComputerToolCall) =>
      Effect.suspend(() => {
        asked.push(call);
        return answer(call);
      }),
  } as unknown as MainRequests["Service"];
  return { asked, main };
};

/** Tasks as Matter runs them, and the call there started for this agent:
 * its task, once it is one. */
const started = (main: MainRequests["Service"]) =>
  Effect.gen(function* () {
    const tasks = Context.get(yield* Layer.build(Tasks.layer), Tasks);
    const call = yield* quarkCallThere(
      MAC,
      { quark: "asks", operation: "get", input: {} },
      MATTER_AGENT,
    ).pipe(
      Effect.provideService(Tasks, tasks),
      Effect.provideService(MainRequests, main),
      Effect.forkChild,
    );
    // A call there that hasn't answered becomes a task here after 30 s.
    yield* TestClock.adjust(Duration.seconds(30));
    const { task } = json(yield* Fiber.join(call));
    return { tasks, task: task as string };
  });

it.effect(
  "a cancel while the call is still asked there says it isn't known what is there, and asks nothing there",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const door = macDoor(() => Effect.never);
        const { tasks, task } = yield* started(door.main);
        expect(json(yield* tasks.cancel(task, MATTER_AGENT))).toEqual({
          ok: true,
          task,
          status: "cancelled",
          left: LEFT,
        });
        const read = yield* Effect.flip(tasks.status(task, MATTER_AGENT));
        expect(read.message).toContain(LEFT);
        expect(door.asked.map(({ tool }) => tool)).toEqual([MATTER_TOOLS.quarkCall]);
      }),
    ),
);

/** A call that is a task there, whose cancel there waits on `heard` and
 * then fails, nothing answering. */
const heldCancel = Effect.gen(function* () {
  const heard = yield* Deferred.make<void>();
  // Released at the end whatever the test met, so its stop there ends.
  yield* Effect.addFinalizer(() => Deferred.succeed(heard, undefined));
  const door = macDoor((call) => {
    if (call.tool === MATTER_TOOLS.quarkCall) return Effect.succeed(waitingThere);
    if (call.tool === MATTER_TOOLS.taskCancel)
      return Effect.andThen(Deferred.await(heard), Effect.fail(unreachable));
    return Effect.never;
  });
  // Asked there and answered with its task there: a task here at once.
  const tasks = Context.get(yield* Layer.build(Tasks.layer), Tasks);
  const { task } = json(
    yield* quarkCallThere(MAC, { quark: "asks", operation: "get", input: {} }, MATTER_AGENT).pipe(
      Effect.provideService(Tasks, tasks),
      Effect.provideService(MainRequests, door.main),
    ),
  );
  return { tasks, task: task as string, heard };
});

it.effect(
  "a read while the stop there is pending waits for it, and says what the cancel says",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { tasks, task, heard } = yield* heldCancel;
        const cancel = yield* Effect.forkChild(tasks.cancel(task, MATTER_AGENT));
        yield* Effect.yieldNow;
        const read = yield* Effect.forkChild(Effect.flip(tasks.status(task, MATTER_AGENT)));
        yield* Effect.yieldNow;
        expect(cancel.pollUnsafe()).toBeUndefined();
        expect(read.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(heard, undefined);
        expect(json(yield* Fiber.join(cancel))).toMatchObject({ status: "cancelled", left: LEFT });
        expect((yield* Fiber.join(read)).message).toContain(LEFT);
      }),
    ),
);

it.effect(
  "a cancel request that ends while its stop there is pending leaves every later read saying what it was",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { tasks, task, heard } = yield* heldCancel;
        const cancel = yield* Effect.forkChild(tasks.cancel(task, MATTER_AGENT));
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(cancel);
        yield* Deferred.succeed(heard, undefined);
        yield* tasks.ended(task);
        const read = yield* Effect.flip(tasks.status(task, MATTER_AGENT));
        expect(read.message).toContain(LEFT);
      }),
    ),
);

it.effect(
  "a task there whose reads nothing answers waits as it did, then after five minutes of them ends here saying that computer hasn't answered",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const door = macDoor((call) =>
          call.tool === MATTER_TOOLS.quarkCall
            ? Effect.succeed(waitingThere)
            : Effect.fail(unreachable),
        );
        const tasks = Context.get(yield* Layer.build(Tasks.layer), Tasks);
        const { task } = json(
          yield* quarkCallThere(
            MAC,
            { quark: "asks", operation: "get", input: {} },
            MATTER_AGENT,
          ).pipe(
            Effect.provideService(Tasks, tasks),
            Effect.provideService(MainRequests, door.main),
          ),
        );
        yield* TestClock.adjust(Duration.minutes(4));
        expect(json(yield* tasks.status(task as string, MATTER_AGENT))).toMatchObject({
          status: "waiting",
        });
        expect(door.asked.filter(({ tool }) => tool === MATTER_TOOLS.task).length).toBeGreaterThan(
          1,
        );
        yield* TestClock.adjust(Duration.minutes(6));
        yield* tasks.ended(task as string);
        const ended = json(yield* tasks.status(task as string, MATTER_AGENT));
        expect(ended).toMatchObject({ ok: false, code: "COMPUTER_TASK_UNANSWERED" });
        expect(ended.message).toContain("Mac hasn't answered");
        expect(`${ended.message} ${ended.guidance ?? ""}`).toContain("waiting for the person");
      }),
    ),
);

it.effect(
  "a read there that nothing answered is asked again after a pause; one that says it is unpaired there ends the task here with that",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const readAt: number[] = [];
        const door = macDoor((call) => {
          if (call.tool === MATTER_TOOLS.quarkCall) return Effect.succeed(waitingThere);
          return Effect.flatMap(Clock.currentTimeMillis, (now) => {
            readAt.push(now);
            return Effect.fail(
              readAt.length === 1
                ? unreachable
                : matterFailureOf({
                    code: "COMPUTER_UNPAIRED",
                    message: "Mac no longer lets this computer in.",
                  }),
            );
          });
        });
        const tasks = Context.get(yield* Layer.build(Tasks.layer), Tasks);
        const { task } = json(
          yield* quarkCallThere(
            MAC,
            { quark: "asks", operation: "get", input: {} },
            MATTER_AGENT,
          ).pipe(
            Effect.provideService(Tasks, tasks),
            Effect.provideService(MainRequests, door.main),
          ),
        );
        yield* Effect.yieldNow;
        expect(readAt).toHaveLength(1);
        yield* TestClock.adjust(Duration.millis(900));
        expect(readAt).toHaveLength(1);
        yield* TestClock.adjust(Duration.seconds(3));
        yield* tasks.ended(task as string);
        expect(json(yield* tasks.status(task as string, MATTER_AGENT))).toMatchObject({
          ok: false,
          code: "COMPUTER_UNPAIRED",
        });
        expect(readAt).toHaveLength(2);
        expect((readAt[1] ?? 0) - (readAt[0] ?? 0)).toBeGreaterThanOrEqual(1_000);
      }),
    ),
);
