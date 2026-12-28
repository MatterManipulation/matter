import { expect, test, vi } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { type ConversationMatch, findAcross, findRows } from "../src/ui/conversation/find.ts";
import { rowsOf } from "../src/ui/conversation/flow.ts";
import type { Row } from "../src/ui/conversation/flow-types.ts";

/** How many line diffs ran: their cost grows with the square of an edit's changes. */
const diffed = vi.hoisted(() => ({ count: 0 }));
vi.mock("diff", async (original) => {
  const real = await original<typeof import("diff")>();
  return {
    ...real,
    diffArrays: (...args: unknown[]) => {
      diffed.count += 1;
      return Reflect.apply(real.diffArrays, undefined, args);
    },
  };
});

test("words are found whatever their case, each match as where it starts and ends", () => {
  expect(findAcross(["Fixed the Clock, then the clock again"], "clock")).toEqual([
    { start: [0, 10], end: [0, 15] },
    { start: [0, 26], end: [0, 31] },
  ]);
});

test("a match runs across the pieces words are drawn in, as across a bold word", () => {
  // "Switched **load()** to parseConfig", drawn as three text nodes.
  const pieces = ["Switched ", "load()", " to parseConfig"];
  expect(findAcross(pieces, "d load")).toEqual([{ start: [0, 7], end: [1, 4] }]);
  // A match that ends where a piece ends ends in that piece, not at the next one's start.
  expect(findAcross(pieces, "load()")).toEqual([{ start: [1, 0], end: [1, 6] }]);
});

test("nothing is found for nothing but spaces, and matches never overlap", () => {
  expect(findAcross(["anything"], "   ")).toEqual([]);
  expect(findAcross(["aaaa"], "aa")).toEqual([
    { start: [0, 0], end: [0, 2] },
    { start: [0, 2], end: [0, 4] },
  ]);
});

test("data Find names only the row and folds holding each match, skipping note previews", () => {
  const rows: Row[] = [
    {
      kind: "matter",
      key: "note",
      entry: {
        kind: "message",
        id: "note",
        at: 0,
        text: "[needle](https://example.com)\n\nneedle",
        from: { kind: "matter" },
        delivery: { state: "accepted", turn: "t" },
      },
    },
    {
      kind: "agent",
      key: "answer",
      at: 1,
      author: undefined,
      turn: "t",
      ordinal: 1,
      parts: [{ kind: "text", key: "reply", turn: "t", text: "a **needle**" }],
      fold: {
        summary: [],
        steps: [
          {
            kind: "tool",
            key: "call",
            work: [],
            call: {
              kind: "tool",
              id: "call",
              at: 1,
              turn: "t",
              title: "Run checks",
              status: "completed",
              toolKind: "execute",
              output: "\u001b[32mneedle\u001b[0m",
            },
          },
        ],
      },
    },
  ];
  expect(findRows(rows, "needle")).toEqual([
    { row: "note", record: "note", nth: 0, folds: ["message:note"] },
    { row: "note", record: "note", nth: 1, folds: ["message:note"] },
    { row: "answer", record: "call", nth: 0, folds: ["turn:answer", "step:call"] },
    { row: "answer", record: "reply", nth: 0, folds: [] },
  ]);
  expect(findRows(rows, "needle", "hideAll").filter((match) => match.record === "call")).toEqual(
    [],
  );
  expect(findRows(rows, "https://example.com")).toEqual([]);
});

test("data Find names a thought's own fold, and only the thought's", () => {
  const rows: Row[] = [
    {
      kind: "agent",
      key: "answer",
      at: 1,
      author: undefined,
      turn: "t",
      ordinal: 1,
      parts: [{ kind: "text", key: "reply", turn: "t", text: "a needle" }],
      fold: { summary: [], steps: [{ kind: "thought", key: "th", text: "a needle" }] },
    },
  ];
  expect(findRows(rows, "needle")).toEqual([
    { row: "answer", record: "th", nth: 0, folds: ["turn:answer", "thought:th"] },
    { row: "answer", record: "reply", nth: 0, folds: [] },
  ]);
});

test("Markdown is parsed as drawn, while a tool's input keeps its literal marks", () => {
  const rows: Row[] = [
    {
      kind: "agent",
      key: "a",
      at: 0,
      author: undefined,
      turn: "t",
      ordinal: 1,
      parts: [
        {
          kind: "text",
          key: "r",
          turn: "t",
          text: "An &amp; entity, a \\*literal\\*, a [reference][id], and em**phas**is.\n\n[id]: https://hidden.example\n\n```txt\n**literal code**\n```",
        },
        {
          kind: "tool",
          key: "c",
          work: [],
          call: {
            kind: "tool",
            id: "c",
            at: 0,
            turn: "t",
            title: "Edit",
            status: "completed",
            input: "**literal input**",
            diffs: [{ path: "visible.patch", before: "old word", after: "new word" }],
            output: "hidden output",
          },
        },
      ],
    },
  ];
  for (const text of [
    "An & entity",
    "*literal*",
    "reference",
    "emphasis",
    "**literal code**",
    "**literal input**",
    "visible.patch",
    "old word",
    "new word",
  ])
    expect(findRows(rows, text), text).toHaveLength(1);
  for (const text of ["https://hidden.example", "hidden output"])
    expect(findRows(rows, text), text).toEqual([]);
});

