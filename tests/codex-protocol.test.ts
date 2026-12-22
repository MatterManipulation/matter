import { describe, expect, test } from "vitest";
import {
  commandIn,
  commandsOf,
  mentionedSkills,
  skillsOf,
} from "../src/agent/drivers/codex-commands.ts";
import { CodexEvents } from "../src/agent/drivers/codex-events.ts";
import { failedTurn } from "../src/agent/drivers/codex-items.ts";
import type { EngineEvent } from "../src/agent/drivers/engine.ts";
import { CARD_META } from "../src/sdk/cards.ts";
import { PROBE_SKILL } from "./codex-fixtures.ts";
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

  test("a message to a finished subagent leaves it finished until its own next turn", () => {
    const lines = recorded("subagent-v2");
    const root = rootOf(lines);
    const { table, logs } = replay(
      "subagent-v2",
      (line) => line.method === "turn/completed" && line.params.threadId === root,
    );
    const call = "call_c2b4c7dace56438e80c3aca6916ba474";
    const threadId = "01a1793f-8c52-7041-aab2-cf8d913e1712";
    const sibling = { threadId: "sibling", turnId: "sibling-turn" };
    const parent = { threadId: root, turnId: firstTurnOf(lines) };
    table.take("item/completed", {
      ...parent,
      item: {
        type: "subAgentActivity",
        id: "spawn",
        kind: "started",
        agentThreadId: sibling.threadId,
        agentPath: "/root/sibling",
      },
    });
    table.take("turn/started", {
      threadId: sibling.threadId,
      turn: { id: sibling.turnId, status: "inProgress", error: null },
    });
    for (const sender of [sibling, parent]) {
      const item = {
        type: "subAgentActivity",
        id: `message-${sender.threadId}`,
        kind: "interacted",
        agentThreadId: threadId,
        agentPath: "/root/math_answer",
      };
      expect(table.take("item/completed", { ...sender, item }).events).toEqual([]);
      expect(table.subagentRunning(call)).toBeUndefined();
    }
    const turn = { id: "followup", status: "inProgress", error: null };
    expect(table.take("turn/started", { threadId, turn }).events).toEqual([
      { kind: "subagent", call, state: "running" },
    ]);
    expect(table.subagentRunning(call)).toEqual({ threadId, turnId: turn.id });
    expect(
      table.take("turn/completed", { threadId, turn: { ...turn, status: "interrupted" } }).events,
    ).toEqual([{ kind: "subagent", call, state: "stopped" }]);
    expect(table.subagentRunning(call)).toBeUndefined();
    expect(logs).toEqual([]);
  });

  test("subagent completion after its parent turn ends still settles the row, and child-to-root activity is ignored", () => {
    const lines = recorded("subagent-v2");
    const root = rootOf(lines);
    const parentTurn = firstTurnOf(lines);
    const childThread = "01a1793f-8c52-7041-aab2-cf8d913e1712";
    const childTurn = "01a1793f-8cb7-7742-9789-c0882cf8097e";
    const { table, logs } = replay(
      "subagent-v2",
      (line) =>
        line.method === "item/started" &&
        (line.params.item as { type?: string; kind?: string } | undefined)?.type ===
          "subAgentActivity" &&
        (line.params.item as { kind?: string } | undefined)?.kind === "completed",
    );
    // Child messaging back to /root reports agentThreadId = root; never a dropped subagent.
    expect(
      table.take("item/completed", {
        threadId: childThread,
        turnId: childTurn,
        item: {
          type: "subAgentActivity",
          id: "call_child_to_root",
          kind: "interacted",
          agentThreadId: root,
          agentPath: "/root",
        },
      }).events,
    ).toEqual([]);
    // Parent turn completes while the child's own turn is still running.
    const parentEnd = lines.findLast(
      (line) => line.method === "turn/completed" && line.params.threadId === root,
    );
    if (!parentEnd) throw new Error("No parent turn/completed");
    table.take(parentEnd.method, parentEnd.params);
    // While the child turn is live on its own thread, a stale/late completion on the ended
    // parent turn does not cut the child short; the child's own turn/completed settles it.
    const lateItem = {
      threadId: root,
      turnId: parentTurn,
      item: {
        type: "subAgentActivity",
        id: "subagent-completed-late",
        kind: "completed",
        agentThreadId: childThread,
        agentPath: "/root/math_answer",
      },
    };
    expect(table.take("item/started", lateItem).events).toEqual([]);
    const childEnd = lines.find(
      (line) => line.method === "turn/completed" && line.params.threadId === childThread,
    );
    if (!childEnd) throw new Error("No child turn/completed");
    expect(table.take(childEnd.method, childEnd.params).events).toEqual([
      { kind: "subagent", call: "call_c2b4c7dace56438e80c3aca6916ba474", state: "done" },
    ]);
    // Duplicate item/completed arriving after child turn/completed is ignored without dropping.
    expect(table.take("item/completed", lateItem).events).toEqual([]);
    expect(logs).toEqual([]);
  });

  test("late completion and interruption settle a spawn even without its own turn notifications", () => {
    const lines = recorded("subagent-v2");
    const root = rootOf(lines);
    const { table, logs } = replay(
      "subagent-v2",
      (line) => line.method === "turn/started" && line.params.threadId !== root,
    );
    const call = "call_c2b4c7dace56438e80c3aca6916ba474";
    const turnId = firstTurnOf(lines);
    table.take("turn/completed", {
      threadId: root,
      turn: { id: turnId, status: "completed", error: null },
    });
    const report = (kind: "completed" | "interrupted") =>
      table.take("item/completed", {
        threadId: root,
        turnId,
        item: {
          type: "subAgentActivity",
          id: `late-${kind}`,
          kind,
          agentThreadId: "01a1793f-8c52-7041-aab2-cf8d913e1712",
          agentPath: "/root/math_answer",
        },
      }).events;
    expect(report("completed")).toEqual([{ kind: "subagent", call, state: "done" }]);
    expect(report("interrupted")).toEqual([{ kind: "subagent", call, state: "stopped" }]);
    expect(logs).toEqual([]);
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

  test("a retry reports whether the service was unreachable, and ignores late or final errors", () => {
    const { table, root } = replay("answer", (line) => line.method === "item/started");
    const running = "01a17943-e7e0-7f32-bb36-ecb50c034364";
    const retry = (turnId: string, willRetry: boolean, codexErrorInfo?: unknown) =>
      table.take("error", {
        threadId: root,
        turnId,
        willRetry,
        error: {
          message: "Reconnecting",
          ...(codexErrorInfo === undefined ? {} : { codexErrorInfo }),
        },
      }).events;
    expect(retry("t-ended", true)).toEqual([]);
    expect(retry(running, true, { httpConnectionFailed: { httpStatusCode: null } })).toEqual([
      { kind: "retrying", unreachable: true },
    ]);
    expect(retry(running, true, { responseStreamDisconnected: { httpStatusCode: 502 } })).toEqual([
      { kind: "retrying", unreachable: false },
    ]);
    expect(retry("t", false)).toEqual([]);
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

describe("Codex's commands", () => {
  const listed = (skills: object[]) => skillsOf({ data: [{ skills }] } as never);

  test("skills are offered after Codex's own commands: enabled ones, each once, none named as one of Codex's", () => {
    const skill = (name: string, more: object = {}) => ({
      name,
      description: `${name}, in full`,
      path: `/skills/${name}/SKILL.md`,
      enabled: true,
      ...more,
    });
    const skills = listed([
      skill("tdd", { shortDescription: "Red, green, refactor" }),
      skill("pdf:pdf", { interface: { shortDescription: "Read PDFs" } }),
      skill("off", { enabled: false }),
      skill("review"),
      skill("tdd"),
    ]);
    expect(commandsOf(skills).map((command) => [command.name, command.description])).toEqual([
      ["review", expect.any(String)],
      ["review-branch", expect.any(String)],
      ["review-commit", expect.any(String)],
      ["compact", expect.any(String)],
      ["tdd", "Red, green, refactor"],
      ["pdf:pdf", "Read PDFs"],
    ]);
  });

  test("skills read as skills where they're named, and $name anywhere in the words carries the skill, as Codex's own box sends it", () => {
    const skills = listed([
      { ...PROBE_SKILL },
      { ...PROBE_SKILL, name: "pdf:pdf", path: "/skills/pdf/SKILL.md" },
    ]);
    expect(
      commandsOf(skills)
        .filter((command) => command.skill)
        .map((each) => each.name),
    ).toEqual(["matter-probe", "pdf:pdf"]);
    const mentioned = (text: string) => mentionedSkills([{ kind: "text", text }], skills);
    expect(mentioned("Read it with $pdf:pdf, then $matter-probe.")).toEqual([
      { type: "skill", name: "matter-probe", path: PROBE_SKILL.path },
      { type: "skill", name: "pdf:pdf", path: "/skills/pdf/SKILL.md" },
    ]);
    // A price, a name Codex doesn't offer, or a $ inside a word carries none.
    expect(mentioned("It costs $5, try $nothing or a$matter-probe")).toEqual([]);
  });

  test("a typed command runs as Codex runs it; other words are words", () => {
    const skills = listed([{ ...PROBE_SKILL }]);
    const typed = (text: string) => commandIn([{ kind: "text", text }], skills);
    expect(typed("/review")).toEqual({ kind: "review", target: { type: "uncommittedChanges" } });
    expect(typed("  /review only the tests")).toEqual({
      kind: "review",
      target: { type: "custom", instructions: "only the tests" },
    });
    expect(typed("/review-branch main")).toEqual({
      kind: "review",
      target: { type: "baseBranch", branch: "main" },
    });
    expect(typed("/review-commit 3d58b04")).toEqual({
      kind: "review",
      target: { type: "commit", sha: "3d58b04", title: null },
    });
    expect(typed("/review-branch")).toMatchObject({ kind: "incomplete" });
    expect(typed("/compact")).toEqual({ kind: "compact" });
    expect(typed("/matter-probe now")).toEqual({
      kind: "skill",
      input: [
        { type: "text", text: "$matter-probe now", text_elements: [] },
        { type: "skill", name: "matter-probe", path: PROBE_SKILL.path },
      ],
    });
    expect(typed("/nothing-codex-offers")).toBeUndefined();
    expect(typed("review")).toBeUndefined();
    expect(
      commandIn(
        [
          { kind: "text", text: "/review" },
          { kind: "image", mimeType: "image/png", data: "AA" },
        ],
        skills,
      ),
    ).toBeUndefined();
  });
});
