import { join, sep } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { EngineEvent } from "../src/agent/drivers/engine.ts";
import { cutAfter } from "../src/agent/drivers/pi.ts";
import {
  ENDPOINT_TOKEN,
  ENDPOINT_URL,
  gateAnswer,
  gateNotice,
} from "../src/agent/drivers/pi-gate.ts";
import { connect, framer, type PiRecord } from "../src/agent/drivers/pi-rpc.ts";
import {
  ended,
  NO_TURN,
  type PiTurns,
  presented,
  step,
  turnEnd,
} from "../src/agent/drivers/pi-turns.ts";

import { TOOL_NAME_HEADER, TOOL_NAME_META, TOOLS_FOLLOW_HEADER } from "../src/sdk/tool-names.ts";
import { loadGate, type Tool } from "./pi-gate.ts";

/** The folder a session works in. */
const FOLDER = join(sep, "work", "project");

const builtin = (name: string): Tool => ({ name, sourceInfo: { path: `builtin:${name}` } });
const tools = [builtin("read"), builtin("grep"), builtin("bash")];

describe("Matter's gate in Pi", () => {
  test("a mode refusal tells Pi why the command was blocked without blaming the person", async () => {
    const gate = await loadGate(tools);
    expect(
      (await gate.call("bash", async () => gateAnswer({ option: "decline", unasked: true })))
        .result,
    ).toEqual({ block: true, reason: "This conversation's mode doesn't allow it." });
  });

  test("a run whose sign-in Pi can't renew is told to Matter, as Pi's own code says it; any other failure, or none, isn't", async () => {
    const gate = await loadGate(tools);
    // Pi 1.5.0's ModelsError: a structured code beside its words.
    const failure = (code: string) =>
      Promise.reject(Object.assign(new Error("OAuth refresh failed for anthropic"), { code }));
    expect((await gate.starts("anthropic", () => failure("oauth"))).map(gateNotice)).toEqual([
      { gate: "matter", signIn: "failed", provider: "anthropic" },
    ]);
    expect(await gate.starts("anthropic", () => failure("auth"))).toEqual([]);
    expect(await gate.starts("anthropic", async () => ({ auth: { apiKey: "k" } }))).toEqual([]);
  });

  test("Pi's own reads run unasked; the same name from anyone else is asked", async () => {
    const gate = await loadGate(tools);
    expect(await gate.call("read", async () => "decline")).toEqual({
      result: undefined,
      asked: [],
    });
    const other = await loadGate([{ name: "read", sourceInfo: { path: "/x/ext.ts" } }]);
    expect((await other.call("read", async () => "allow")).asked).toHaveLength(1);
  });

  test("Pi's own tool search loads tools without asking; another extension's search still asks", async () => {
    const search = "tool_search";
    const gate = await loadGate([{ name: search, sourceInfo: { path: "builtin:tool-search" } }]);
    expect(await gate.call(search, async () => "decline")).toEqual({
      result: undefined,
      asked: [],
    });
    const other = await loadGate([{ name: search, sourceInfo: { path: "/other/search.js" } }]);
    expect((await other.call(search, async () => "decline")).result).toMatchObject({ block: true });
  });

  test("a command runs only on Matter's allow; anything else blocks it", async () => {
    const gate = await loadGate(tools);
    const allowed = await gate.call("bash", async () => "allow");
    expect(allowed).toEqual({
      result: undefined,
      asked: [{ gate: "matter", call: "call_1", tool: "bash", input: { command: "ls" } }],
    });
    expect((await gate.call("bash", async () => "decline:Too risky")).result).toEqual({
      block: true,
      reason: "The person declined this: Too risky",
    });
    for (const answer of [undefined, "decline", "Allow", "allow "])
      expect((await gate.call("bash", async () => answer)).result).toEqual({
        block: true,
        reason: "The person declined this.",
      });
    await expect(gate.call("bash", () => Promise.reject(new Error("closed")))).rejects.toThrow();
  });

  test("the private registered namespace identifies Matter without Pi supplying a URL", async () => {
    const tools: Tool[] = [];
    const gate = await loadGate(tools, {
      [ENDPOINT_URL]: "http://matter/",
      [ENDPOINT_TOKEN]: "t",
    });
    const namespace = gate.servers[0]?.[0];
    expect(namespace).toMatch(/^matter_[a-f0-9]{32}$/);
    tools.push({
      name: `mcp__${namespace}__window_open`,
      parameters: { [TOOL_NAME_META]: "matter_window_open" },
      sourceInfo: { path: "builtin:mcp" },
      namespace: { name: `mcp__${namespace}`, aliases: [namespace as string] },
    });
    expect(
      (await gate.call(`mcp__${namespace}__window_open`, async () => "allow")).asked[0]?.mcp,
    ).toEqual({
      server: "matter",
      tool: "matter_window_open",
    });
    tools.push({
      name: "mcp__matter__window_open",
      parameters: { [TOOL_NAME_META]: "matter_window_open" },
      sourceInfo: { path: "builtin:mcp" },
      namespace: { name: "mcp__matter", aliases: ["matter"], url: "http://matter/" },
    });
    expect(
      (await gate.call("mcp__matter__window_open", async () => "allow")).asked[0]?.mcp,
    ).toBeUndefined();
    const another = await loadGate([], { [ENDPOINT_URL]: "http://matter/", [ENDPOINT_TOKEN]: "t" });
    expect(another.servers[0]?.[0]).not.toBe(namespace);
  });

  test("Matter's endpoint has a private namespace, and its token leaves Pi's environment", async () => {
    const gate = await loadGate(tools, {
      [ENDPOINT_URL]: "http://127.0.0.1:9/mcp",
      [ENDPOINT_TOKEN]: "secret",
    });
    expect(gate.servers).toEqual([
      [
        expect.stringMatching(/^matter_[a-f0-9]{32}$/),
        {
          url: "http://127.0.0.1:9/mcp",
          headers: {
            Authorization: "Bearer secret",
            [TOOL_NAME_HEADER.name]: TOOL_NAME_HEADER.value,
            [TOOLS_FOLLOW_HEADER.name]: TOOLS_FOLLOW_HEADER.value,
          },
          exposure: "deferred",
          toolExposure: { matter_subagent_start: "direct" },
          // As long as Codex lets a call take: a wait's hour outlasts Pi's 60 s.
          timeout: 3_660,
        },
      ],
    ]);
    expect(process.env[ENDPOINT_TOKEN]).toBeUndefined();
    expect(process.env[ENDPOINT_URL]).toBeUndefined();
    expect(gate.commands).toEqual(["matter-gate"]);
  });

  test("a sanitized or hashed name keeps the endpoint's exact identity; missing identities block", async () => {
    const tools: Tool[] = [];
    const gate = await loadGate(tools, { [ENDPOINT_URL]: "http://matter/", [ENDPOINT_TOKEN]: "t" });
    const namespace = gate.servers[0]?.[0];
    const registered = (name: string, original?: unknown): Tool => ({
      name,
      parameters: { [TOOL_NAME_META]: original },
      sourceInfo: { path: "builtin:mcp" },
      namespace: { name: `mcp__${namespace}` },
    });
    // Pi's name need not retain any of the endpoint's name.
    for (const [name, original] of [
      ["hashed_write_37037aa7", "matter_call-lines_move"],
      ["sanitized_read", "matter_call-lines_read"],
    ] as const) {
      tools.push(registered(name, original));
      expect((await gate.call(name, async () => "allow")).asked[0]?.mcp).toEqual({
        server: "matter",
        tool: original,
      });
    }
    for (const original of [undefined, "", 3]) {
      tools.push(registered("unknown_cc5ff991", original));
      expect(await gate.call("unknown_cc5ff991", async () => "allow")).toMatchObject({
        result: { block: true },
        asked: [],
      });
      tools.pop();
    }
  });

  test("an unknown shortened tool in Matter's namespace is blocked before any approval", async () => {
    const tools: Tool[] = [];
    const gate = await loadGate(tools, { [ENDPOINT_URL]: "http://matter/", [ENDPOINT_TOKEN]: "t" });
    const namespace = gate.servers[0]?.[0];
    const name = `mcp__${namespace}__matter_ca_deadbeef`;
    tools.push({
      name,
      sourceInfo: { path: "builtin:mcp" },
      namespace: { name: `mcp__${namespace}` },
    });
    expect(await gate.call(name, async () => "allow")).toMatchObject({
      result: { block: true },
      asked: [],
    });
  });
});

