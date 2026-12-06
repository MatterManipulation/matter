import { randomUUID } from "node:crypto";
import type { ModelInfo, SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { expect, test } from "vitest";
import { modelOf } from "../src/agent/drivers/claude.ts";
import { catalogueOf } from "../src/agent/drivers/claude-sdk.ts";
import type { ClaudeStream } from "../src/agent/drivers/claude-stream.ts";
import { turnEnd } from "../src/agent/drivers/claude-stream.ts";
import { callReport } from "../src/agent/drivers/claude-tools.ts";

/** An app's call its conversation lets go. */

import {
  events,
  fixture,
  frame,
  listening,
  position,
  replay,
  startedIn,
  streamedThenCompleted,
  text,
} from "./claude-harness.ts";

test("thinking and text stream as deltas, and the completed message adds nothing they said", () => {
  const said = replay(fixture("basic"));
  const thoughts = events(said, "thought");
  expect(text(thoughts)).toBe(
    "17 times 23 is 340 plus 51, which gives 391. Just the number is what's needed.\n\n",
  );
  expect(new Set(thoughts.map((thought) => thought.message)).size).toBe(1);
  const answer = events(said, "text");
  expect(text(answer)).toBe("391");
  expect(answer.every((piece) => piece.turn === "turn-1" && piece.final === undefined)).toBe(true);
  expect(said.at(-1)).toEqual({
    turnEnded: "turn-1",
    end: {
      outcome: "completed",
      // The turn's last message of the session's own chain, where a fork cuts.
      checkpoint: "86be49bd-fdb9-4b62-bb05-de310c2c1e33",
      usage: {
        totalTokens: 16825,
        inputTokens: 2,
        outputTokens: 40,
        thoughtTokens: 37,
        cachedReadTokens: 0,
        cachedWriteTokens: 16783,
      },
    },
  });
});

test("a turn Claude served in Fast mode says so at its end; one it didn't says nothing", () => {
  const result = (state: "on" | "off") =>
    ({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "",
      stop_reason: "end_turn",
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
      fast_mode_state: state,
    }) as unknown as SDKResultMessage;
  expect(turnEnd(result("on"), false)).toMatchObject({ outcome: "completed", fast: true });
  expect(turnEnd(result("off"), false)).not.toHaveProperty("fast");
});

/** One assistant message streamed in part, then completed. */
test("a block whose stream was cut short is completed with only what is missing", () => {
  const { said, stream } = listening();
  for (const message of streamedThenCompleted("Hello, ", "Hello, world")) stream.read(message);
  const pieces = events(said, "text");
  expect(pieces.map((piece) => piece.delta)).toEqual(["Hello, ", "world"]);
  expect(new Set(pieces.map((piece) => piece.message)).size).toBe(1);
});

test("a permission asked before its call streamed makes the call known, and the stream completes that call", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  const owner = stream.asks("toolu_1", "Bash", { command: "rm -r build" }, undefined);
  expect(owner).toEqual({ turn: "turn-1" });
  const base = { session_id: "s", parent_tool_use_id: null };
  for (const message of [
    {
      ...base,
      type: "stream_event",
      uuid: "e1",
      event: { type: "message_start", message: { id: "m1" } },
    },
    {
      ...base,
      type: "stream_event",
      uuid: "e2",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "toolu_1", name: "Bash", input: {} },
      },
    },
    {
      ...base,
      type: "assistant",
      uuid: "a1",
      message: {
        id: "m1",
        content: [
          { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "rm -r build" } },
        ],
      },
    },
    {
      type: "user",
      session_id: "s",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "" }],
      },
      tool_use_result: { stdout: "", stderr: "", interrupted: false },
    },
  ] as unknown as SDKMessage[])
    stream.read(message);
  const reports = events(said, "tool").map((event) => event.report);
  // The stream's bare start never replaces what the request said of the call.
  expect(reports.map((report) => report.title)).toEqual(["rm -r build", "rm -r build", undefined]);
  expect(reports.at(-1)).toEqual({ status: "completed", output: "" });
  expect(said.some((entry) => "log" in entry)).toBe(false);
});

