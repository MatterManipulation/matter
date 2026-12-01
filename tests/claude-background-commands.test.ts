// The commands Claude's agent leaves running in the background, as its driver tells them, and their Stop.
import { randomUUID } from "node:crypto";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { expect, test } from "vitest";
import { effectTest } from "./claude-effect.ts";
import { driverWith, events, fakeEngine, hostFor, listening, START } from "./claude-harness.ts";

const system = (message: Record<string, unknown>) =>
  ({ type: "system", uuid: randomUUID(), session_id: "s", ...message }) as unknown as SDKMessage;
/** The agent calls `name` with `input`. */
const called = (id: string, name: string, input: object) =>
  ({
    type: "assistant",
    uuid: randomUUID(),
    session_id: "s",
    parent_tool_use_id: null,
    message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input }] },
  }) as unknown as SDKMessage;
const started = (task_id: string, tool_use_id: string, task_type = "local_bash") =>
  system({ subtype: "task_started", task_id, tool_use_id, task_type, description: "run" });
/** Claude's roster of what runs in the background. */
const roster = (...ids: string[]) =>
  system({
    subtype: "background_tasks_changed",
    tasks: ids.map((task_id) => ({ task_id, task_type: "local_bash", description: "run" })),
  });
const ended = (task_id: string, status: "completed" | "stopped") =>
  system({ subtype: "task_notification", task_id, status, output_file: "", summary: "" });
const serve = called("serve", "Bash", {
  command: "pnpm dev\n--port 5173",
  description: "Start the server",
  run_in_background: true,
});
const tests = called("tests", "Bash", { command: "pnpm test", run_in_background: true });

test("a shell task is a background command while Claude's roster holds it, told by its call with what it runs, and leaves as it ends", () => {
  const { said, stream } = listening();
  const told = () => events(said, "commands").map(({ commands }) => commands);
  for (const each of [serve, started("t1", "serve"), tests, started("t2", "tests")])
    stream.read(each);
  // Started in the foreground, it isn't one until the roster holds it.
  expect(told()).toEqual([]);
  stream.read(roster("t1"));
  stream.read(roster("t1", "t2"));
  expect(told()).toEqual([
    [{ call: "serve", command: "pnpm dev\n--port 5173" }],
    [
      { call: "serve", command: "pnpm dev\n--port 5173" },
      { call: "tests", command: "pnpm test" },
    ],
  ]);
  stream.read(ended("t2", "completed"));
  expect(told().at(-1)).toEqual([{ call: "serve", command: "pnpm dev\n--port 5173" }]);
  // The roster saying the same tells nothing again.
  stream.read(roster("t1"));
  expect(told()).toHaveLength(3);
  stream.read(roster());
  expect(told().at(-1)).toEqual([]);
});

test("a subagent or a task no shell call started is no background command", () => {
  const { said, stream } = listening();
  stream.read(called("agent", "Agent", { description: "Survey", prompt: "Look" }));
  stream.read(started("t1", "agent", "local_agent"));
  stream.read(called("watch", "Monitor", { command: "tail -f log" }));
  stream.read(started("t2", "watch"));
  stream.read(roster("t1", "t2"));
  expect(events(said, "commands")).toEqual([]);
});

effectTest(
  "the person's Stop of a background command stops its task and says so; one that ended is nothing to stop, and says it stopped none",
  async () => {
    const engine = fakeEngine();
    const { driver } = driverWith(engine);
    const session = await driver.open({ ...START, mode: "default" }, hostFor().host);
    for (const each of [serve, started("t1", "serve"), roster("t1")]) await engine.say(each);
    await expect(session.stopCommand("serve")).resolves.toEqual({ stopped: true });
    expect(engine.calls).toContainEqual(["stopTask", "t1"]);
    await engine.say(ended("t1", "stopped"));
    await engine.say(roster());
    const before = engine.calls.length;
    await expect(session.stopCommand("serve")).resolves.toEqual({ stopped: false });
    expect(engine.calls).toHaveLength(before);
  },
);