describe("Pi's records", () => {
  test("split on LF alone, across chunks, keeping U+2028 inside strings", () => {
    const frame = framer();
    expect(frame('{"a":"x y"}\r\n{"b"')).toEqual({ lines: ['{"a":"x y"}'], dropped: 0 });
    expect(frame(":1}\n\n")).toEqual({ lines: ['{"b":1}'], dropped: 0 });
  });

  test("one too long to read is dropped whole, and the next still reads", () => {
    const frame = framer();
    const long = "x".repeat(64 * 1024 * 1024 + 1);
    expect(frame(long)).toEqual({ lines: [], dropped: 1 });
    expect(frame('more"}\n{"c":2}\n')).toEqual({ lines: ['{"c":2}'], dropped: 0 });
  });
});

describe("a fork's cut", () => {
  // root ← sys ← u1 ← a1 ← u2 ← a2 (the branch), and u1 ← old (abandoned)
  const entries = {
    leafId: "a2",
    entries: [
      { id: "root", type: "model_change" },
      { id: "sys", parentId: "root", type: "message", message: { role: "system" } },
      { id: "u1", parentId: "sys", type: "message", message: { role: "user" } },
      { id: "old", parentId: "u1", type: "message", message: { role: "assistant" } },
      { id: "a1", parentId: "u1", type: "message", message: { role: "assistant" } },
      { id: "u2", parentId: "a1", type: "message", message: { role: "user" } },
      { id: "a2", parentId: "u2", type: "message", message: { role: "assistant" } },
    ],
  };
  test("is before the person's next message on the branch", () => {
    expect(cutAfter(entries, "a1")).toBe("u2");
    expect(cutAfter(entries, "sys")).toBe("u1");
  });
  test("is nothing after the branch's last turn, and none for a point off the branch", () => {
    expect(cutAfter(entries, "a2")).toBeUndefined();
    expect(cutAfter(entries, "old")).toBeNull();
    expect(cutAfter(entries, "missing")).toBeNull();
  });
});