test("an edit asked for after it streamed shows its change, and its result ends it", () => {
  const said = replay(fixture("permission"));
  const edit = events(said, "tool").filter(
    (event) => event.call === "toolu_0116yfk6pUm1ibDLfcb8LDjm",
  );
  expect(edit[0]?.report).toEqual({ title: "Edit", toolKind: "edit", status: "pending" });
  expect(edit[1]?.report).toMatchObject({
    title: "Edit notes.txt",
    diffs: [{ path: "/work/notes.txt", before: "beta", after: "gamma" }],
  });
  expect(edit.at(-1)?.report.status).toBe("completed");
  expect(edit.every((event) => event.turn === "turn-1" && event.parent === undefined)).toBe(true);
});

test("a subagent's call says Subagent until its input has streamed, then what it does", () => {
  for (const name of ["Agent", "Task"]) {
    expect(callReport(name, {}, "/work")).toMatchObject({ title: "Subagent", toolKind: "think" });
    expect(
      callReport(name, { description: "Count files", prompt: "Count them" }, "/work").title,
    ).toBe("Count files");
  }
});

test("an MCP tool's call names its server and tool, as Claude named them; a command's words never do", () => {
  expect(callReport("mcp__aws-staging__aws___call_aws", {}, "/work").mcp).toEqual({
    server: "aws-staging",
    tool: "aws___call_aws",
  });
  const command = { command: "ls", description: "mcp__matter__matter_windows" };
  expect(callReport("Bash", command, "/work").mcp).toBeUndefined();
});

test("a command reads as what Claude said it is for, and opens to the command itself", () => {
  const said = replay(fixture("permission"));
  const command = events(said, "tool").filter(
    (event) => event.call === "toolu_01L2Qyq3s2oMRC9gtKqsMrUU",
  );
  expect(command.find((event) => event.report.input)?.report).toMatchObject({
    title: "Count lines in notes.txt",
    toolKind: "execute",
    input: "wc -l notes.txt",
  });
});

test("a subagent sent to run on its own carries its call as parent, and ends by itself, after its call returned and the turn ended", () => {
  const said = replay(fixture("subagent"));
  const agent = "toolu_01YC9YghxwQNAeFJfJfTk97f";
  const callEnded = position(
    said,
    (entry) =>
      "event" in entry &&
      entry.event.kind === "tool" &&
      entry.event.call === agent &&
      entry.event.report.status === "completed",
  );
  const turnEnded = position(said, (entry) => "turnEnded" in entry);
  const subagent = events(said, "subagent");
  expect(subagent[0]).toEqual({
    kind: "subagent",
    call: agent,
    state: "running",
    description: "Count files",
    runs: { engine: "claude" },
  });
  expect(subagent.at(-1)).toEqual({ kind: "subagent", call: agent, state: "done", summary: "0" });
  const subagentEnded = position(
    said,
    (entry) => "event" in entry && entry.event.kind === "subagent" && entry.event.state === "done",
  );
  // Sent off to run on its own, it outlives its call and the turn.
  expect(callEnded).toBeLessThan(turnEnded);
  expect(turnEnded).toBeLessThan(subagentEnded);
  const nested = said.flatMap((entry) =>
    "event" in entry && "parent" in entry.event && entry.event.parent === agent
      ? [entry.event]
      : [],
  );
  expect(nested.map((event) => event.kind)).toEqual(["tool", "tool", "thought", "text"]);
  expect(nested.every((event) => "turn" in event && event.turn === "turn-1")).toBe(true);
});

test("a subagent's report handed back is its call's result and its end, and the hand-back is no step of its own", () => {
  const steps = fixture("handback");
  const handback = steps.flatMap((step) =>
    "sdk" in step && step.sdk.type === "assistant"
      ? step.sdk.message.content.flatMap((block) =>
          block.type === "tool_use" && block.name === "SubagentHandback" ? [block] : [],
        )
      : [],
  )[0];
  const report = (handback?.input as { message: string } | undefined)?.message;
  expect(report).toBeDefined();
  const said = replay(steps);
  const calls = events(said, "tool");
  expect(calls.some((event) => event.call === handback?.id)).toBe(false);
  const agent = calls.filter((event) => event.call === "toolu_01RjfpqytLoUreC51kN8jMUf");
  expect(agent.at(-1)?.report).toEqual({ status: "completed", output: report });
  expect(events(said, "subagent").at(-1)).toEqual({
    kind: "subagent",
    call: "toolu_01RjfpqytLoUreC51kN8jMUf",
    state: "done",
    report,
  });
});

