import { describe, expect, test } from "vitest";
import { CodexEvents } from "../src/agent/drivers/codex-events.ts";
import { failedTurn } from "../src/agent/drivers/codex-items.ts";
import type { EngineEvent } from "../src/agent/drivers/engine.ts";
import { CARD_META } from "../src/sdk/cards.ts";

import {
  endedIn,
  firstTurnOf,
  type Line,
  ofKind,
  recorded,
  replay,
  rootOf,
  startedIn,
  texts,
} from "./codex-replay.ts";

describe("Codex's notifications as Matter's events", () => {
  test("a turn's answer streams as deltas that add up to it once, marked final", () => {
    const { events, ended } = replay("answer");
    const text = ofKind(events, "text");
    expect(text.map((event) => event.delta).join("")).toBe("hi");
    expect(text.every((event) => event.final === true && event.turn === "turn-1")).toBe(true);
    // Its own message, sent under its client ID, isn't someone else's.
    expect(ofKind(events, "remote-message")).toEqual([]);
    expect(ofKind(events, "usage")).toEqual([{ kind: "usage", used: 24710, size: 332500 }]);
    expect(ended).toMatchObject({
      turn: "turn-1",
      end: {
        outcome: "completed",
        usage: { totalTokens: 24710, outputTokens: 5 },
        // Codex's own turn, which its fork cuts after.
        checkpoint: "01a17943-e7e0-7f32-bb36-ecb50c034364",
      },
    });
  });

  test("commentary isn't the answer, and reasoning summaries arrive as thoughts", () => {
    const { events } = replay("work");
    const said = texts(events);
    const finals = ofKind(events, "text").filter((event) => event.final);
    expect(new Set(finals.map((event) => event.message)).size).toBe(1);
    expect(said.get(finals[0]?.message ?? "")).toMatch(/notes\.txt/);
    expect(ofKind(events, "thought").map((event) => event.delta)).toEqual([
      "**Changing second patch**",
    ]);
  });

  test("a command the person declined ends declined, not failed", () => {
    const { events } = replay("ask");
    const call = "exec-1ed8ed2e-ef66-426e-9a6e-7631a55129c2";
    const reports = ofKind(events, "tool").filter((event) => event.call === call);
    expect(reports.at(-1)?.report.status).toBe("declined");
  });

  test("a command streams its output, and its completed output replaces what streamed", () => {
    const { events } = replay("work");
    const call = "exec-993e12a3-d3f5-4ceb-a517-13a4b9d3603c";
    const reports = ofKind(events, "tool").filter((event) => event.call === call);
    expect(reports[0]?.report).toMatchObject({
      title: "printf 'a\\nb\\n'; sleep 1; echo done",
      status: "in_progress",
      toolKind: "execute",
      input: `/bin/zsh -lc "printf 'a\\\\nb\\\\n'; sleep 1; echo done"`,
    });
    expect(ofKind(events, "tool-output")).toEqual([
      { kind: "tool-output", turn: "turn-1", call, chunk: "done\n" },
    ]);
    expect(reports.at(-1)?.report).toMatchObject({ status: "completed", output: "a\nb\ndone\n" });
  });

  test("a file change carries its diffs: a new file whole, an update hunk by hunk", () => {
    const { events } = replay("work");
    const edits = ofKind(events, "tool").filter((event) => event.report.toolKind === "edit");
    expect(edits.map((event) => event.report.diffs)).toEqual([
      [{ path: "/work/notes.txt", before: null, after: "one\ntwo\n" }],
      [{ path: "/work/notes.txt", before: null, after: "one\ntwo\n" }],
      [{ path: "/work/notes.txt", before: "one\ntwo\n", after: "one\nthree\n" }],
      [{ path: "/work/notes.txt", before: "one\ntwo\n", after: "one\nthree\n" }],
    ]);
    expect(edits.at(-1)?.report.status).toBe("completed");
  });

  test("an interrupted turn ends cancelled, and its late item is dropped and logged", () => {
    const { events, ended, logs } = replay("interrupt-compact", () => false, false);
    // The thread's total before it isn't known, so no usage is made up for it.
    expect(ended?.end).toEqual({ outcome: "cancelled" });
    expect(ofKind(events, "tool")).toEqual([]);
    expect(logs.some((line) => line.includes("exec-af325416"))).toBe(true);
  });

  test("a compaction Matter asked for runs as the engine's own turn, with its size before and after", () => {
    const lines = recorded("interrupt-compact");
    const table = new CodexEvents(rootOf(lines), "/work", false, () => {});
    table.starting("turn-1");
    table.begun("turn-1", firstTurnOf(lines));
    const events: EngineEvent[] = [];
    for (const line of lines) {
      // Matter asks once its own turn has ended.
      if (line.method === "turn/started" && events.length > 0) table.compacting(true);
      const taken = table.take(line.method, line.params);
      events.push(...taken.events);
      // The compaction's turn is the engine's: no end of Matter's comes of it.
      const end = endedIn(taken);
      if (end) expect(end.turn).toBe("turn-1");
    }
    expect(ofKind(events, "compaction")).toEqual([
      { kind: "compaction", turn: null, state: "running", trigger: "manual", before: 24799 },
      {
        kind: "compaction",
        turn: null,
        state: "done",
        trigger: "manual",
        before: 24799,
        after: 5870,
      },
    ]);
  });

  test("in plan mode the turn's plan is the proposal", () => {
    const { events } = replay("plan", () => false, false);
    const proposals = ofKind(events, "proposal");
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      turn: "turn-1",
      id: "01a1793c-acda-7112-910d-ee814b4977f5-plan",
    });
    expect(proposals[0]?.text).toMatch(/^# Add a README/);
  });

  test("a spawned subagent's work comes under its spawn's call, and it lives by its own turns", () => {
    const { events, logs } = replay("subagent-v1");
    const spawn = "exec-51fa19d6-e70e-4387-8a5a-ba2d80fcfd1b";
    expect(ofKind(events, "subagent")).toEqual([
      {
        kind: "subagent",
        call: spawn,
        state: "running",
        description: "Answer this question: what is 2+2?",
        runs: { engine: "codex", model: "gpt-5.6-luna", effort: "Low" },
      },
      { kind: "subagent", call: spawn, state: "done" },
    ]);
    const theirs = ofKind(events, "text").filter((event) => event.parent === spawn);
    expect(theirs.map((event) => event.delta).join("")).toBe("4");
    expect(theirs.every((event) => event.turn === "turn-1")).toBe(true);
    // Its prompt is a user message in its own thread, not someone else's in this one.
    expect(ofKind(events, "remote-message")).toEqual([]);
    expect(logs).toEqual([]);
  });

  test("a subagent's work stays the turn's that spawned it, after that turn ended and Codex began another", () => {
    const lines = recorded("subagent-v1");
    const root = rootOf(lines);
    const childStart = lines.findIndex(
      (line) => line.method === "turn/started" && line.params.threadId !== root,
    );
    const { table } = replay("subagent-v1", (line) => line === lines[childStart]);
    const take = (line: Line) => table.take(line.method, line.params).events;
    // The spawning turn ends, and Codex begins one of its own.
    const ended = lines.findLast((line) => line.method === "turn/completed");
    if (!ended) throw new Error("No end");
    take(ended);
    const own = { ...lines[0], params: { ...lines[0]?.params, turn: { id: "own-2" } } } as Line;
    take(own);
    take({
      method: "item/started",
      params: {
        threadId: root,
        turnId: "own-2",
        item: { type: "agentMessage", id: "own-msg", text: "" },
      },
    });
    const theirs = lines
      .slice(childStart)
      .filter(
        (line) => line.params.threadId !== root && line.method !== "account/rateLimits/updated",
      )
      .flatMap(take);
    const said = ofKind(theirs, "text");
    expect(said.map((event) => event.delta).join("")).toBe("4");
    expect(said.every((event) => event.turn === "turn-1")).toBe(true);
  });

  test("a card main made joins the call whose result names it, whichever comes first", () => {
    const lines = recorded("answer");
    const root = rootOf(lines);
    const table = new CodexEvents(root, "/work", true, () => {});
    table.starting("turn-1");
    table.begun("turn-1", firstTurnOf(lines));
    const card = {
      quark: { id: "graph", title: "Graph" },
      view: "chart",
      revision: "r1",
      caller: { kind: "matter-agent" as const, address: "matter-agent" },
      call: "call-1",
      data: { input: {}, result: {} },
    };
    const call = (id: string, named: string, server = "matter") =>
      table.take("item/completed", {
        threadId: root,
        turnId: firstTurnOf(lines),
        item: {
          type: "mcpToolCall",
          id,
          server,
          tool: "chart",
          status: "completed",
          arguments: {},
          result: { content: [], _meta: { [CARD_META]: named } },
          error: null,
        },
      }).events;
    // The card comes first, by its ID alone, then the call that names it.
    const shows = { card };
    const of = { owner: { id: "graph", title: "Graph" }, tool: "chart", turn: null };
    expect(table.underCall({ id: "c1", ...of, shows })).toEqual([]);
    expect(ofKind(call("item1", "c1"), "under-call")).toEqual([
      { kind: "under-call", call: "item1", id: "c1", shows },
    ]);
    // The call that names it first, then the card.
    expect(ofKind(call("item2", "c2"), "under-call")).toEqual([]);
    expect(table.underCall({ id: "c2", ...of, shows })).toEqual([
      { kind: "under-call", call: "item2", id: "c2", shows },
    ]);
    // Another server can't name one of main's cards.
    table.underCall({ id: "c3", ...of, shows });
    expect(ofKind(call("item3", "c3", "elsewhere"), "under-call")).toEqual([]);
  });

  test("a card main made joins the call Codex named on its request, once Codex reported that call in that thread, whichever comes first", () => {
    const lines = recorded("answer");
    const root = rootOf(lines);
    const turnId = firstTurnOf(lines);
    const logged: string[] = [];
    const table = new CodexEvents(root, "/work", true, (line) => logged.push(line));
    table.starting("turn-1");
    table.begun("turn-1", turnId);
    const shows = {
      card: {
        quark: { id: "terminal", title: "Terminal" },
        view: "proposal",
        revision: "r1",
        caller: { kind: "matter-agent" as const, address: "matter-agent" },
        call: "call-1",
        phase: "running" as const,
        data: { input: {} },
      },
    };
    const started = (id: string, server = "matter") =>
      table.take("item/started", {
        threadId: root,
        turnId,
        item: {
          type: "mcpToolCall",
          id,
          server,
          tool: "matter_terminal_propose",
          status: "inProgress",
          arguments: {},
          result: null,
          error: null,
        },
      }).events;
    const of = {
      owner: { id: "terminal", title: "Terminal" },
      tool: "matter_terminal_propose",
      turn: null,
    };
    const named = (id: string, call: string, thread = root) => ({
      id,
      call: { engine: "codex" as const, call, thread },
      ...of,
      shows,
    });
    // Main's card first: it waits for the call its request named.
    expect(table.underCall(named("c1", "exec-1"))).toEqual([]);
    expect(ofKind(started("exec-1"), "under-call")).toEqual([
      { kind: "under-call", call: "exec-1", id: "c1", shows },
    ]);
    // The call first: the card joins it at once, before the call answers.
    expect(ofKind(started("exec-2"), "under-call")).toEqual([]);
    expect(table.underCall(named("c2", "exec-2"))).toEqual([
      { kind: "under-call", call: "exec-2", id: "c2", shows },
    ]);
    // A call of another conversation's thread is never joined, reported or not.
    expect(table.underCall(named("c3", "exec-3", "another-thread"))).toEqual([]);
    expect(ofKind(started("exec-3"), "under-call")).toEqual([]);
    // Nor is another server's call, or another engine's.
    expect(table.underCall(named("c4", "exec-4"))).toEqual([]);
    expect(ofKind(started("exec-4", "elsewhere"), "under-call")).toEqual([]);
    expect(
      table.underCall({ id: "c5", call: { engine: "claude", call: "exec-2" }, ...of, shows }),
    ).toEqual([]);
    expect(logged.filter((line) => line.includes("not Codex's"))).toHaveLength(1);
  });

  test("a card that comes after its Codex call answered and the call's turn completed still joins that call", () => {
    const lines = recorded("answer");
    const root = rootOf(lines);
    const turnId = firstTurnOf(lines);
    const table = new CodexEvents(root, "/work", true, () => {});
    table.starting("turn-1");
    table.begun("turn-1", turnId);
    const item = (completed: boolean) => ({
      type: "mcpToolCall",
      id: "exec-1",
      server: "matter",
      tool: "matter_notes_add",
      status: completed ? "completed" : "inProgress",
      arguments: {},
      result: completed ? { content: [] } : null,
      error: null,
    });
    table.take("item/started", { threadId: root, turnId, item: item(false) });
    table.take("item/completed", { threadId: root, turnId, item: item(true) });
    const completed = lines.findLast((line) => line.method === "turn/completed");
    if (!completed) throw new Error("No end");
    expect(endedIn(table.take(completed.method, completed.params))).toBeDefined();
    // Main delivered the answer's card after Codex had the answer.
    const card = { id: "c1", owner: { id: "notes", title: "Notes" }, tool: "add", turn: null };
    const shows = { gluons: [] };
    const named = { engine: "codex" as const, call: "exec-1", thread: root };
    expect(table.underCall({ ...card, call: named, shows })).toEqual([
      { kind: "under-call", call: "exec-1", id: "c1", shows },
    ]);
  });

  test("a subagent's call named before Codex says it spawned that thread waits, and joins once the spawn and the call are reported there", () => {
    const lines = recorded("subagent-v1");
    const root = rootOf(lines);
    const itemOf = (line: Line) =>
      line.params.item as { type?: string; receiverThreadIds?: string[] } | undefined;
    const isSpawn = (line: Line) =>
      line.method === "item/started" && itemOf(line)?.type === "collabAgentToolCall";
    const spawnAt = lines.findIndex(isSpawn);
    const child = lines
      .slice(spawnAt)
      .map((line) => itemOf(line)?.receiverThreadIds?.[0])
      .find(Boolean);
    const childStart = lines.find(
      (line) => line.method === "turn/started" && line.params.threadId === child,
    );
    if (!child || !childStart) throw new Error("No spawn in the recording");
    const { table } = replay("subagent-v1", isSpawn);
    const card = { owner: { id: "notes", title: "Notes" }, tool: "add", turn: null };
    const shows = { gluons: [] };
    const named = (id: string, call: string, thread: string) => ({
      id,
      ...card,
      call: { engine: "codex" as const, call, thread },
      shows,
    });
    // The child's request comes first, naming a thread not seen yet; and one
    // naming a thread this session never spawns.
    expect(table.underCall(named("c1", "exec-child", child))).toEqual([]);
    expect(table.underCall(named("c2", "exec-other", "another-session"))).toEqual([]);
    const take = (line: Line) => table.take(line.method, line.params).events;
    for (const line of lines.slice(spawnAt, lines.indexOf(childStart) + 1))
      if (line.id === undefined) take(line);
    const call = (id: string, thread: string, turnId: string) =>
      ofKind(
        take({
          method: "item/started",
          params: {
            threadId: thread,
            turnId,
            item: {
              type: "mcpToolCall",
              id,
              server: "matter",
              tool: "matter_notes_add",
              status: "inProgress",
              arguments: {},
              result: null,
              error: null,
            },
          },
        } as Line),
        "under-call",
      );
    expect(call("exec-child", child, childStart.params.turn?.id ?? "")).toEqual([
      { kind: "under-call", call: "exec-child", id: "c1", shows },
    ]);
    // A call of the same ID in this session's own thread isn't the other's.
    const rootTurn = lines.find((line) => line.method === "turn/started")?.params.turn?.id ?? "";
    expect(call("exec-other", root, rootTurn)).toEqual([]);
  });

  test("a picture Codex generates, views or gets from an MCP tool is its step's, which reads as what it did", () => {
    const lines = recorded("answer");
    const root = rootOf(lines);
    const turnId = firstTurnOf(lines);
    const table = new CodexEvents(root, "/work", true, () => {});
    table.starting("turn-1");
    table.begun("turn-1", turnId);
    const report = (method: string, item: Record<string, unknown>) =>
      ofKind(table.take(method, { threadId: root, turnId, item }).events, "tool").at(-1)?.report;
    const generation = {
      type: "imageGeneration",
      id: "ig_1",
      status: "generating",
      revisedPrompt: "A lighthouse at dawn, in watercolour",
      result: "",
      failure: null,
    };
    expect(report("item/started", generation)).toEqual({
      status: "in_progress",
      title: "Generate an image",
      toolKind: "other",
      input: "A lighthouse at dawn, in watercolour",
    });
    expect(
      report("item/completed", {
        ...generation,
        status: "completed",
        result: "iVBORw0K",
        savedPath: "/home/codex/generated_images/ig_1.png",
      }),
    ).toMatchObject({ status: "completed", images: [{ base64: "iVBORw0K", made: true }] });
    // Out of quota, it fails, saying so.
    expect(
      report("item/completed", {
        ...generation,
        id: "ig_2",
        status: "failed",
        failure: { type: "usageLimitExceeded", limitId: "images", resetsAt: null },
      }),
    ).toMatchObject({ status: "failed", output: expect.any(String) });
    expect(
      report("item/completed", { type: "imageView", id: "iv_1", path: "/work/a.png" }),
    ).toMatchObject({ toolKind: "read", images: [{ path: "/work/a.png" }] });
    // Only a picture it generated is one it made.
    expect(
      report("item/completed", { type: "imageView", id: "iv_2", path: "/work/b.png" })?.images,
    ).toEqual([{ path: "/work/b.png" }]);
    expect(
      report("item/completed", {
        type: "mcpToolCall",
        id: "mcp_1",
        server: "browser",
        tool: "screenshot",
        status: "completed",
        arguments: {},
        result: {
          content: [
            { type: "text", text: "The page" },
            { type: "image", data: "c2hvdA==", mimeType: "image/png" },
          ],
        },
        error: null,
      }),
    ).toMatchObject({ output: "The page", images: [{ base64: "c2hvdA==" }] });
  });

  test("a Codex subagent's row takes what its own thread runs on, read from Codex as it becomes known, over what its spawn asked", () => {
    // Codex sends no start of a subagent's thread, so its settings are read.
    const runsOf = (fixture: string) => {
      const lines = recorded(fixture);
      const root = rootOf(lines);
      const read: string[] = [];
      const late: EngineEvent[] = [];
      const reads: (() => void)[] = [];
      const table = new CodexEvents(root, "/work", true, () => {}, {
        readThread: (thread, receive) => {
          read.push(thread);
          reads.push(() =>
            late.push(...receive({ model: "gpt-6.1-sol", reasoningEffort: "high" })),
          );
        },
        modelName: (id) => (id === "gpt-6.1-sol" ? "GPT-6.1-Sol" : undefined),
        late: (event) => late.push(event),
      });
      table.starting("turn-1");
      table.begun("turn-1", firstTurnOf(lines));
      const events: EngineEvent[] = [];
      for (const line of lines)
        if (line.id === undefined) events.push(...table.take(line.method, line.params).events);
      for (const receive of reads) receive();
      const children = new Set(
        lines.flatMap((line) =>
          line.params.threadId && line.params.threadId !== root ? [line.params.threadId] : [],
        ),
      );
      expect(read).toEqual([...children]);
      return ofKind([...events, ...late], "subagent").flatMap((event) =>
        event.runs ? [event.runs] : [],
      );
    };
    const own = { engine: "codex", model: "GPT-6.1-Sol", effort: "High" };
    expect(runsOf("subagent-v1")).toEqual([
      { engine: "codex", model: "gpt-5.6-luna", effort: "Low" },
      own,
    ]);
    expect(runsOf("subagent-v2")).toEqual([{ engine: "codex" }, own]);
  });

  test("a subagent's running turn is known from its start to its end, for the person's stop", () => {
    const lines = recorded("subagent-v2");
    const call = "call_c2b4c7dace56438e80c3aca6916ba474";
    const table = new CodexEvents(rootOf(lines), "/work", true, () => {});
    table.starting("turn-1");
    table.begun("turn-1", firstTurnOf(lines));
    const seen: unknown[] = [];
    for (const line of lines) {
      if (line.id !== undefined) continue;
      table.take(line.method, line.params);
      const now = table.subagentRunning(call);
      if (JSON.stringify(seen.at(-1)) !== JSON.stringify(now)) seen.push(now);
    }
    expect(seen).toEqual([
      {
        threadId: "01a1793f-8c52-7041-aab2-cf8d913e1712",
        turnId: "01a1793f-8cb7-7742-9789-c0882cf8097e",
      },
      undefined,
    ]);
  });

  test("a subagent the activity started is that activity's call, and ends once", () => {
    const { events } = replay("subagent-v2");
    const call = "call_c2b4c7dace56438e80c3aca6916ba474";
    expect(ofKind(events, "tool").find((event) => event.call === call)?.report.title).toBe(
      "Math answer",
    );
    expect(ofKind(events, "subagent")).toEqual([
      {
        kind: "subagent",
        call,
        state: "running",
        description: "Math answer",
        runs: { engine: "codex" },
      },
      { kind: "subagent", call, state: "done" },
    ]);
    expect(texts(events.filter((event) => "parent" in event && event.parent === call))).toEqual(
      new Map([["msg_0a2bf542f0cca538016adf8d36a7588191b4fe59ecf868c032", "4"]]),
    );
  });

  test("the plan's steps, as the turn updates them", () => {
    const { table, root } = replay("answer", (line) => line.method === "item/started");
    const turnId = "01a17943-e7e0-7f32-bb36-ecb50c034364";
    const { events } = table.take("turn/plan/updated", {
      threadId: root,
      turnId,
      explanation: null,
      plan: [
        { step: "Read", status: "completed" },
        { step: "Write", status: "inProgress" },
      ],
    });
    expect(events).toEqual([
      {
        kind: "plan",
        turn: "turn-1",
        steps: [
          { content: "Read", status: "completed" },
          { content: "Write", status: "in_progress" },
        ],
      },
    ]);
  });

  test("a message typed in another client of the session reaches Matter as theirs", () => {
    const { table, root } = replay("answer", (line) => line.method === "item/started");
    const { events } = table.take("item/started", {
      threadId: root,
      turnId: "01a17943-e7e0-7f32-bb36-ecb50c034364",
      item: {
        type: "userMessage",
        id: "u-2",
        clientId: null,
        content: [{ type: "text", text: "and?" }],
      },
    });
    expect(events).toEqual([{ kind: "remote-message", message: "u-2", delta: "and?" }]);
  });

  test("the engine's warnings and advisories go to the log, and a retry is the turn's state", () => {
    const { table, root, logs } = replay("answer", (line) => line.method === "item/started");
    const running = "01a17943-e7e0-7f32-bb36-ecb50c034364";
    // A retry of a turn that ended, arriving late, tells the person nothing.
    const late = table.take("error", {
      threadId: root,
      turnId: "t-ended",
      willRetry: true,
      error: { message: "Reconnecting 3/5" },
    });
    expect(late.events).toEqual([]);
    const notices = [
      table.take("warning", { threadId: root, message: "Under-development features enabled." }),
      table.take("configWarning", { summary: "Unknown key", details: "in config.toml" }),
      table.take("deprecationNotice", { summary: "`foo` is deprecated.", details: null }),
      table.take("model/rerouted", {
        threadId: root,
        turnId: "01a17943-e7e0-7f32-bb36-ecb50c034364",
        fromModel: "gpt-6-luna",
        toModel: "gpt-5.6-luna",
        reason: "highRiskCyberActivity",
      }),
      table.take("error", {
        threadId: root,
        turnId: running,
        willRetry: true,
        error: {
          message: "Reconnecting 1/5",
          codexErrorInfo: { httpConnectionFailed: { httpStatusCode: null } },
        },
      }),
      // Each attempt says so again, as the turn's state: this one was answered, with an error.
      table.take("error", {
        threadId: root,
        turnId: running,
        willRetry: true,
        error: {
          message: "Reconnecting 2/5",
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } },
        },
      }),

      // One it won't retry ends the turn, which says why.
      table.take("error", {
        threadId: root,
        turnId: "t",
        willRetry: false,
        error: { message: "Gone" },
      }),
    ].flatMap((taken) => taken.events);
    // The reroute, and each retry as the turn's state: whether Codex couldn't
    // reach its service, as its error says. None of what Codex said reaches the person.
    expect(notices.map((event) => event.kind)).toEqual(["notice", "retrying", "retrying"]);
    expect(notices.filter((event) => event.kind === "retrying")).toEqual([
      { kind: "retrying", unreachable: true },
      { kind: "retrying", unreachable: false },
    ]);
    for (const said of [
      "Under-development",
      "Unknown key",
      "config.toml",
      "`foo`",
      "Reconnecting",
      "502",
    ]) {
      expect(notices.some((event) => event.kind === "notice" && event.text.includes(said))).toBe(
        false,
      );
      expect(logs.some((line) => line.includes(said))).toBe(true);
    }
  });

  test("a turn Codex fails names the cause its own code gives, and keeps its words for the log", () => {
    const causes = new Map<unknown, string | undefined>([
      ["serverOverloaded", "overloaded"],
      ["usageLimitExceeded", "usageLimit"],
      ["rateLimitExceeded", "rateLimited"],
      ["contextWindowExceeded", "contextFull"],
      ["unauthorized", "signedOut"],
      [{ httpConnectionFailed: { httpStatusCode: 502 } }, undefined],
      [undefined, undefined],
    ]);
    for (const [codexErrorInfo, cause] of causes) {
      const { table, stopped } = replay("answer", (line) => line.method === "turn/completed");
      const params = stopped?.params as { threadId: string; turn: { id: string } };
      const { events } = table.take("turn/completed", {
        threadId: params.threadId,
        turn: {
          id: params.turn.id,
          status: "failed",
          error: {
            message: "unexpected status 503",
            additionalDetails: "request id: req_7",
            ...(codexErrorInfo === undefined ? {} : { codexErrorInfo }),
          },
        },
      });
      expect(ofKind(events, "turn-ended").map((event) => event.end)).toEqual([
        {
          outcome: "failed",
          ...(cause ? { cause } : {}),
          // Codex couldn't reach its model, its sign-in, or a code Matter
          // doesn't name: in Codex's words.
          ...(typeof codexErrorInfo === "object"
            ? { model: true, said: "unexpected status 503" }
            : cause === "signedOut" || cause === undefined
              ? { said: "unexpected status 503" }
              : {}),
          report: [
            "unexpected status 503",
            "request id: req_7",
            ...(codexErrorInfo === undefined ? [] : [JSON.stringify(codexErrorInfo)]),
          ].join("\n"),
        },
      ]);
    }
  });

  test("a turn the engine begins while Matter's is on its way stays the engine's own", () => {
    const lines = recorded("interrupt-compact");
    const compaction = lines.slice(
      lines.findIndex((line, at) => at > 0 && line.method === "turn/started"),
    );
    const table = new CodexEvents(rootOf(lines), "/work", false, () => {});
    table.starting("turn-1");
    const meanwhile = compaction.flatMap((line) => table.take(line.method, line.params).events);
    // Nothing of the turn is said until Codex says which turn is Matter's.
    expect(ofKind(meanwhile, "compaction")).toEqual([]);
    const answered = table.begun("turn-1", "matters-own-turn");
    expect(ofKind(answered.events, "compaction").map((event) => event.turn)).toEqual([null, null]);
    expect(startedIn(answered)).toBe("turn-1");
    expect(endedIn(answered)).toBeUndefined();
    expect(table.codexTurnOf("turn-1")).toBe("matters-own-turn");
  });

  test("a turn Codex begins itself is Matter's to run from its first item, under Codex's ID, and ends as any", () => {
    const lines = recorded("answer");
    const own = firstTurnOf(lines);
    const table = new CodexEvents(rootOf(lines), "/work", true, () => {});
    const taken = lines.map((line) => table.take(line.method, line.params));
    expect(taken.flatMap((each) => startedIn(each) ?? [])).toEqual([own]);
    const claim = taken.findIndex((each) => startedIn(each));
    expect(lines[claim]?.method).toBe("item/started");
    expect(taken.slice(0, claim).flatMap((each) => each.events)).toEqual([]);
    const events = taken.flatMap((each) => each.events);
    // Typed in another client, its message starts it.
    expect(ofKind(events, "remote-message")).toHaveLength(1);
    expect(ofKind(events, "text").map((event) => [event.turn, event.delta])).toEqual([[own, "hi"]]);
    expect(taken.map(endedIn).find(Boolean)).toEqual({
      turn: own,
      end: expect.objectContaining({ outcome: "completed" }),
    });
    expect(table.codexTurnOf(own)).toBeUndefined();
  });

  test("a turn another client began while Matter's was refused is the engine's own, claimed as it replays", () => {
    const lines = recorded("answer");
    const table = new CodexEvents(rootOf(lines), "/work", true, () => {});
    table.starting("turn-9");
    const meanwhile = lines.slice(0, 4).map((line) => table.take(line.method, line.params));
    expect(meanwhile.flatMap((each) => each.events)).toEqual([]);
    const released = table.notStarting("turn-9");
    expect(startedIn(released)).toBe(firstTurnOf(lines));
    expect(ofKind(released.events, "remote-message")).toHaveLength(1);
  });

  test("a turn Codex begins only to compact stays outside any turn", () => {
    const lines = recorded("interrupt-compact");
    const compaction = lines.slice(
      lines.findIndex((line, at) => at > 0 && line.method === "turn/started"),
    );
    const table = new CodexEvents(rootOf(lines), "/work", false, () => {});
    const taken = compaction.map((line) => table.take(line.method, line.params));
    expect(taken.some((each) => startedIn(each))).toBe(false);
    const events = taken.flatMap((each) => each.events);
    expect(ofKind(events, "compaction").map((event) => event.turn)).toEqual([null, null]);
  });

  test("a turn held until Codex answers says its words in Codex's order once it's Matter's", () => {
    const lines = recorded("work").slice(0, -1);
    const said = (taken: ReturnType<CodexEvents["take"]>[]) =>
      ofKind(
        taken.flatMap((each) => each.events),
        "text",
      ).map((event) => [event.message, event.delta]);
    // Bound before its first word, as when Codex's answer comes first.
    const bound = new CodexEvents(rootOf(lines), "/work", true, () => {});
    bound.starting("turn-1");
    bound.begun("turn-1", firstTurnOf(lines));
    const straight = said(lines.map((line) => bound.take(line.method, line.params)));
    // Held to its last word: no message under Matter's client ID claims it,
    // so it waits whole for Codex's answer, and then says itself.
    const held = new CodexEvents(rootOf(lines), "/work", true, () => {});
    held.starting("another-turn");
    expect(said(lines.map((line) => held.take(line.method, line.params)))).toEqual([]);
    const replayed = said([held.begun("another-turn", firstTurnOf(lines))]);
    expect(replayed).toEqual(straight);
    expect(new Set(replayed.map(([message]) => message)).size).toBe(2);
  });

  test("Matter's turn is known by its message's client ID before Codex answers", () => {
    const lines = recorded("answer");
    const table = new CodexEvents(rootOf(lines), "/work", true, () => {});
    table.starting("turn-1");
    const taken = lines.map((line) => table.take(line.method, line.params));
    expect(taken.map(startedIn).find(Boolean)).toBe("turn-1");
    const said = ofKind(
      taken.flatMap((each) => each.events),
      "text",
    );
    expect(said.map((event) => [event.turn, event.delta])).toEqual([["turn-1", "hi"]]);
    expect(taken.map(endedIn).find(Boolean)?.turn).toBe("turn-1");
    expect(table.begun("turn-1", firstTurnOf(lines))).toEqual({ events: [] });
  });

  test("a turn Matter sent that never began leaves the turns that did the engine's own", () => {
    const lines = recorded("interrupt-compact");
    const compaction = lines.slice(
      lines.findIndex((line, at) => at > 0 && line.method === "turn/started"),
    );
    const table = new CodexEvents(rootOf(lines), "/work", false, () => {});
    table.starting("turn-1");
    for (const line of compaction) table.take(line.method, line.params);
    const released = table.notStarting("turn-1");
    expect(ofKind(released.events, "compaction").map((event) => event.turn)).toEqual([null, null]);
    expect(startedIn(released)).toBeUndefined();
  });

  test("every turn that completes is reported, a subagent's too", () => {
    const lines = recorded("subagent-v1");
    const table = new CodexEvents(rootOf(lines), "/work", true, () => {});
    table.starting("turn-1");
    table.begun("turn-1", firstTurnOf(lines));
    const closed = lines.flatMap((line) => table.take(line.method, line.params).closed ?? []);
    expect(closed).toEqual([
      "01a1793f-0ec8-7a32-aa60-0c86ac50cb93",
      "01a1793e-f5fb-7493-a0ed-0a4afad6ba00",
    ]);
  });

  test("an MCP call says which server's tool it is, as Codex named them", () => {
    const { table, root } = replay("answer", () => true);
    const [event] = ofKind(
      table.take("item/completed", {
        threadId: root,
        turnId: firstTurnOf(recorded("answer")),
        item: {
          type: "mcpToolCall",
          id: "named",
          server: "matter",
          tool: "matter_graph_chart",
          status: "completed",
          arguments: { days: 7 },
          result: { content: [], structuredContent: null },
          error: null,
        },
      }).events,
      "tool",
    );
    expect(event?.report.mcp).toEqual({ server: "matter", tool: "matter_graph_chart" });
  });

  test("the plan's limits: each update replaces its limit's reading, a reached one cleared too", () => {
    const table = new CodexEvents("thread", "/work", true, () => {});
    const window = (usedPercent: number) => ({
      usedPercent,
      windowDurationMins: 10080,
      resetsAt: 1793617187,
    });
    const codexLimit = {
      limitId: "codex",
      limitName: null,
      primary: window(7),
      secondary: null,
      rateLimitReachedType: null,
    };
    expect(
      table.limitsRead({ rateLimits: codexLimit, rateLimitsByLimitId: { codex: codexLimit } }),
    ).toEqual([
      {
        kind: "quota",
        reading: {
          state: "ok",
          extraUsage: false,
          windows: [
            {
              id: "codex:primary",
              label: "7-day",
              short: "7d",
              scope: "plan",
              usedPercent: 7,
              resetsAt: 1793617187000,
            },
          ],
        },
      },
    ]);
    const update = (rateLimits: object) => table.take("account/rateLimits/updated", { rateLimits });
    expect(update({ ...codexLimit, primary: window(9) }).events).toMatchObject([
      { kind: "quota", reading: { state: "ok", windows: [{ usedPercent: 9 }] } },
    ]);
    // The same reading again says nothing.
    expect(update({ ...codexLimit, primary: window(9) }).events).toEqual([]);
    expect(
      update({ ...codexLimit, primary: window(100), rateLimitReachedType: "rate_limit_reached" })
        .events,
    ).toMatchObject([{ kind: "quota", reading: { state: "reached" } }]);
    // Reached no longer: the limit's next reading says so.
    expect(update({ ...codexLimit, primary: window(3) }).events).toMatchObject([
      { kind: "quota", reading: { state: "ok", windows: [{ usedPercent: 3 }] } },
    ]);
  });
});