beforeAll(() => {
  delete process.env[ENDPOINT_URL];
  delete process.env[ENDPOINT_TOKEN];
});
afterAll(() => {
  delete process.env[ENDPOINT_URL];
  delete process.env[ENDPOINT_TOKEN];
});

describe("Pi's turns", () => {
  const run = (records: PiRecord[], prompted: string | null = "t1") => {
    let turns: PiTurns = { ...NO_TURN, prompted };
    const events: EngineEvent[] = [];
    for (const record of records) {
      const next = step(turns, record, FOLDER);
      turns = next.turns;
      events.push(...next.events);
    }
    return { turns, events };
  };
  const call = { type: "tool_execution_start", toolCallId: "call_0", toolName: "bash", args: {} };

  test("Pi trying its model again is the turn's state", () => {
    const { events } = run([
      { type: "agent_start" },
      { type: "auto_retry_start", attempt: 1, maxAttempts: 3, errorMessage: "fetch failed" },
    ]);
    // Pi says what failed only in words: what it hit is a problem.
    expect(events.filter((event) => event.kind !== "turn-started")).toEqual([
      { kind: "retrying", unreachable: false },
    ]);
  });

  test("a model using one call ID in two turns makes two calls", () => {
    const first = run([{ type: "agent_start" }, call]);
    const done = ended(first.turns, { outcome: "completed" });
    let turns: PiTurns = { ...done.turns, prompted: "t2" };
    const ids: string[] = [];
    for (const record of [{ type: "agent_start" }, call]) {
      const next = step(turns, record, FOLDER);
      turns = next.turns;
      for (const event of next.events) if (event.kind === "tool") ids.push(event.call);
    }
    const [firstCall] = ofTool(first.events);
    expect(firstCall).not.toBe(ids[0]);
  });

  test("a turn ends as its last answer stopped: failed with Pi's words, or cut at its length", () => {
    const answer = (stopReason: string, errorMessage?: string) => ({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason,
        ...(errorMessage ? { errorMessage } : {}),
        usage: { input: 3, output: 2 },
      },
    });
    const failed = run([{ type: "agent_start" }, answer("error", "401 Unauthorized")]);
    // Pi's answer failed: the model's failure, in Pi's words.
    expect(turnEnd(failed.turns, false)).toEqual({
      outcome: "failed",
      model: true,
      said: "401 Unauthorized",
      report: "401 Unauthorized",
    });
    const long = run([{ type: "agent_start" }, answer("length")]);
    expect(turnEnd(long.turns, false, "e1")).toEqual({
      outcome: "completed",
      limit: "length",
      usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
      checkpoint: "e1",
    });
    // Pi saying it aborted the run outweighs how the answer stopped.
    expect(turnEnd(long.turns, true).outcome).toBe("cancelled");
  });

  test("a run Pi starts of its own is a turn of its own, not the prompt's", () => {
    const own = run([{ type: "agent_start" }], null);
    expect(own.events).toMatchObject([{ kind: "turn-started", turn: expect.any(String) }]);
    expect(own.turns.turn).toBeTruthy();
    // A second connection mints a distinct turn ID.
    expect(run([{ type: "agent_start" }], null).turns.turn).not.toBe(own.turns.turn);
  });
});