test("Claude answering a background task that finished runs a turn it began itself: told before its work, which carries it, and ended by its result", () => {
  const said = replay(fixture("subagent"));
  const started = startedIn(said);
  expect(started).toHaveLength(2);
  expect(started[0]).toBe("turn-1");
  const own = started[1];
  const began = position(said, (entry) => "started" in entry && entry.started === own);
  expect(position(said, (entry) => "turnEnded" in entry)).toBeLessThan(began);
  const after = said.slice(began + 1);
  const work = after.flatMap((entry) =>
    "event" in entry && "turn" in entry.event ? [entry.event] : [],
  );
  expect([...new Set(work.map((event) => event.kind))]).toEqual(["thought", "text"]);
  expect(work.every((event) => event.turn === own)).toBe(true);
  expect(text(events(after, "text"))).toBe("0");
  expect(said.filter((entry) => "turnEnded" in entry)).toEqual([
    { turnEnded: "turn-1", end: expect.objectContaining({ outcome: "completed" }) },
    { turnEnded: own, end: expect.objectContaining({ outcome: "completed" }) },
  ]);
});

test("work naming a subagent call nobody started is dropped and logged", () => {
  const { said, stream } = listening();
  stream.read({
    type: "assistant",
    uuid: "a1",
    session_id: "s",
    parent_tool_use_id: "toolu_unknown",
    message: { id: "m1", content: [{ type: "text", text: "hello" }] },
  } as unknown as SDKMessage);
  expect(events(said, "text")).toEqual([]);
  expect(said).toEqual([{ log: expect.stringContaining("toolu_unknown") }]);
});

test("a manual compaction reports its start, then its sizes once the context after it is read, outside any turn", () => {
  const listener = listening();
  const said = replay(fixture("compact"), listener);
  // Claude Code's own size after counts only the conversation it kept: it waits for the reading.
  expect(events(said, "compaction")).toEqual([
    { kind: "compaction", turn: null, state: "running" },
  ]);
  expect(said.find((entry) => "commandEnded" in entry)).toMatchObject({
    commandEnded: "be10cfbf-23a0-40af-9a35-99c8ec18986a",
    end: { outcome: "completed" },
  });
  listener.stream.compactedTo(9150);
  expect(events(said, "compaction").at(-1)).toEqual({
    kind: "compaction",
    turn: null,
    state: "done",
    trigger: "manual",
    before: 16878,
    after: 9150,
  });
  // Claude Code's own words about the compaction are no one's message.
  expect(events(said, "remote-message")).toEqual([]);
});

test("a compaction whose context couldn't be read after it, or whose engine ended first, leaves its size after out", () => {
  const boundary = {
    type: "system",
    subtype: "compact_boundary",
    uuid: randomUUID(),
    session_id: "s",
    compact_metadata: { trigger: "auto", pre_tokens: 190000, post_tokens: 12000 },
  } as const;
  const done = { kind: "compaction", turn: null, state: "done", trigger: "auto", before: 190000 };
  const unread = listening();
  unread.stream.read(boundary);
  unread.stream.compactedTo(undefined);
  expect(events(unread.said, "compaction")).toStrictEqual([done]);
  const ended = listening();
  ended.stream.read(boundary);
  ended.stream.gone("Claude Code ended");
  expect(events(ended.said, "compaction")).toStrictEqual([done]);
});

test("a call the person declined ends declined, not failed", () => {
  const { said, stream } = listening();
  const refused = (id: string) =>
    ({
      type: "user",
      session_id: "s",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content: "No.", is_error: true }],
      },
    }) as unknown as SDKMessage;
  stream.read(frame.call("toolu_declined", "Write"));
  stream.declined("toolu_declined");
  stream.read(refused("toolu_declined"));
  stream.read(frame.call("toolu_failed", "Write"));
  stream.read(refused("toolu_failed"));
  const last = (call: string) =>
    events(said, "tool").findLast((event) => event.call === call)?.report.status;
  expect(last("toolu_declined")).toBe("declined");
  expect(last("toolu_failed")).toBe("failed");
});

