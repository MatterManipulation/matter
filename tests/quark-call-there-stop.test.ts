// How a cancel of a quark call on another computer learns what is left
// there: the call settles it however it ends, a cancel before its follow
// began says it isn't known, and the task's own lifetime records it, which
// the cancel's answer and every read take.
import { expect, it } from "@effect/vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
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
import { type StopThere, Tasks } from "../src/quark-host/tasks.ts";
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

/** The call there run by a Tasks that only hands it the stop's hook: what
 * the call settles it with, however it ends. */
const stopOfCall = (main: MainRequests["Service"]) =>
  Effect.gen(function* () {
    let stop: Effect.Effect<string | undefined> | undefined;
    const tasks = {
      answer: (
        _call: unknown,
        run: (turns: () => void, there: StopThere) => Effect.Effect<CallToolResult>,
      ) =>
        Effect.map(
          run(
            () => {},
            (heard) => {
              stop = heard;
            },
          ),
          (result) => ({ kind: "answer" as const, result }),
        ),
    } as unknown as Tasks["Service"];
    const ended = yield* quarkCallThere(
      MAC,
      { quark: "asks", operation: "get", input: {} },
      MATTER_AGENT,
    ).pipe(
      Effect.provideService(Tasks, tasks),
      Effect.provideService(MainRequests, main),
      Effect.forkChild,
    );
    // Ended by itself, with its answer or its failure.
    yield* Fiber.await(ended);
    expect(stop).toBeDefined();
    const settled = yield* Effect.forkChild(stop ?? Effect.void);
    yield* Effect.yieldNow;
    return settled;
  });

it.effect(
  "a call there that ends by itself settles its stop: nothing left once it ended there, not known after a read failed for good",
  () =>
    Effect.gen(function* () {
      let reads = 0;
      const ends = macDoor((call) =>
        call.tool === MATTER_TOOLS.quarkCall
          ? Effect.succeed(waitingThere)
          : Effect.succeed(said('{"shipped":true}')),
      );
      const done = yield* stopOfCall(ends.main);
      expect(done.pollUnsafe()).toBeDefined();
      expect(yield* Fiber.join(done)).toBeUndefined();
      const fails = macDoor((call) => {
        if (call.tool === MATTER_TOOLS.quarkCall) return Effect.succeed(waitingThere);
        reads += 1;
        return Effect.fail(
          matterFailureOf({
            code: "COMPUTER_UNPAIRED",
            message: "Mac no longer lets this computer in.",
          }),
        );
      });
      const lost = yield* stopOfCall(fails.main);
      expect(lost.pollUnsafe()).toBeDefined();
      expect(yield* Fiber.join(lost)).toBe(LEFT);
      expect(reads).toBe(1);
    }),
);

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