const ofTool = (events: EngineEvent[]) =>
  events.flatMap((event) => (event.kind === "tool" ? [event.call] : []));

describe("Pi's connection", () => {
  it.effect("puts a response's mark between what Pi wrote before it and after", () =>
    Effect.gen(function* () {
      const written = yield* Deferred.make<string>();
      const output = yield* Deferred.make<void>();
      const connection = yield* connect({
        // Pi answers in one chunk: an event, the response, the run it starts.
        output: Stream.fromEffect(Deferred.await(output)).pipe(
          Stream.map(() =>
            new TextEncoder().encode(
              `{"type":"before"}\n{"id":"m0","type":"response","success":true,"data":{"disposition":"started"}}\n{"type":"agent_start"}\n`,
            ),
          ),
        ),
        write: (text) => Effect.asVoid(Deferred.succeed(written, String(text))),
        exited: Effect.never,
        track: Effect.void,
      });
      const asked = yield* connection
        .request({ type: "prompt" }, () => ({ type: "mark" }))
        .pipe(Effect.forkScoped);
      yield* Deferred.await(written);
      yield* Deferred.succeed(output, undefined);
      yield* Fiber.join(asked);
      const records = [
        ...(yield* Stream.runCollect(Stream.fromQueue(connection.records).pipe(Stream.take(3)))),
      ];
      expect(records.map((record) => record.type)).toEqual(["before", "mark", "agent_start"]);
    }).pipe(Effect.scoped),
  );

  it.effect("fails, never holds without end, once more records wait than Matter reads", () =>
    Effect.gen(function* () {
      const many = Array.from({ length: 4097 }, (_, n) => `{"type":"tick","n":${n}}\n`).join("");
      const written = yield* Deferred.make<void>();
      const connection = yield* connect({
        // Nothing reads the records until Pi has written them all.
        output: Stream.make(new TextEncoder().encode(many)).pipe(
          Stream.concat(Stream.fromEffect(Deferred.succeed(written, undefined)).pipe(Stream.drain)),
        ),
        write: () => Effect.void,
        exited: Effect.succeed({ code: 0, signal: null }),
        track: Effect.void,
      });
      yield* Deferred.await(written);
      const failure = yield* Effect.flip(Stream.runDrain(Stream.fromQueue(connection.records)));
      expect(failure).toMatchObject({
        _tag: "ENGINE_ENDED",
        message: "Pi wrote more than Matter could read",
      });
    }).pipe(Effect.scoped),
  );
});

test("Pi's steps read as what they do, never by the tool's own name", () => {
  expect(presented("grep", { pattern: "TODO", path: "src" }, FOLDER).title).toBe(
    "Search TODO in src",
  );
  expect(presented("find", { pattern: "*.md" }, FOLDER).title).toBe("Find *.md");
  expect(presented("ls", { path: "src" }, FOLDER).title).toBe("List src");
  expect(presented("ls", {}, FOLDER).title).toBe("List files");
  expect(presented("bash", {}, FOLDER).title).toBe("Run a command");
  expect(presented("read", {}, FOLDER).title).toBe("Read a file");
  // One name for one thing: Claude's same step reads so, with the magnifier.
  expect(presented("tool_search", { query: "quarks" }, FOLDER)).toMatchObject({
    title: "Find tools",
    toolKind: "search",
  });
});

test("Pi's steps name a path in the folder from the folder, as the other engines do, and keep the whole path to act on", () => {
  const notes = join(FOLDER, "src", "notes.md");
  const shown = join("src", "notes.md");
  expect(presented("read", { path: notes }, FOLDER)).toMatchObject({
    title: `Read ${shown}`,
    locations: [{ path: notes }],
  });
  expect(presented("write", { path: notes }, FOLDER).title).toBe(`Write ${shown}`);
  expect(presented("grep", { pattern: "TODO", path: join(FOLDER, "src") }, FOLDER).title).toBe(
    "Search TODO in src",
  );
  expect(presented("ls", { path: join(FOLDER, "src") }, FOLDER).title).toBe("List src");
  // Outside the folder, the path is the whole of it.
  const elsewhere = join(sep, "elsewhere", "notes.md");
  expect(presented("edit", { path: elsewhere }, FOLDER).title).toBe(`Edit ${elsewhere}`);
  // A call as it starts reads the same.
  const started = step(
    { ...NO_TURN, turn: "t1" },
    { type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: notes } },
    FOLDER,
  );
  expect(started.events).toMatchObject([{ kind: "tool", report: { title: `Read ${shown}` } }]);
});