test("a picture Claude reads, and any tool's image blocks, come with its call's result, in order", () => {
  const { said, stream } = listening();
  const image = (data: string) => ({
    type: "image",
    source: { type: "base64", media_type: "image/png", data },
  });
  const returned = (id: string, content: unknown[], structured?: unknown) =>
    ({
      type: "user",
      session_id: "s",
      parent_tool_use_id: null,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
      ...(structured ? { tool_use_result: structured } : {}),
    }) as unknown as SDKMessage;
  stream.read(frame.call("toolu_read", "Read"));
  stream.read(
    returned("toolu_read", [image("cmVhZA==")], {
      type: "image",
      file: { base64: "cmVhZA==", type: "image/png", originalSize: 4 },
    }),
  );
  stream.read(frame.call("toolu_shot", "mcp__browser__screenshot"));
  stream.read(
    returned("toolu_shot", [{ type: "text", text: "Two views" }, image("b25l"), image("dHdv")]),
  );
  const result = (call: string) =>
    events(said, "tool").findLast((event) => event.call === call)?.report;
  expect(result("toolu_read")).toEqual({ status: "completed", images: [{ base64: "cmVhZA==" }] });
  expect(result("toolu_shot")).toMatchObject({
    output: "Two views",
    images: [{ base64: "b25l" }, { base64: "dHdv" }],
  });
});

test("a steer taken in at the next step joins the running turn before it ends", () => {
  const said = replay(fixture("steer-tool-next"));
  const joined = position(said, (entry) => "steerSettled" in entry);
  expect(said[joined]).toEqual({ steerSettled: "steer-1", outcome: "joined" });
  expect(joined).toBeLessThan(position(said, (entry) => "turnEnded" in entry));
  expect(said.filter((entry) => "turnEnded" in entry)).toEqual([
    { turnEnded: "turn-1", end: expect.objectContaining({ outcome: "completed" }) },
  ]);
  expect(text(events(said, "text"))).toBe("first\n\nbanana");
});

test("a steer the running turn ended without runs as a turn of its own after it, which starts naming it", () => {
  const said = replay(fixture("steer-text-next"));
  const turns = said.flatMap((entry) =>
    "steerSettled" in entry || "turnEnded" in entry || "started" in entry ? [entry] : [],
  );
  const own = startedIn(said)[1];
  expect(turns).toEqual([
    { started: "turn-1" },
    { turnEnded: "turn-1", end: expect.objectContaining({ outcome: "completed" }) },
    { started: own, message: "steer-1" },
    { steerSettled: "steer-1", outcome: "later" },
    { turnEnded: own, end: expect.objectContaining({ outcome: "completed" }) },
  ]);
  const ownTurn = events(said, "text").filter((piece) => piece.turn === own);
  expect(text(ownTurn)).toBe("lamp");
});

test("Stop takes back a steer still waiting, which no turn took, and the turn ends cancelled", () => {
  const said = replay(fixture("interrupt"));
  const settled = said.flatMap((entry) =>
    "steerSettled" in entry || "turnEnded" in entry ? [entry] : [],
  );
  expect(settled).toEqual([
    { steerSettled: "steer-1", outcome: "not-taken" },
    { turnEnded: "turn-1", end: expect.objectContaining({ outcome: "cancelled" }) },
  ]);
  const command = events(said, "tool").filter(
    (event) => event.call === "toolu_0182gigAwaMQPJNyC8LgdhrZ",
  );
  expect(command.at(-1)?.report.status).toBe("failed");
});

/** Hand-built frames, carrying what the driver reads of each. */
test("Stop's receipt read after the stopped turn ended still takes the steer back to Matter", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.steered("s1", "steer-1");
  stream.interrupting();
  stream.read(frame.result(["p1"], "aborted_tools"));
  // Nothing is settled before the receipt says what Stop took back.
  expect(said).toEqual([{ started: "turn-1" }]);
  stream.interrupted(["s1"]);
  expect(said).toEqual([
    { started: "turn-1" },
    { steerSettled: "steer-1", outcome: "not-taken" },
    { turnEnded: "turn-1", end: expect.objectContaining({ outcome: "cancelled" }) },
  ]);
});