test("Find leaves child work out of both ordinary calls and subagent rows", () => {
  const child = {
    kind: "tool" as const,
    key: "child",
    call: {
      kind: "tool" as const,
      id: "child",
      at: 1,
      turn: "t",
      title: "Inspect",
      status: "completed" as const,
      subagent: { description: "Inspect", state: "done" as const },
    },
    work: [
      {
        kind: "text" as const,
        key: "report",
        turn: "t",
        text: "Visible summary\n\nPanel-only detail",
      },
    ],
  };
  for (const part of [child, { kind: "subagents" as const, key: "children", calls: [child] }]) {
    const rows: Row[] = [
      {
        kind: "agent",
        key: "row",
        at: 1,
        turn: "t",
        author: undefined,
        ordinal: 1,
        parts: [part],
      },
    ];
    expect(findRows(rows, "Panel-only")).toEqual([]);
    expect(findRows(rows, "Inspect")).toHaveLength(1);
  }
});

test("each edit is diffed once however many queries Find is asked, as the person types", () => {
  const edited = (index: number): Row => ({
    kind: "agent",
    key: `a${index}`,
    at: index,
    author: undefined,
    turn: `t${index}`,
    ordinal: index,
    parts: [
      {
        kind: "tool",
        key: `c${index}`,
        work: [],
        call: {
          kind: "tool",
          id: `c${index}`,
          at: index,
          turn: `t${index}`,
          title: "Edit",
          status: "completed",
          diffs: [{ path: `file${index}.ts`, before: `old ${index}`, after: `new ${index}` }],
        },
      },
    ],
  });
  const rows = [edited(1), edited(2), edited(3)];
  const before = diffed.count;
  for (const query of ["n", "ne", "new"]) expect(findRows(rows, query)).toHaveLength(3);
  expect(diffed.count - before).toBe(3);
});

test("Find searches what was said and done, never Matter's own status lines", () => {
  const entries: AgentEntry[] = [
    {
      kind: "message",
      id: "m",
      at: 0,
      text: "Fix the scheduler",
      from: { kind: "person" },
      delivery: { state: "accepted", turn: "t" },
    },
    { kind: "start", id: "s", at: 0, turn: "t" },
    {
      kind: "tool",
      id: "c1",
      at: 1,
      turn: "t",
      title: "Read scheduler.ts",
      status: "completed",
      toolKind: "read",
    },
    {
      kind: "plan",
      id: "p",
      at: 2,
      turn: "t",
      steps: [{ content: "Patch the timer", status: "completed" }],
    },
    { kind: "reply", id: "r", at: 3, turn: "t", text: "Found the bug" },
    { kind: "turn", id: "t", at: 5_000, outcome: "completed" },
    {
      kind: "compaction",
      id: "k",
      at: 6_000,
      turn: null,
      state: "done",
      before: 182_000,
      after: 23_000,
      trigger: "manual",
    },
    { kind: "note", id: "n1", at: 7_000, text: "Effort is back to its default", tone: "info" },
    { kind: "note", id: "n2", at: 8_000, text: "The quark couldn't be reached", tone: "problem" },
    { kind: "turn", id: "limit", at: 9_000, outcome: "failed", cause: { kind: "usageLimit" } },
  ];
  const rows = rowsOf(entries);
  const found = (query: string) => findRows(rows, query).length;
  // What the person and the agent said and did.
  expect(found("scheduler")).toBeGreaterThan(0);
  expect(found("Found the bug")).toBe(1);
  expect(found("Patch the timer")).toBe(1);
  // A failure's sentence is searched: it may be the only place its words are.
  expect(found("couldn't be reached")).toBe(1);
  // Matter's own status lines are not.
  for (const status of [
    "Worked for",
    "Context compacted",
    "182k",
    "Effort is back",
    "Limit reached",
  ])
    expect(found(status), status).toBe(0);
});

test("data Find walks a finished turn's done plan where it is drawn, above the answer, and a running or unfinished one last", () => {
  const row = (status: "completed" | "in_progress"): Row => ({
    kind: "agent",
    key: "turn",
    at: 1,
    author: undefined,
    turn: "t",
    ordinal: 1,
    parts: [
      {
        kind: "tool",
        key: "call",
        work: [],
        call: {
          kind: "tool",
          id: "call",
          at: 1,
          turn: "t",
          title: "Run the release build",
          status: "completed",
          toolKind: "execute",
        },
      },
      { kind: "text", key: "reply", turn: "t", text: "The release build passed." },
    ],
    plan: {
      kind: "plan",
      id: "plan",
      at: 2,
      turn: "t",
      steps: [{ content: "Start the release build", status }],
    },
  });
  const order = (found: ConversationMatch[]) => found.map((match) => match.record);
  expect(order(findRows([row("completed")], "release build"))).toEqual(["call", "plan", "reply"]);
  expect(
    order(findRows([row("completed")], "release build", "showAll", undefined, new Set(), "turn")),
  ).toEqual(["call", "reply", "plan"]);
  expect(order(findRows([row("in_progress")], "release build"))).toEqual(["call", "reply", "plan"]);
});

test("a script an agent wrote is never found: its step says what happened and opens to nothing", () => {
  const step = (tool: string): AgentEntry => ({
    kind: "tool",
    id: tool,
    at: 1,
    turn: "t",
    title: tool,
    toolKind: "other",
    status: "completed",
    input: '{ "script": "needle" }',
    output: "needle",
    mcp: { server: "matter", tool },
  });
  const found = (tool: string) => findRows(rowsOf([step(tool)]), "needle").length;
  expect(found("matter_windows")).toBeGreaterThan(0);
  for (const tool of ["matter_script", "matter_schedule_set", "matter_schedules"])
    expect(found(tool), tool).toBe(0);
});
