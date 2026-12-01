// A quark call that goes on as another computer's task, whose reads there
// stop being answered: on a test clock, it waits as it did until five
// minutes of reads nothing answered, then ends here saying so.
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { ComputerToolCall } from "../src/agent/protocol.ts";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import { quarkCallThere } from "../src/quark-host/matter-tools/there.ts";
import { MainRequests } from "../src/quark-host/ports.ts";
import { Tasks } from "../src/quark-host/tasks.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";

const MAC = { id: "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f", name: "Mac" };

it.effect(
  "a task there whose reads nothing answers waits as it did, then after five minutes of them ends here saying that computer hasn't answered",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const reads: ComputerToolCall[] = [];
        const main = {
          computerTool: (_computer: string, call: ComputerToolCall) =>
            call.tool === MATTER_TOOLS.quarkCall
              ? Effect.succeed({
                  content: [{ type: "text" as const, text: "waiting there" }],
                  task: { id: "t-0a0b0c0d", status: "waiting" as const },
                })
              : Effect.sync(() => void reads.push(call)).pipe(
                  Effect.andThen(
                    Effect.fail(
                      matterFailureOf({
                        code: "COMPUTER_UNREACHABLE",
                        message: "Matter couldn't reach Mac.",
                      }),
                    ),
                  ),
                ),
        } as unknown as MainRequests["Service"];
        const tasks = Context.get(yield* Layer.build(Tasks.layer), Tasks);
        const answered = yield* quarkCallThere(
          MAC,
          { quark: "asks", operation: "get", input: {} },
          MATTER_AGENT,
        ).pipe(Effect.provideService(Tasks, tasks), Effect.provideService(MainRequests, main));
        const text = (result: { content: unknown[] }) =>
          JSON.parse((result.content[0] as { text: string }).text);
        const { task } = text(answered);
        yield* TestClock.adjust(Duration.minutes(4));
        expect(text(yield* tasks.status(task, MATTER_AGENT))).toMatchObject({ status: "waiting" });
        expect(reads.length).toBeGreaterThan(1);
        yield* TestClock.adjust(Duration.minutes(6));
        yield* tasks.ended(task);
        const ended = text(yield* tasks.status(task, MATTER_AGENT));
        expect(ended).toMatchObject({ ok: false, code: "COMPUTER_TASK_UNANSWERED" });
        expect(ended.message).toContain("Mac hasn't answered");
        expect(`${ended.message} ${ended.guidance ?? ""}`).toContain("waiting for the person");
      }),
    ),
);