test("a steer Stop's receipt leaves waiting stays the engine's, to run as a turn of its own once its echo comes", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.steered("s1", "steer-1");
  stream.interrupting();
  stream.read(frame.result(["p1"], "aborted_tools"));
  stream.interrupted([]);
  expect(said).toEqual([
    { started: "turn-1" },
    { turnEnded: "turn-1", end: expect.objectContaining({ outcome: "cancelled" }) },
  ]);
  stream.read(frame.echo("s1"));
  expect(said.slice(2)).toEqual([
    { started: expect.any(String), message: "steer-1" },
    { steerSettled: "steer-1", outcome: "later" },
  ]);
});

test("a card main made joins the call Claude named on its request, before or after the call comes", () => {
  const { said, stream } = listening();
  const card = (id: string, call: string) => ({
    id,
    call: { engine: "claude" as const, call },
    owner: { id: "graph", title: "Graph" },
    tool: "matter_graph_chart",
    turn: null,
    shows: {
      card: {
        quark: { id: "graph", title: "Graph" },
        view: "chart",
        revision: "r1",
        caller: { kind: "matter-agent" as const, address: "matter-agent" },
        call: id,
        data: { input: {}, result: {} },
      },
    },
  });
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.read(frame.call("toolu_1", "mcp__matter__matter_graph_chart"));
  stream.underCall(card("c1", "toolu_1"));
  // Main's card can beat the engine's report of the call it names.
  stream.underCall(card("c2", "toolu_2"));
  expect(events(said, "under-call").map((event) => event.call)).toEqual(["toolu_1"]);
  stream.read(frame.call("toolu_2", "mcp__matter__matter_graph_chart"));
  expect(events(said, "under-call").map((event) => event.call)).toEqual(["toolu_1", "toolu_2"]);
  // A card main delivered after the call returned still joins it.
  stream.read(frame.call("toolu_4", "mcp__matter__matter_graph_chart"));
  stream.read(frame.returned("toolu_4"));
  stream.underCall(card("c4", "toolu_4"));
  expect(events(said, "under-call").map((event) => event.call)).toEqual([
    "toolu_1",
    "toolu_2",
    "toolu_4",
  ]);
  // A call another engine named is never one of Claude's, whatever its ID.
  stream.read(frame.call("toolu_3", "mcp__matter__matter_graph_chart"));
  stream.underCall({
    ...card("c3", "toolu_3"),
    call: { engine: "codex", call: "toolu_3", thread: "t" },
  });
  expect(events(said, "under-call")).toHaveLength(3);
});

test("a steer whose echo comes before Stop's receipt starts its turn only after the stopped turn's end", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.steered("s1", "steer-1");
  stream.interrupting();
  stream.read(frame.result(["p1"], "aborted_tools"));
  stream.read(frame.echo("s1"));
  stream.read(frame.call("c1", "Bash"));
  // Nothing after the held end is heard before it.
  expect(said).toEqual([{ started: "turn-1" }, { steerSettled: "steer-1", outcome: "later" }]);
  stream.interrupted([]);
  expect(said.slice(2)).toEqual([
    { turnEnded: "turn-1", end: expect.objectContaining({ outcome: "cancelled" }) },
    { started: expect.any(String), message: "steer-1" },
    { event: expect.objectContaining({ kind: "tool", call: "c1" }) },
  ]);
});

