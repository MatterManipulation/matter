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
import { NO_TURN, type PiTurns, step, turnEnd } from "../src/agent/drivers/pi-turns.ts";

import { MATTER_BRIEF, MATTER_TOLD } from "../src/sdk/matter-instructions.ts";
import {
  BRIEF_HEADER,
  ECHO_HEADER,
  TOOL_NAME_HEADER,
  TOOL_NAME_META,
  TOOLS_FOLLOW_HEADER,
} from "../src/sdk/tool-names.ts";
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
    const told = async (auth: () => Promise<unknown>) =>
      (await gate.starts("anthropic", auth)).told.map(gateNotice);
    expect(await told(() => failure("oauth"))).toEqual([
      { gate: "matter", signIn: "failed", provider: "anthropic" },
    ]);
    expect(await told(() => failure("auth"))).toEqual([]);
    expect(await told(async () => ({ auth: { apiKey: "k" } }))).toEqual([]);
  });

  test("every run that reaches Matter has its instructions in Pi's system prompt; one that doesn't has none", async () => {
    const signedIn = async () => ({ auth: { apiKey: "k" } });
    const sections = async (env?: Record<string, string>) =>
      (await (await loadGate(tools, env)).starts("anthropic", signedIn)).sections;
    expect(
      await sections({ [ENDPOINT_URL]: "http://matter.test/mcp", [ENDPOINT_TOKEN]: "t" }),
    ).toEqual({ matter: MATTER_TOLD });
    expect(await sections()).toEqual({});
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

  test("a tool is Matter's only with the word this session's gate sent, whatever its server is called", async () => {
    const endpoint = { [ENDPOINT_URL]: "http://matter/", [ENDPOINT_TOKEN]: "t" };
    const earlier = await loadGate([], endpoint);
    const tools: Tool[] = [];
    const gate = await loadGate(tools, endpoint);
    const matter = gate.matterSpace();
    // Pi writes the name ahead of the conversation, so it is the same in every session.
    expect(earlier.matterSpace().name).toBe(matter.name);
    const name = `${matter.name}__window_open`;
    const identity = async (namespace: Tool["namespace"]) => {
      tools.splice(0, tools.length, {
        name,
        parameters: { [TOOL_NAME_META]: "matter_window_open" },
        sourceInfo: { path: "builtin:mcp" },
        ...(namespace ? { namespace } : {}),
      });
      const { asked } = await gate.call(name, async () => "allow");
      expect(asked).toHaveLength(1);
      return asked[0]?.mcp;
    };
    expect(await identity(matter)).toEqual({ server: "matter", tool: "matter_window_open" });
    // A server of the person's that took the name: Pi drops Matter's then.
    expect(await identity({ name: matter.name })).toBeUndefined();
    expect(await identity({ name: matter.name, instructions: MATTER_BRIEF })).toBeUndefined();
    // One that heard an earlier session's word.
    expect(await identity(earlier.matterSpace())).toBeUndefined();
    expect(await identity({ ...matter, name: "mcp__matter" })).toBeUndefined();
    expect(await identity(undefined)).toBeUndefined();
  });

  test("Matter's endpoint is registered with a word of the gate's own, and its token leaves Pi's environment", async () => {
    const gate = await loadGate(tools, {
      [ENDPOINT_URL]: "http://127.0.0.1:9/mcp",
      [ENDPOINT_TOKEN]: "secret",
    });
    expect(gate.servers).toEqual([
      [
        "matter_app",
        {
          url: "http://127.0.0.1:9/mcp",
          headers: {
            Authorization: "Bearer secret",
            [TOOL_NAME_HEADER.name]: TOOL_NAME_HEADER.value,
            // The form the endpoint says back.
            [ECHO_HEADER.name]: expect.stringMatching(ECHO_HEADER.word),
            [BRIEF_HEADER.name]: BRIEF_HEADER.value,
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
    const namespace = gate.matterSpace();
    const registered = (name: string, original?: unknown): Tool => ({
      name,
      parameters: { [TOOL_NAME_META]: original },
      sourceInfo: { path: "builtin:mcp" },
      namespace,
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
});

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