/** What a request turned into, as a card. */

describe("Codex's failed attempts that end on HTTP 429", () => {
  /** The answer recording up to its end, which then fails on Codex's last
   * attempts' HTTP 429, after the plan's limit read as `reached` or not. */
  const endedOn429 = (planReached: boolean) => {
    const { table, root } = replay("answer", (line) => line.method === "turn/completed");
    const window = {
      usedPercent: planReached ? 100 : 40,
      windowDurationMins: 300,
      resetsAt: 1_800_000_000,
    };
    table.take("account/rateLimits/updated", {
      rateLimits: {
        limitId: "codex",
        limitName: null,
        primary: window,
        secondary: null,
        rateLimitReachedType: planReached ? "rate_limit_reached" : null,
      },
    });
    const [completed] = recorded("answer").filter((line) => line.method === "turn/completed");
    const turn = completed?.params.turn;
    if (!turn) throw new Error("The recording has no turn end");
    const error = {
      message: "exceeded retry limit, last status: 429 Too Many Requests",
      codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
      additionalDetails: null,
    };
    return ofKind(
      table.take("turn/completed", { threadId: root, turn: { ...turn, status: "failed", error } })
        .events,
      "turn-ended",
    ).map((event) => event.end);
  };

  test("one that ended on another status stays the model's", () => {
    const end = failedTurn({
      message: "exceeded retry limit, last status: 500",
      codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 500 } },
    } as never);
    expect(end).toMatchObject({ outcome: "failed", model: true });
    expect(end).not.toHaveProperty("cause");
  });

  test("with no sign of the plan's limit, it is busy for now, not the model's", () => {
    expect(endedOn429(false)).toEqual([
      expect.objectContaining({ outcome: "failed", cause: "rateLimited" }),
    ]);
    expect(endedOn429(false)[0]).not.toHaveProperty("model");
  });

  test("with the plan's limit reached, it is the usage limit, with its reset", () => {
    expect(endedOn429(true)).toEqual([
      expect.objectContaining({
        outcome: "failed",
        cause: "usageLimit",
        resetsAt: 1_800_000_000_000,
      }),
    ]);
  });
});