test("a Claude subagent's row names its model by its first reply a model wrote, and its effort by its call only where that model runs at it: a fork's, and one left out, stay unknown", () => {
  const { said, stream } = listening({
    modelOf: (id) =>
      id === "claude-sonnet-5-5"
        ? { name: "Sonnet 5.5", efforts: ["low", "medium", "high", "xhigh"] }
        : undefined,
  });
  const agent = (id: string, input: object) =>
    ({
      type: "assistant",
      uuid: randomUUID(),
      session_id: "s",
      parent_tool_use_id: null,
      message: { id: `m-${id}`, content: [{ type: "tool_use", id, name: "Agent", input }] },
    }) as unknown as SDKMessage;
  const started = (task: string, call: string) =>
    ({
      type: "system",
      subtype: "task_started",
      uuid: randomUUID(),
      session_id: "s",
      task_id: task,
      tool_use_id: call,
      description: `Task ${task}`,
    }) as unknown as SDKMessage;
  const reply = (parent: string, model: string) =>
    ({
      type: "assistant",
      uuid: randomUUID(),
      session_id: "s",
      parent_tool_use_id: parent,
      message: { id: `m-${randomUUID()}`, model, content: [{ type: "text", text: "on it" }] },
    }) as unknown as SDKMessage;
  stream.prompted("p1", "turn-1");
  stream.read(frame.echo("p1"));
  stream.read(agent("review", { effort: "xhigh", subagent_type: "feature-dev:code-reviewer" }));
  stream.read(started("t1", "review"));
  // A message Claude Code wrote itself names no model that answered.
  stream.read(reply("review", "<synthetic>"));
  stream.read(reply("review", "claude-sonnet-5-5"));
  stream.read(reply("review", "claude-sonnet-5-5"));
  stream.read(agent("plain", {}));
  stream.read(started("t2", "plain"));
  stream.read(reply("plain", "claude-new-model-9"));
  stream.read(agent("fork", { effort: "low", subagent_type: "fork" }));
  stream.read(started("t3", "fork"));
  stream.read(reply("fork", "claude-sonnet-5-5"));
  stream.read(agent("maxed", { effort: "max" }));
  stream.read(started("t4", "maxed"));
  stream.read(reply("maxed", "claude-sonnet-5-5"));
  expect(events(said, "subagent").map(({ call, runs }) => [call, runs])).toEqual([
    ["review", { engine: "claude" }],
    ["review", { engine: "claude", model: "Sonnet 5.5", effort: "Extra high" }],
    ["plain", { engine: "claude" }],
    // A model its list doesn't name reads as the API's id for it.
    ["plain", { engine: "claude", model: "claude-new-model-9" }],
    ["fork", { engine: "claude" }],
    ["fork", { engine: "claude", model: "Sonnet 5.5" }],
    // Asked for an effort its model doesn't run at, it shows none.
    ["maxed", { engine: "claude" }],
    ["maxed", { engine: "claude", model: "Sonnet 5.5" }],
  ]);
});

test("a model the API names is its own row of Claude Code's list, never the default row, whose resolved id is the default model's too", () => {
  const models = [
    {
      value: "default",
      displayName: "Default (recommended)",
      resolvedModel: "claude-opus-5-5",
      description: "",
    },
    {
      value: "opus",
      displayName: "Opus 5.5",
      resolvedModel: "claude-opus-5-5",
      description: "",
      supportsEffort: true,
      supportedEffortLevels: ["low", "high", "xhigh", "max"],
    },
    {
      value: "haiku",
      displayName: "Haiku 5.5",
      resolvedModel: "claude-haiku-5-5",
      description: "",
    },
  ] as ModelInfo[];
  expect(modelOf(models, "claude-opus-5-5")).toEqual({
    name: "Opus 5.5",
    efforts: ["low", "high", "xhigh", "max"],
  });
  expect(modelOf(models, "claude-haiku-5-5")).toEqual({ name: "Haiku 5.5", efforts: [] });
  expect(modelOf(models, "claude-unknown")).toBeUndefined();
});

test("Claude Code's list holds its models without its default row, and says which it runs unchosen by the row the default resolves to", () => {
  const models = (resolved: string) =>
    [
      {
        value: "default",
        displayName: "Default (recommended)",
        resolvedModel: resolved,
        description: "",
      },
      { value: "opus", displayName: "Opus 5.5", resolvedModel: "claude-opus-5-5", description: "" },
      {
        value: "haiku",
        displayName: "Haiku 5.5",
        resolvedModel: "claude-haiku-5-5",
        description: "",
        supportsEffort: true,
        supportedEffortLevels: ["low", "xhigh"],
      },
    ] as ModelInfo[];
  const stream = { fast: false, mode: "default", commands: [], isSkill: () => false };
  const options = (resolved: string, model = "default") =>
    catalogueOf(models(resolved), model, "default", stream as unknown as ClaudeStream).options;
  const model = options("claude-opus-5-5").find((option) => option.id === "model");
  expect(model?.values.map((value) => [value.value, value.name])).toEqual([
    ["opus", "Opus 5.5"],
    ["haiku", "Haiku 5.5"],
  ]);
  expect(model?.current).toBe("default");
  expect(model?.default).toBe("opus");
  // A default its list doesn't name says none.
  expect(options("claude-new-model-9").find((option) => option.id === "model")).not.toHaveProperty(
    "default",
  );
  // Efforts read as words, with no row for the model's own and no default, which Claude Code doesn't say.
  const effort = options("claude-opus-5-5", "haiku").find((option) => option.id === "effort");
  expect(effort?.values.map((value) => value.name)).toEqual(["Low", "Extra high"]);
  expect(effort).not.toHaveProperty("default");
});

test("a prompt whose replay echo never arrives still binds to Matter's own turn and ends it", () => {
  const { said, stream } = listening();
  replay(fixture("no-echo"), { said, stream });
  expect(startedIn(said)).toEqual(["turn-1"]);
  const answer = events(said, "text");
  expect(text(answer)).toBe("391");
  expect(answer.every((piece) => piece.turn === "turn-1")).toBe(true);
  expect(said.at(-1)).toMatchObject({
    turnEnded: "turn-1",
    end: { outcome: "completed", checkpoint: "86be49bd-fdb9-4b62-bb05-de310c2c1e33" },
  });
  expect(stream.busy).toBe(false);
  // A late replay echo for the same uuid is never treated as a remote message.
  stream.read(frame.echo("62654636-1fbb-41b0-a0e9-78962ea0235b"));
  expect(events(said, "remote-message")).toEqual([]);
  expect(startedIn(said)).toEqual(["turn-1"]);
});

test("a result naming an un-echoed prompt with no streamed work starts and ends Matter's turn", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read(frame.result(["p1"]));
  expect(startedIn(said)).toEqual(["turn-1"]);
  expect(said.at(-1)).toMatchObject({ turnEnded: "turn-1", end: { outcome: "completed" } });
  expect(stream.busy).toBe(false);
});

test("an un-echoed synthetic steer that runs as a later turn settles and ends via user_message_uuids", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read({
    type: "system",
    subtype: "status",
    status: "requesting",
    session_id: "s",
    uuid: randomUUID(),
    user_message_uuids: ["p1"],
  } as unknown as SDKMessage);
  expect(stream.steered("s1", "steer-1")).toBe(true);
  // First turn ends before taking s1; s1 runs as its own turn without a replay echo.
  stream.read(frame.result(["p1"]));
  stream.read({
    type: "system",
    subtype: "init",
    session_id: "s",
    uuid: randomUUID(),
    permissionMode: "default",
    skills: [],
    user_message_uuids: ["s1"],
  } as unknown as SDKMessage);
  stream.read(frame.result(["s1"]));
  expect(said.filter((entry) => "steerSettled" in entry)).toEqual([
    { steerSettled: "steer-1", outcome: "later" },
  ]);
  expect(startedIn(said)).toHaveLength(2);
  expect(said.filter((entry) => "turnEnded" in entry)).toHaveLength(2);
  expect(stream.busy).toBe(false);
});

test("a task-notification result without our uuid never steals a waiting prompt, nor does a remote human message", () => {
  const { said, stream } = listening();
  stream.prompted("p1", "turn-1");
  stream.read({
    ...(frame.result([]) as SDKResultMessage),
    origin: { kind: "task-notification" },
  } as unknown as SDKMessage);
  expect(startedIn(said)).toEqual([]);
  expect(stream.busy).toBe(true);
  const remoteUuid = randomUUID();
  stream.read({
    type: "user",
    uuid: remoteUuid,
    session_id: "s",
    parent_tool_use_id: null,
    isReplay: true,
    origin: { kind: "human" },
    message: { role: "user", content: [{ type: "text", text: "From phone" }] },
  });
  expect(events(said, "remote-message")).toEqual([
    { kind: "remote-message", message: remoteUuid, delta: "From phone" },
  ]);
  expect(startedIn(said)).not.toContain("turn-1");
});
