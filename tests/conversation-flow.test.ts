import { expect, test } from "vitest";
import { publicEntries } from "../src/agent/public-agent.ts";
import { keepEntry } from "../src/agent/view.ts";
import type { Entry, ToolEntry } from "../src/home/transcript.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { CONTINUE_TEXT, continueId } from "../src/sdk/cut-off.ts";
import { FIRST_OPEN_GREETING_ID } from "../src/sdk/first-open-greeting.ts";
import { MATTER_TOOL_TITLES, MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { maybeUnread } from "../src/ui/conversation/entry-facts.ts";
import { liveRowOf, rowsOf as publicRows } from "../src/ui/conversation/flow.ts";
import type { Part } from "../src/ui/conversation/flow-types.ts";
import { shownParts, stepsSummary } from "../src/ui/conversation/folding.ts";
import { sentMessageLead } from "../src/ui/conversation/glide.ts";
import { liveStep, resultRepeats, sameParts } from "../src/ui/conversation/parts.ts";
import { appShown, askedLines, pendingAsks } from "../src/ui/conversation/requests.ts";
import {
  askedOf,
  ENDED_WORDS,
  findCall,
  revealed,
  subagentEntries,
} from "../src/ui/conversation/subagent-reading.ts";
import { type QuarkTools, stepOf } from "../src/ui/conversation/tool-steps.ts";
import {
  clockTime,
  shortTookTime,
  tookTime,
  turnAnnouncement,
  turnMarks,
  workedTime,
} from "../src/ui/conversation/turn-lines.ts";
import { taskLine, workGroups, workSentence } from "../src/ui/conversation/work-sentences.ts";
import { agentThinking, shortPaths, zenLine } from "../src/ui/conversation/work-status.ts";
import { finishSteps, twentySteps } from "./fixtures/running-steps.ts";

const toolPart = (call: ToolEntry) => ({ kind: "tool" as const, key: call.id, call, work: [] });

const rowsOf = (entries: readonly Entry[]) => publicRows(publicEntries(entries));

const tool = (
  id: string,
  title: string,
  status: ToolEntry["status"],
  toolKind?: ToolEntry["toolKind"],
  mcp?: ToolEntry["mcp"],
): ToolEntry => ({
  kind: "tool",
  engine: "claude",
  id,
  at: 1,
  turn: "t1",
  title,
  status,
  ...(toolKind ? { toolKind } : {}),
  ...(mcp ? { mcp } : {}),
});
/** A call of Matter's endpoint's tool `name`, as its engine named it. */
const onMatter = (tool: string) => ({ server: "matter", tool });

/** The quarks' tools as Matter's page finds them: by the exact name Matter serves each under. */
const quarkTools: QuarkTools = (name) =>
  name === "matter_tasks_add"
    ? { title: "Add a task", quark: "Tasks", icon: "tasks.svg" }
    : undefined;

test("a two-word quark tool uses its manifest identity in direct and forwarded steps", () => {
  const named = { title: "Create a project", quark: "Projects", icon: "projects.svg" };
  const tools: QuarkTools = (name) =>
    name === "matter_projects_create_project" ? named : undefined;
  const expected = {
    label: named.title,
    owner: { kind: "quark", quark: named.quark, icon: named.icon },
  };
  expect(stepOf({ title: "x", mcp: onMatter("matter_projects_create_project") }, tools)).toEqual(
    expected,
  );
  const forwarded = (operation: string) =>
    stepOf(
      {
        title: "x",
        mcp: onMatter(MATTER_TOOLS.quarkCall),
        input: JSON.stringify({ quark: "projects", operation }),
      },
      tools,
    );
  // Forwarded, the agent names it as it does everywhere: the end of the tool's own name.
  expect(forwarded("create_project")).toEqual(expected);
  // The name in the quark's code is no tool's: the call was refused, and reads as Matter's own.
  expect(forwarded("createProject").owner).toEqual({ kind: "matter" });
  expect(
    stepOf({ title: "x", mcp: onMatter("matter_projects_createProject") }, tools).owner,
  ).toEqual({ kind: "matter" });
});

test("a step reads as what it does, and says whose tool it is, as its engine said", () => {
  // Matter's own tools by their catalog title, whatever the engine titled the call.
  const preview = { title: MATTER_TOOLS.htmlPreview, mcp: onMatter(MATTER_TOOLS.htmlPreview) };
  expect(stepOf(preview)).toEqual({
    label: MATTER_TOOL_TITLES[MATTER_TOOLS.htmlPreview],
    owner: { kind: "matter" },
  });
  // A quark's tool by its operation's title, with its quark's icon.
  expect(stepOf({ title: "x", mcp: onMatter("matter_tasks_add") }, quarkTools)).toEqual({
    label: "Add a task",
    owner: { kind: "quark", quark: "Tasks", icon: "tasks.svg" },
  });
  // A call through Matter's quark call reads as the quark's tool it reached,
  // and as Matter's own when its input doesn't say which.
  const reached = (input: string) =>
    stepOf({ title: "x", mcp: onMatter(MATTER_TOOLS.quarkCall), input }, quarkTools);
  expect(reached('{"quark":"tasks","operation":"add","input":{"text":"Tea"}}')).toEqual({
    label: "Add a task",
    owner: { kind: "quark", quark: "Tasks", icon: "tasks.svg" },
  });
  for (const input of ['{"quark":"tasks","operation":"ad', '{"quark":"tasks"}'])
    expect(reached(input)).toEqual({
      label: MATTER_TOOL_TITLES[MATTER_TOOLS.quarkCall],
      owner: { kind: "matter" },
    });
  // One Matter served that no quark has now reads by its own name, as Matter's.
  expect(stepOf({ title: "x", mcp: onMatter("matter_gone_add") }, quarkTools)).toEqual({
    label: "gone add",
    owner: { kind: "matter" },
  });
  // Another server's tool by its own name, words apart.
  const aws = { server: "aws-staging", tool: "aws___call_aws" };
  expect(stepOf({ title: "mcp__aws-staging__aws___call_aws", mcp: aws })).toEqual({
    label: "aws call aws",
    owner: { kind: "server", server: "aws-staging" },
  });
  // A title that looks like one of Matter's tools is only words: the engine didn't say it is one.
  expect(stepOf({ title: `mcp__matter__${MATTER_TOOLS.windows}` })).toEqual({
    label: `mcp__matter__${MATTER_TOOLS.windows}`,
    owner: { kind: "engine" },
  });
  // The engine's own title says what the call does; a subagent, what it was sent to do.
  expect(stepOf({ title: "Count lines in notes.txt" })).toEqual({
    label: "Count lines in notes.txt",
    owner: { kind: "engine" },
  });
  expect(
    stepOf({ title: "Agent", subagent: { description: "Count files", state: "running" } }).label,
  ).toBe("Count files");
});

test("the agent's output between two messages is one row, in the order it came", () => {
  const entries: Entry[] = [
    { kind: "user", id: "u1", at: 1, text: "go", delivery: { state: "accepted", turn: "t1" } },
    { kind: "agent", engine: "claude", id: "a1", at: 1, turn: "t1", text: "Looking." },
    tool("s:1", "Read a.ts", "completed", "read"),
    { kind: "agent", engine: "claude", id: "a2", at: 1, turn: "t1", text: "Found it." },
    { kind: "turn", id: "t1", at: 1, engine: "claude", outcome: "completed" },
    { kind: "user", id: "u2", at: 1, text: "again", delivery: { state: "unknown", turn: "t2" } },
    {
      kind: "turn",
      id: "t2",
      at: 1,
      engine: "claude",
      outcome: "interrupted",
      reason: "Projects stopped",
    },
    { kind: "note", id: "n1", at: 1, text: "A new session", tone: "divider" },
  ];
  expect(
    rowsOf(entries).map((row) =>
      row.kind === "agent"
        ? [
            ...(row.fold ? row.fold.steps.map((part) => `folded ${part.kind}`) : []),
            ...row.parts.map((part) => part.kind),
          ]
        : row.kind === "compaction"
          ? [row.kind]
          : row.kind === "fork"
            ? [row.kind, row.entry.from.title]
            : row.kind === "subagent-ended"
              ? [row.kind, row.end.state]
              : [row.kind, row.kind === "line" ? row.text : row.entry.text],
    ),
  ).toEqual([
    ["user", "go"],
    // The turn ended with an answer: what led to it folds above it.
    ["folded text", "folded tool", "text"],
    // A clean end says nothing; an interrupted one says what ended it.
    ["user", "again"],
    ["line", expect.stringContaining("Projects stopped")],
    ["line", "A new session"],
  ]);
});

test("a failed call stays its own row between runs of calls", () => {
  const [row] = rowsOf([
    tool("s:1", "Read a.ts", "completed", "read"),
    tool("s:2", "Read b.ts", "failed", "read"),
    tool("s:3", "npm test", "in_progress", "execute"),
    tool("s:4", "Read c.ts", "completed", "read"),
  ]);
  // Keyed by its first call, so the line keeps its place as later calls join.
  expect(row?.kind === "agent" && row.parts.map((part) => [part.kind, part.key])).toEqual([
    ["tool", "s:1"],
    ["tool", "s:2"],
    ["tools", "s:3"],
  ]);
});

test("one call alone stays itself, and words and thinking keep their places between calls", () => {
  const thought = (id: string): Entry => ({
    kind: "thought",
    engine: "claude",
    id,
    at: 1,
    turn: "t1",
    text: "Next",
  });
  const keys = (entries: Entry[]) => {
    const [row] = rowsOf(entries);
    return row?.kind === "agent" ? row.parts.map((part) => part.key) : [];
  };
  const first = tool("s:1", "Read a.ts", "completed", "read");
  const second = tool("s:2", "Read b.ts", "in_progress", "read");
  expect(keys([first])).toEqual(["s:1"]);
  expect(keys([first, thought("th"), second])).toEqual(["s:1"]);
  const [row] = rowsOf([first, thought("th"), second]);
  expect(
    row?.kind === "agent" &&
      row.parts[0]?.kind === "tools" &&
      row.parts[0].parts.map((part) => part.key),
  ).toEqual(["s:1", "th", "s:2"]);
  const words: Entry = { kind: "agent", engine: "claude", id: "a", at: 1, turn: "t1", text: "So" };
  expect(keys([first, words, second])).toEqual(["s:1", "a", "s:2"]);
});

test("an answer reads the same while its entries do, and differs once any of them changes", () => {
  const entries: Entry[] = [
    { kind: "agent", engine: "claude", id: "a1", at: 1, turn: "t1", text: "Looking." },
    tool("s:1", "Read a.ts", "completed", "read"),
    tool("s:2", "Read b.ts", "completed", "read"),
    tool("s:3", "npm test", "in_progress", "execute"),
  ];
  const parts = (changed: Entry[]) => {
    const [row] = rowsOf(changed);
    return row?.kind === "agent" ? row.parts : [];
  };
  const before = parts(entries);
  expect(sameParts(before, parts(entries))).toBe(true);
  /** Whether the answer differs once `entry` replaces the record with its id. */
  const differs = (entry: Entry) =>
    !sameParts(before, parts(entries.map((item) => (item.id === entry.id ? entry : item))));
  // More words, a folded call's newer record, a call that ends and joins the fold.
  expect(
    differs({
      kind: "agent",
      engine: "claude",
      id: "a1",
      at: 1,
      turn: "t1",
      text: "Looking again.",
    }),
  ).toBe(true);
  expect(differs(tool("s:1", "Read a.ts", "failed", "read"))).toBe(true);
  expect(differs(tool("s:3", "npm test", "completed", "execute"))).toBe(true);
});

test("a run reads as a row for each kind of thing it did, in the order each came, with what failed", () => {
  const preview = MATTER_TOOL_TITLES[MATTER_TOOLS.htmlPreview];
  const groups = workGroups(
    [
      tool("s:1", "p", "completed", "other", onMatter(MATTER_TOOLS.htmlPreview)),
      tool("s:2", "Read a.ts", "completed", "read"),
      tool("s:3", "Read b.ts", "failed", "read"),
      tool("s:4", "Read c.ts", "completed", "read"),
      tool("s:5", "p", "completed", "other", onMatter(MATTER_TOOLS.htmlPreview)),
      tool("s:6", "t", "failed", "other", onMatter("matter_tasks_add")),
      tool("s:7", "npm test", "completed", "execute"),
    ],
    quarkTools,
  );
  // As each first came: one of Matter's tools by its title, twice; the
  // engine's own by what they did; a quark's by its operation.
  expect(groups.map((group) => group.text)).toEqual([
    `${preview} ×2`,
    "Read 3 files",
    "Add a task",
    "Ran 1 command",
  ]);
  expect(groups.map((group) => group.failed)).toEqual([0, 1, 1, 0]);
  expect(groups.map((group) => group.calls.map((call) => call.id))).toEqual([
    ["s:1", "s:5"],
    ["s:2", "s:3", "s:4"],
    ["s:6"],
    ["s:7"],
  ]);
  // Several of Matter's tools read as Matter's, not one by one.
  const several = workGroups([
    tool("s:1", "p", "completed", "other", onMatter(MATTER_TOOLS.htmlPreview)),
    tool("s:2", "r", "completed", "other", onMatter(MATTER_TOOLS.htmlRender)),
  ]);
  expect(several.map((group) => group.text)).toEqual(["Used 2 Matter tools"]);
});

test("edits count the files they changed, each once", () => {
  const edit = (id: string, path: string | undefined): ToolEntry => ({
    ...tool(id, `Edit ${path}`, "completed", "edit"),
    ...(path ? { locations: [{ path }] } : {}),
  });
  const [changed] = workGroups([edit("s:1", "a.ts"), edit("s:2", "a.ts"), edit("s:3", "b.ts")]);
  expect(changed?.text).toBe("Changed 2 files");
  // One that names no file counts as one.
  const [unnamed] = workGroups([edit("s:1", "a.ts"), edit("s:2", undefined)]);
  expect(unnamed?.text).toBe("Changed 2 files");
});

test("steps said as one sentence name the two largest groups, then how many more", () => {
  const group = (text: string, count: number) => ({ text, count, failed: 0, declined: 0 });
  expect(workSentence([group("Read 3 files", 3)])).toBe("Read 3 files");
  expect(workSentence([group("Read 3 files", 3), group("Ran 5 commands", 5)])).toBe(
    "Read 3 files and ran 5 commands",
  );
  expect(
    workSentence([
      group("Read 3 files", 3),
      group("Searched once", 1),
      group("Ran 5 commands", 5),
      group("Thought 2 times", 2),
    ]),
  ).toBe("Read 3 files, ran 5 commands and took 3 other steps");
});

test("a turn that ends is heard as what the agent said in it, then why it stopped", () => {
  const first: Entry[] = [
    { kind: "user", id: "u1", at: 1, text: "go", delivery: { state: "accepted", turn: "t1" } },
    { kind: "agent", id: "a1", at: 1, turn: "t1", text: "Looking.", engine: "claude" },
    tool("s:1", "Read a.ts", "completed", "read"),
    { kind: "agent", id: "a2", at: 1, turn: "t1", text: "Found it.", engine: "claude" },
    { kind: "turn", id: "t1", at: 1, engine: "claude", outcome: "completed" },
  ];
  // What is in view is heard: the answer, its steps folded.
  expect(
    turnAnnouncement(rowsOf(first), { kind: "turn", id: "t1", at: 1, outcome: "completed" }),
  ).toBe("Claude: Found it.");
  // A message steered in midway is part of the turn: what came before it is heard too.
  const steered: Entry[] = [
    ...first.slice(0, 2),
    {
      kind: "user",
      id: "u9",
      at: 1,
      text: "and b.ts",
      delivery: { state: "accepted", turn: "t1", steered: true },
    },
    ...first.slice(2),
  ];
  expect(
    turnAnnouncement(rowsOf(steered), { kind: "turn", id: "t1", at: 1, outcome: "completed" }),
  ).toBe("Claude: Looking.\n\nClaude: Found it.");
  // Only the last turn: what came before was heard when it ended.
  const second: Entry[] = [
    ...first,
    { kind: "user", id: "u2", at: 1, text: "again", delivery: { state: "accepted", turn: "t2" } },
    { kind: "turn", id: "t2", at: 1, engine: "claude", outcome: "interrupted" },
  ];
  const rows = rowsOf(second);
  const stopped = rows.at(-1);
  expect(stopped?.kind).toBe("line");
  expect(turnAnnouncement(rows, { kind: "turn", id: "t2", at: 1, outcome: "interrupted" })).toBe(
    stopped?.kind === "line" ? stopped.text : "",
  );
});

test("an answer of tool calls alone reads under the engine that made them", () => {
  const entries: Entry[] = [
    { kind: "user", id: "u1", at: 1, text: "go", delivery: { state: "accepted", turn: "t1" } },
    { ...tool("s:1", "Read a.ts", "completed", "read"), engine: "claude" },
    { ...tool("s:2", "Read b.ts", "completed", "read"), engine: "claude" },
    { kind: "turn", id: "t1", at: 1, engine: "claude", outcome: "completed" },
    { kind: "user", id: "u2", at: 1, text: "again", delivery: { state: "accepted", turn: "t2" } },
    { ...tool("s:3", "Read c.ts", "completed", "read"), engine: "codex" },
  ];
  expect(rowsOf(entries).flatMap((row) => (row.kind === "agent" ? [row.author?.id] : []))).toEqual([
    "claude",
    "codex",
  ]);
});

const say = (id: string, text: string, extra: Partial<Entry> = {}): Entry =>
  ({ kind: "agent", engine: "claude", id, at: 1, turn: "t1", text, ...extra }) as Entry;
const asked = (): Entry => ({
  kind: "user",
  id: "u1",
  at: 1,
  text: "go",
  delivery: { state: "accepted", turn: "t1" },
});
/** The turn's start, written as the engine started it. */
const started = (at: number): Entry => ({
  kind: "start",
  id: "s1",
  at,
  turn: "t1",
  engine: "claude",
});
const ended = (outcome: "completed" | "cancelled" | "interrupted" | "failed", at = 1): Entry => ({
  kind: "turn",
  id: "t1",
  at,
  engine: "claude",
  outcome,
});
const agentRow = (entries: Entry[]) => {
  const row = rowsOf(entries).find((each) => each.kind === "agent");
  if (row?.kind !== "agent") throw new Error("no answer row");
  return row;
};

test("a steer the running turn ended before reading reads where it went: at the start of the turn of its own, after the answer of the turn before", () => {
  // Claude ran a turn of its own as a background command finished; the
  // person's message came during it, which ended before reading it, so the
  // message started the next turn, recorded as the conversation keeps it.
  const ended = "bb775da2-e052-4239-8d90-651801dea2ba";
  const next = "8d254bc0-3ead-44d0-9025-e923bc2e254a";
  const asked = {
    kind: "user",
    id: "3e02d623-a8b5-44b8-8ded-0fbbdddd516f",
    at: 1793132281526,
    text: "Read the README.md of each example in your workshop, then summarise them.",
  } as const;
  const skip = {
    kind: "user",
    id: "c8b3dfc0-2bdd-41cc-8283-2b99efccc19f",
    at: 1793132288060,
    text: "Skip the theme example.",
  } as const;
  const records: Entry[] = [
    { kind: "start", id: "a3565bc1", at: 1793132280484, turn: ended, engine: "claude" },
    {
      kind: "thought",
      id: "536122a5",
      at: 1793132280484,
      turn: ended,
      text: "I should check the output file.",
      engine: "claude",
    },
    {
      ...tool("2402eb04:toolu_01NwFbJm", "Read", "pending", "read"),
      at: 1793132280486,
      turn: ended,
    },
    {
      ...tool("2402eb04:toolu_01NwFbJm", "Read b3txpy0oh.output", "completed", "read"),
      at: 1793132280486,
      turn: ended,
    },
    { ...asked, delivery: { state: "sending", turn: ended, steered: true } },
    {
      kind: "agent",
      id: "82c57251",
      at: 1793132281831,
      turn: ended,
      text: "The 20-second wait has finished.",
      engine: "claude",
    },
    { kind: "turn", id: ended, at: 1793132281906, engine: "claude", outcome: "completed" },
    { kind: "start", id: "f4e6d274", at: 1793132283097, turn: next, engine: "claude" },
    { ...asked, delivery: { state: "accepted", turn: next } },
    {
      kind: "thought",
      id: "c4a96c7b",
      at: 1793132285398,
      turn: next,
      text: "I'll search for README.md files first.",
      engine: "claude",
    },
    {
      ...tool("2402eb04:toolu_01YNmSUv", "Run a command", "pending", "execute"),
      at: 1793132285400,
      turn: next,
    },
    {
      ...tool(
        "2402eb04:toolu_01YNmSUv",
        "Find README files in the examples",
        "completed",
        "execute",
      ),
      at: 1793132285400,
      turn: next,
    },
    { ...skip, delivery: { state: "sending", turn: next, steered: true } },
    { ...skip, delivery: { state: "returning" } },
    { kind: "turn", id: next, at: 1793132288487, engine: "claude", outcome: "cancelled" },
  ];
  const kept = new Map<string, Entry>();
  for (const record of records) keepEntry(kept, record);
  const rows = rowsOf([...kept.values()]);
  const at = (key: string) =>
    rows.findIndex(
      (row) =>
        row.key === key || (row.kind === "agent" && row.parts.some((part) => part.key === key)),
    );
  // The turn before answers before the message, which opens the next turn's row.
  expect(at("82c57251")).toBeLessThan(at(asked.id));
  expect(at(asked.id)).toBeLessThan(at("c4a96c7b"));
  expect(at("536122a5")).toBe(at("82c57251"));
});

test("a finished turn steered midway folds the work before the steer too, keeping what it said after it", () => {
  const rows = rowsOf([
    asked(),
    started(1_000),
    say("a1", "Looking."),
    tool("s:1", "Read a.ts", "completed", "read"),
    say("a2", "a.ts is fine; checking b.ts."),
    {
      kind: "user",
      id: "u2",
      at: 2,
      text: "and c.ts",
      delivery: { state: "accepted", turn: "t1", steered: true },
    },
    tool("s:2", "Read c.ts", "completed", "read"),
    say("a3", "Both are fine."),
    ended("completed", 9_000),
  ]);
  const said = rows.flatMap((row) =>
    row.kind === "agent"
      ? [row.parts.map((part) => (part.kind === "text" ? part.text : part.kind))]
      : [],
  );
  expect(said).toEqual([["a.ts is fine; checking b.ts."], ["Both are fine."]]);
});

test("a finished turn folds its steps above its answer, saying what was done and how long it took", () => {
  const row = agentRow([
    asked(),
    started(1_000),
    { kind: "thought", engine: "claude", id: "th1", at: 1, turn: "t1", text: "Reading" },
    say("a1", "Looking."),
    tool("s:1", "Read a.ts", "completed", "read"),
    tool("s:2", "npm test", "failed", "execute"),
    say("a2", "Fixed it."),
    say("a3", "Tests pass."),
    ended("completed", 134_000),
  ]);
  expect(row.parts.map((part) => (part.kind === "text" ? part.text : part.kind))).toEqual([
    "Fixed it.",
    "Tests pass.",
  ]);
  expect(row.fold?.steps.map((part) => part.kind)).toEqual(["thought", "text", "tool", "tool"]);
  expect(row.took).toBe(133_000);
  // A failure the turn got past folds with the rest, and its line counts it.
  expect(row.fold?.summary.reduce((sum, group) => sum + group.failed, 0)).toBe(1);
});

test("a turn's fold whose steps are one run opens onto those steps, never onto one fold of them again", () => {
  const row = agentRow([
    asked(),
    tool("s:1", "Read a.ts", "completed", "read"),
    tool("s:2", "npm test", "completed", "execute"),
    say("a1", "Tests pass."),
    ended("completed"),
  ]);
  expect(row.fold?.steps.map((part) => part.kind)).toEqual(["tool", "tool"]);
});

test("a turn the engine began itself folds, timed from its start", () => {
  const row = agentRow([
    started(2_000),
    { kind: "thought", engine: "claude", id: "th1", at: 2_500, turn: "t1", text: "Checking" },
    tool("s:1", "Read a.ts", "completed", "read"),
    say("a1", "Done."),
    ended("completed", 12_000),
  ]);
  expect(row.parts.map((part) => (part.kind === "text" ? part.text : part.kind))).toEqual([
    "Done.",
  ]);
  expect(row.took).toBe(10_000);
});

test("a turn that only answered says how long it worked, with nothing to fold", () => {
  const row = agentRow([started(2_000), say("a1", "Done."), ended("completed", 7_000)]);
  expect(row.fold).toBeUndefined();
  expect(row.took).toBe(5_000);
  // One that failed says so on its own line instead.
  expect(
    agentRow([started(2_000), say("a1", "Partly."), ended("failed", 7_000)]).took,
  ).toBeUndefined();
});

test("a note that comes while a turn runs reads after that turn, which stays whole and folds", () => {
  const rows = rowsOf([
    asked(),
    tool("s:1", "Read a.ts", "completed", "read"),
    { kind: "note", id: "n1", at: 1, tone: "info", text: "Fast mode turned off." } as Entry,
    say("a1", "Done."),
    ended("completed"),
  ]);
  expect(rows.map((row) => row.kind)).toEqual(["user", "agent", "line"]);
  const row = rows[1];
  expect(row?.kind === "agent" && row.fold?.steps.map((part) => part.kind)).toEqual(["tool"]);
});

test("while a turn runs, its live output stays in its own row, never after a note held below it", () => {
  const agent = { id: "a", name: "A" };
  const rows = publicRows([
    {
      kind: "message",
      id: "m1",
      at: 1,
      from: { kind: "person" },
      text: "Go",
      delivery: { state: "accepted", turn: "t1" },
    },
    { kind: "thought", id: "th1", at: 2, turn: "t1", text: "Reading", agent },
    {
      kind: "note",
      id: "n1",
      at: 3,
      turn: "t1",
      tone: "info",
      text: "Fast mode turned off.",
      agent,
    },
    { kind: "reply", id: "r1", at: 4, turn: "t1", text: "Still going", agent },
  ] as AgentEntry[]);
  expect(rows.map((row) => row.kind)).toEqual(["user", "agent", "line"]);
  expect(liveRowOf(rows, { agent, turn: "t1" })).toBe(rows[1]);
});

test("Matter's report that went into a running turn reads where it went in, and the turn's live output follows it", () => {
  const agent = { id: "a", name: "A" };
  const before = [
    {
      kind: "message",
      id: "m1",
      at: 1,
      from: { kind: "person" },
      text: "Send it",
      delivery: { state: "accepted", turn: "t1" },
    },
    { kind: "start", id: "s1", at: 1, turn: "t1" },
    { kind: "tool", id: "c1", at: 2, turn: "t1", title: "Send", status: "completed", agent },
    {
      kind: "message",
      id: "m2",
      at: 3,
      from: { kind: "matter" },
      text: "Matter: task t-1 (Outbox: matter_outbox_send) finished; its result follows.",
      delivery: { state: "accepted", turn: "t1", steered: true },
      task: {
        id: "t-1",
        owner: { id: "outbox", title: "Outbox" },
        tool: "matter_outbox_send",
        status: "done",
      },
    },
  ] as AgentEntry[];
  // Nothing said since it went in: the turn's output goes on after it.
  const went = publicRows(before);
  expect(went.map((row) => row.kind)).toEqual(["user", "agent", "matter"]);
  expect(liveRowOf(went, { agent, turn: "t1" })).toBe(went[2]);
  const rows = publicRows([
    ...before,
    { kind: "reply", id: "r1", at: 4, turn: "t1", text: "Sent.", agent },
  ] as AgentEntry[]);
  expect(rows.map((row) => (row.kind === "agent" ? `agent ${row.turn}` : row.kind))).toEqual([
    "user",
    "agent t1",
    "matter",
    "agent t1",
  ]);
  expect(liveRowOf(rows, { agent, turn: "t1" })).toBe(rows[3]);
});

test("a message of the person's that Stop gave back draws no row, going back or gone back: its words are the box's; one that came for them still does", () => {
  const rows = publicRows([
    {
      kind: "message",
      id: "m0",
      at: 0,
      from: { kind: "person" },
      text: "use pnpm",
      delivery: { state: "returning" },
    },
    {
      kind: "message",
      id: "m1",
      at: 1,
      from: { kind: "person" },
      text: "and the docs",
      delivery: { state: "dropped" },
    },
    {
      kind: "message",
      id: "m2",
      at: 2,
      from: { kind: "matter" },
      text: "Task t-1 finished.",
      delivery: { state: "dropped" },
    },
  ] as AgentEntry[]);
  expect(rows.map((row) => row.key)).toEqual(["m2"]);
});

test("the answer the engine marks as final stays in view, whatever came after the last call", () => {
  const row = agentRow([
    asked(),
    say("a1", "Plan: bump it."),
    tool("s:1", "Edit lockfile", "completed", "edit"),
    say("a2", "Checking once more."),
    say("a3", "Bumped and tested.", { final: true } as Partial<Entry>),
    ended("completed"),
  ]);
  expect(row.parts.map((part) => (part.kind === "text" ? part.text : part.kind))).toEqual([
    "Bumped and tested.",
  ]);
  expect(row.fold?.steps.map((part) => part.kind)).toEqual(["text", "tool", "text"]);
});

test("a turn that only talks shows all it said, whichever its engine marks final", () => {
  const row = agentRow([
    asked(),
    say("a1", "Hi, Ada!"),
    say("a2", "Here's what I can do.", { final: true } as Partial<Entry>),
    ended("completed"),
  ]);
  expect(row.parts.map((part) => (part.kind === "text" ? part.text : part.kind))).toEqual([
    "Hi, Ada!",
    "Here's what I can do.",
  ]);
  expect(row.fold).toBeUndefined();
});

test("a turn with no work folds nothing, and the person's answer to an approval stays in view", () => {
  const answer = {
    kind: "answer",
    engine: "claude",
    id: "ans1",
    at: 1,
    turn: "t1",
    decision: "allow_once",
  } as Entry;
  const row = agentRow([
    asked(),
    say("a1", "Asking first."),
    answer,
    say("a2", "Published.", { final: true } as Partial<Entry>),
    ended("completed"),
  ]);
  expect(row.fold).toBeUndefined();
  expect(row.parts.map((part) => part.kind)).toEqual(["text", "answer", "text"]);
});

test("a turn with no calls folds only its thinking, and keeps all it said in view", () => {
  const thought: Entry = {
    kind: "thought",
    engine: "claude",
    id: "th1",
    at: 1,
    turn: "t1",
    text: "Weighing it",
  };
  const row = agentRow([
    asked(),
    thought,
    say("a1", "Hi, Ada!"),
    say("a2", "Here's what I can do.", { final: true } as Partial<Entry>),
    ended("completed"),
  ]);
  expect(row.parts.map((part) => (part.kind === "text" ? part.text : part.kind))).toEqual([
    "Hi, Ada!",
    "Here's what I can do.",
  ]);
  expect(row.fold?.steps.map((part) => part.kind)).toEqual(["thought"]);
  expect(row.fold?.summary).toHaveLength(1);
});

test("a fold counts every thought, and leaves out a subagent, which keeps its own row", () => {
  const thought = (id: string): Entry => ({
    kind: "thought",
    engine: "claude",
    id,
    at: 1,
    turn: "t1",
    text: "Weighing it",
  });
  const subagent = {
    ...tool("s:task", "Survey", "completed", "think"),
    subagent: { description: "Survey", state: "done" as const },
  };
  const summary = (steps: Entry[]) =>
    agentRow([asked(), ...steps, say("a9", "Done."), ended("completed")]).fold?.summary;
  const thinking = summary([thought("th1"), thought("th2")]);
  const both = summary([thought("th1"), subagent, thought("th2")]);
  expect(thinking).toHaveLength(1);
  expect(thinking?.[0]?.text).toContain("2");
  expect(both).toEqual(thinking);
});

test("what each tool setting shows of the work: what waits for the person and what failed always", () => {
  const read = tool("s:1", "Read a.ts", "completed", "read");
  const failed = tool("s:2", "npm test", "failed", "execute");
  const stopped = tool("s:3", "Read b.ts", "cancelled", "read");
  const waits = tool("s:4", "Write c.ts", "in_progress", "edit");
  const card = { ...tool("s:5", "Add a task", "completed", "other"), card: {} } as ToolEntry;
  const parts = [
    { kind: "thought" as const, key: "th", text: "Hmm" },
    { kind: "tools" as const, key: "s:1", parts: [read, failed, stopped, waits].map(toolPart) },
    { kind: "tool" as const, key: "s:5", call: card, work: [] },
    { kind: "text" as const, key: "a1", text: "Done.", turn: "t1" },
  ];
  const asked = new Set(["s:4"]);
  const shown = (setting: Parameters<typeof shownParts>[1]) =>
    shownParts(parts, setting, asked).flatMap((part) =>
      part.kind === "tools" ? part.parts.map((part) => part.key) : part.key,
    );
  expect(shown("showAll")).toEqual(["th", "s:1", "s:2", "s:3", "s:4", "s:5", "a1"]);
  expect(shown("hideSuccessful")).toEqual(["th", "s:2", "s:3", "s:4", "s:5", "a1"]);
  expect(shown("hideAll")).toEqual(["th", "s:2", "s:4", "s:5", "a1"]);
  expect(shown("zen")).toEqual(["s:2", "s:4", "s:5", "a1"]);
});

test("a turn at work is on its newest running call, when nothing it said comes after it", () => {
  const done = tool("s:1", "Read a.ts", "completed", "read");
  const running = tool("s:2", "npm test", "in_progress", "execute");
  const run = { kind: "tools" as const, key: "s:1", parts: [done, running].map(toolPart) };
  const said = { kind: "text" as const, key: "a1", text: "Looking.\nStill looking", turn: "t1" };
  expect(liveStep([run])?.id).toBe("s:2");
  expect(liveStep([run, said])).toBeUndefined();
  expect(liveStep([{ kind: "tools", key: "s:1", parts: [done].map(toolPart) }])).toBeUndefined();
  // Zen's one line: the last line it said, or else what it thinks.
  expect(zenLine([run, said], "Weighing it")).toBe("Still looking");
  expect(zenLine([run], "Weighing it")).toBe("Weighing it");
});

test("a call the person declined counts as declined, never as failed", () => {
  const [edits] = workGroups([
    tool("s:1", "Write a.txt", "declined", "edit"),
    tool("s:2", "Write b.txt", "completed", "edit"),
  ]);
  expect(edits).toMatchObject({ failed: 0, declined: 1 });
});

test("after a quit, what Matter tells the agent to carry on isn't drawn, and the cut-off turn's line says it carries on", () => {
  const cut: Entry = {
    kind: "turn",
    id: "t1",
    at: 2,
    engine: "claude",
    outcome: "interrupted",
    reason: "Matter quit",
    cutOff: true,
  };
  const carry: Entry = {
    kind: "matter",
    id: continueId("t1"),
    at: 3,
    text: CONTINUE_TEXT,
    delivery: { state: "accepted", turn: "t2" },
  } as Entry;
  const rows = rowsOf([asked(), say("a1", "Building it."), cut, carry]);
  expect(rows.some((row) => row.kind === "matter")).toBe(false);
  expect(rows.flatMap((row) => (row.kind === "line" ? [row.text] : []))).toEqual([
    "Matter quit while this was running. Carrying on; press Stop to end it.",
  ]);
  // Once the turn it carried on ended, there is nothing to stop: the line says what happened alone.
  const ended = rowsOf([
    asked(),
    say("a1", "Building it."),
    cut,
    carry,
    { kind: "start", id: "s2", at: 4, turn: "t2", engine: "claude" },
    say("a2", "Done.", { turn: "t2" }),
    { kind: "turn", id: "t2", at: 5, engine: "claude", outcome: "completed" },
  ]);
  expect(ended.flatMap((row) => (row.kind === "line" ? [row.text] : []))).toEqual([
    "Matter quit while this was running",
  ]);
  // Not carried on, as when it waits for the person: as it read before.
  const waits = rowsOf([asked(), say("a1", "Building it."), cut]);
  expect(waits.flatMap((row) => (row.kind === "line" ? [row.text] : []))).toEqual([
    "Matter quit while this was running",
  ]);
});

test("a step the turn got past folds with the rest once it completed, and its line counts it; a stopped turn keeps it in view", () => {
  const work = (outcome: "completed" | "cancelled"): Entry[] => [
    asked(),
    tool("c1", "npm test", "failed", "execute"),
    tool("c2", "npm test", "completed", "execute"),
    say("a1", "Fixed and green."),
    ended(outcome),
  ];
  const done = agentRow(work("completed"));
  expect(done.fold?.steps.flatMap((part) => (part.kind === "tool" ? [part.call.id] : []))).toEqual([
    "c1",
    "c2",
  ]);
  expect(done.fold?.summary).toMatchObject([{ text: "Ran 2 commands", failed: 1 }]);
  expect(done.parts.map((part) => part.kind)).toEqual(["text"]);
  // Stopped, what failed stays where it can be seen.
  const stopped = agentRow(work("cancelled"));
  expect(stopped.parts.some((part) => part.kind === "tool" && part.call.id === "c1")).toBe(true);
});

test("a stopped turn's line counts only what ran: a change never approved changed nothing", () => {
  const thought: Entry = {
    kind: "thought",
    engine: "claude",
    id: "th1",
    at: 1,
    turn: "t1",
    text: "Writing the file",
  };
  const line = (steps: Entry[]) =>
    workSentence(agentRow([asked(), ...steps, ended("cancelled")]).fold?.summary ?? []);
  // Stopped at the Write's approval: it thought, and nothing it asked for ran.
  expect(line([thought, tool("w1", "Write a.txt", "cancelled", "edit")])).toBe("Thought");
  expect(
    line([
      thought,
      tool("w1", "Write a.txt", "cancelled", "edit"),
      tool("b1", "touch b.txt", "pending", "execute"),
      tool("o1", "Plan", "cancelled", "other"),
    ]),
  ).toBe("Thought");
  // What ran still counts; what was stopped doesn't.
  expect(
    line([
      tool("r1", "Read a.ts", "completed", "read"),
      tool("x1", "npm test", "completed", "execute"),
      tool("w1", "Write a.txt", "cancelled", "edit"),
    ]),
  ).toBe("Read 1 file and ran 1 command");
  // Nothing ran, was declined or was thought: nothing folds, and the call stays a row of its own.
  const stopped = agentRow([
    asked(),
    tool("w1", "Write a.txt", "cancelled", "edit"),
    ended("cancelled"),
  ]);
  expect(stopped.fold).toBeUndefined();
  expect(stopped.parts.map((part) => part.kind)).toEqual(["tool"]);
  // A change the person declined changed nothing, and the line still says it was declined.
  const declined = agentRow([
    asked(),
    thought,
    tool("w1", "Write a.txt", "declined", "edit"),
    ended("cancelled"),
  ]).fold?.summary;
  expect(workSentence(declined ?? [])).toBe("Thought");
  expect(declined?.reduce((sum, group) => sum + group.declined, 0)).toBe(1);
  // Declined alone, the decline is what the line says (`TurnFold`), never "Stopped".
  const alone = agentRow([
    asked(),
    tool("w1", "Write a.txt", "declined", "edit"),
    ended("completed"),
  ]).fold?.summary;
  expect(workSentence(alone ?? [])).toBe("");
});

test("a turn folds nothing when nothing closes it, or when it failed", () => {
  const work = [asked(), say("a1", "Looking."), tool("s:1", "Read a.ts", "completed", "read")];
  expect(agentRow([...work, ended("completed")]).fold).toBeUndefined();
  expect(agentRow([...work, say("a2", "Found it."), ended("failed")]).fold).toBeUndefined();
  // Still running: nothing folds yet.
  expect(agentRow([...work, say("a2", "Found it.")]).fold).toBeUndefined();
});

test("a call with a card or an app stays in view as its turn folds", () => {
  const row = agentRow([
    asked(),
    tool("s:1", "Read a.ts", "completed", "read"),
    {
      ...tool("s:4", "mcp__weather__forecast", "completed", "other"),
      app: {
        server: "weather",
        digest: "a".repeat(64),
        resource: "ui://weather/forecast",
        session: "s",
      },
    },
    {
      ...tool("s:2", "Chart builds", "completed", "other"),
      card: {
        quark: { id: "graph", title: "Graph" },
        view: "chart",
        revision: "r1",
        caller: { kind: "matter-agent", address: "matter-agent" },
        call: "call-chart",
      },
    },
    say("a1", "Here it is."),
    ended("completed"),
  ]);
  expect(row.parts.map((part) => part.key)).toEqual(["s:4", "s:2", "a1"]);
  expect(row.fold?.steps.map((part) => part.key)).toEqual(["s:1"]);
});

test("a call that opened a window stays in view, its way there with it, as its turn folds and under every tool setting", () => {
  const opened = {
    ...tool("s:2", "mcp__matter__matter_window_open", "completed", "other"),
    opened: { quark: { id: "browser", title: "Browser" }, at: { view: "tab", params: {} } },
  };
  const row = agentRow([
    asked(),
    tool("s:1", "Read a.ts", "completed", "read"),
    opened,
    say("a1", "It's open."),
    ended("completed"),
  ]);
  expect(row.parts.map((part) => part.key)).toEqual(["s:2", "a1"]);
  expect(row.fold?.steps.map((part) => part.key)).toEqual(["s:1"]);
  const parts = [{ kind: "tool" as const, key: "s:2", call: opened, work: [] }];
  for (const setting of ["showAll", "hideSuccessful", "hideAll", "zen"] as const)
    expect(shownParts(parts, setting, new Set()).map((part) => part.key)).toEqual(["s:2"]);
});

test("a call that stays in view leaves nothing to tuck away, so the words beside it stay", () => {
  const row = agentRow([
    asked(),
    {
      ...tool("s:2", "Chart builds", "completed", "other"),
      card: {
        quark: { id: "graph", title: "Graph" },
        view: "chart",
        revision: "r1",
        caller: { kind: "matter-agent", address: "matter-agent" },
        call: "call-chart",
      },
    },
    say("a1", "Here it is."),
    say("a2", "It's up on last week.", { final: true } as Partial<Entry>),
    ended("completed"),
  ]);
  expect(row.parts.map((part) => part.key)).toEqual(["s:2", "a1", "a2"]);
  expect(row.fold).toBeUndefined();
});

test("a row with a subagent still running doesn't fold, as its return will wake the agent; done, it stays out of the fold", () => {
  const subagent = (state: "running" | "done") => ({
    ...tool("s:3", "Watch logs", "completed", "other"),
    subagent: { description: "Watch logs", state },
  });
  const row = (state: "running" | "done") =>
    agentRow([
      asked(),
      tool("s:1", "Read a.ts", "completed", "read"),
      subagent(state),
      say("a1", "Here."),
      ended("completed"),
    ]);
  expect(row("running").fold).toBeUndefined();
  expect(row("done").fold?.steps.map((part) => part.key)).toEqual(["s:1"]);
  expect(row("done").parts.map((part) => part.key)).toEqual(["subagents:s:3", "a1"]);
});

test("a run of finished calls folds around a call with an app, which stays itself", () => {
  const row = agentRow([
    asked(),
    tool("s:1", "Read a.ts", "completed", "read"),
    tool("s:2", "Read b.ts", "completed", "read"),
    tool("s:3", "Read c.ts", "completed", "read"),
    {
      ...tool("s:4", "mcp__weather__forecast", "completed", "other"),
      app: {
        server: "weather",
        digest: "a".repeat(64),
        resource: "ui://weather/forecast",
        session: "s",
      },
    },
  ]);
  expect(row.parts.map((part) => part.kind)).toEqual(["tools", "tool"]);
});

test("a call asked for opens with every call it sits under", () => {
  const entries: AgentEntry[] = [
    { kind: "tool", id: "task", at: 1, turn: "t", title: "Research", status: "completed" },
    {
      kind: "tool",
      id: "grep",
      at: 2,
      turn: "t",
      parent: "task",
      title: "grep",
      status: "completed",
    },
  ];
  expect([...revealed(entries, "grep")]).toEqual(["grep", "task"]);
  expect(revealed(entries, undefined).size).toBe(0);
});

test("a subagent's work reads under the call that started it, even after its turn ended", () => {
  const rows = rowsOf([
    asked(),
    { ...tool("s:task", "Research", "completed", "other"), subagent: { state: "running" } },
    say("a1", "Looking", { parent: "s:task" } as Partial<Entry>),
    { ...tool("s:grep", "grep lockfile", "completed", "search"), parent: "s:task" },
    ended("completed"),
    // Backgrounded: it carries on after the turn.
    say("a2", "Found it", { parent: "s:task", turn: null } as Partial<Entry>),
  ]);
  const row = rows.find((each) => each.kind === "agent");
  const task =
    row?.kind === "agent" ? row.parts.find((part) => part.kind === "subagents") : undefined;
  expect(task?.kind === "subagents" && task.calls[0]?.work.map((part) => part.key)).toEqual([
    "a1",
    "s:grep",
    "a2",
  ]);
  expect(rows.filter((each) => each.kind === "agent")).toHaveLength(1);
});

test("a compaction is a row of its own, and a switch of engine a line", () => {
  const rows = rowsOf([
    asked(),
    say("a1", "Done."),
    ended("completed"),
    {
      kind: "compaction",
      engine: "claude",
      id: "c1",
      at: 2,
      turn: null,
      state: "done",
      before: 182_000,
    },
    { kind: "switch", id: "sw", at: 3, from: "claude", to: "codex" },
  ]);
  expect(rows.map((row) => row.kind)).toEqual(["user", "agent", "compaction", "line"]);
  const last = rows.at(-1);
  expect(last?.kind === "line" && last.text).toContain("Codex");
});

test("a turn's time reads as a clock while it runs and in words once it has", () => {
  expect([47_000, 133_000, 3_725_000].map(clockTime)).toEqual(["0:47", "2:13", "1:02:05"]);
  expect([47_000, 133_000, 120_000, 3_725_000, 3_600_000].map(tookTime)).toEqual([
    "47s",
    "2m 13s",
    "2m",
    "1h 2m",
    "1h",
  ]);
});

test("a time with no room for its seconds has none past a minute", () => {
  expect(
    [0, 47_000, 59_400, 59_600, 60_000, 119_900, 2_645_000, 6_240_000].map(shortTookTime),
  ).toEqual(["0s", "47s", "59s", "1m", "1m", "1m", "44m", "1h 44m"]);
});

test("the rail marks each of the person's messages with how its answer starts", () => {
  const entries = [
    {
      kind: "message",
      id: "m1",
      at: 1,
      from: { kind: "person" },
      text: "## Why does it fail?\nDetails",
      delivery: { state: "accepted", turn: "t1" },
    },
    {
      kind: "reply",
      id: "r1",
      at: 2,
      turn: "t1",
      text: "Looking.",
      agent: { id: "claude", name: "Claude" },
    },
    {
      kind: "reply",
      id: "r2",
      at: 3,
      turn: "t1",
      text: "**The lockfile** pins esbuild.",
      agent: { id: "claude", name: "Claude" },
      final: true,
    },
    {
      kind: "message",
      id: "m2",
      at: 4,
      from: { kind: "person" },
      text: "Bump it",
      delivery: { state: "accepted", turn: "t2" },
    },
  ] as AgentEntry[];
  const rows = publicRows(entries);
  expect(turnMarks(rows, entries)).toEqual([
    { key: "m1", question: "Why does it fail?", answer: "The lockfile pins esbuild." },
    { key: "m2", question: "Bump it", answer: undefined },
  ]);
});

test("the rail previews the fold's answer from its first block after the last call, a few lines of it", () => {
  const entries = publicEntries([
    {
      kind: "user",
      id: "m1",
      at: 1,
      text: "Run the tests",
      delivery: { state: "accepted", turn: "t1" },
    },
    say("a1", "Running them."),
    tool("s:1", "npm test", "completed", "execute"),
    say("a2", "All 12 pass."),
    say("a3", "Nothing else changed."),
    ended("completed"),
  ]);
  const rows = publicRows(entries);
  const answer = rows.find((row) => row.kind === "agent");
  expect(answer?.kind === "agent" && answer.parts[0]).toMatchObject({ text: "All 12 pass." });
  expect(turnMarks(rows, entries)).toEqual([
    { key: "m1", question: "Run the tests", answer: "All 12 pass. Nothing else changed." },
  ]);
});

test("in a conversation of several agents, each answer previews under the question of its own turn", () => {
  const entries = [
    {
      kind: "message",
      id: "m1",
      at: 1,
      from: { kind: "person" },
      text: "Ask A",
      delivery: { state: "accepted", turn: "t1" },
    },
    {
      kind: "message",
      id: "m2",
      at: 2,
      from: { kind: "person" },
      text: "Ask B",
      delivery: { state: "accepted", turn: "t2" },
    },
    {
      kind: "reply",
      id: "r1",
      at: 3,
      turn: "t1",
      text: "A answers",
      agent: { id: "a", name: "A" },
    },
    {
      kind: "message",
      id: "m3",
      at: 4,
      from: { kind: "person" },
      text: "and more",
      delivery: { state: "accepted", turn: "t1", steered: true },
    },
  ] as AgentEntry[];
  const rows = publicRows(entries);
  expect(turnMarks(rows, entries)).toEqual([
    { key: "m1", question: "Ask A", answer: "A answers" },
    { key: "m2", question: "Ask B", answer: undefined },
  ]);
});

test("a message that names no turn: the answer after it previews under it", () => {
  const entries = [
    {
      kind: "message",
      id: "m1",
      at: 1,
      from: { kind: "person" },
      text: "Plan the sprint",
      delivery: { state: "accepted" },
    },
    {
      kind: "reply",
      id: "r1",
      at: 2,
      turn: "t9",
      text: "Three stories fit.",
      agent: { id: "a", name: "A" },
    },
  ] as AgentEntry[];
  const rows = publicRows(entries);
  expect(turnMarks(rows, entries)).toEqual([
    { key: "m1", question: "Plan the sprint", answer: "Three stories fit." },
  ]);
});

test("a finished turn's fold keeps its summary while its steps do, and is named again when the quarks' tools change", () => {
  const history: Entry[] = [
    asked(),
    tool("s:1", "t", "completed", "other", onMatter("matter_tasks_add")),
    say("a1", "Added.", { final: true } as Partial<Entry>),
    ended("completed"),
  ];
  const summary = (entries: Entry[], tools?: QuarkTools) => {
    const row = publicRows(publicEntries(entries), tools).find((each) => each.kind === "agent");
    return row?.kind === "agent" ? row.fold?.summary : undefined;
  };
  const first = summary(history, quarkTools);
  // A word streamed into the next turn leaves the earlier fold as it was.
  const streaming: Entry[] = [
    ...history,
    { kind: "user", id: "u2", at: 2, text: "again", delivery: { state: "accepted", turn: "t2" } },
    { kind: "agent", engine: "claude", id: "a2", at: 2, turn: "t2", text: "Looking" },
  ];
  expect(summary(streaming, quarkTools)).toBe(first);
  // Another catalog names it again.
  const renamed: QuarkTools = (name) =>
    name === "matter_tasks_add"
      ? { title: "Add a to-do", quark: "Tasks", icon: undefined }
      : undefined;
  expect(summary(streaming, renamed)?.[0]?.text).toContain("Add a to-do");
});

test("an app shows under its step once its call runs: never while that call waits for approval, nor once declined, and on through its own calls' approvals", () => {
  const step = { id: "s1:toolu_1", status: "pending" as const };
  expect(appShown(step, [])).toBe(true);
  // The engine asks about the call itself: the approval shows there instead.
  expect(appShown(step, [{ call: step.id }])).toBe(false);
  expect(appShown(step, [{ call: "s1:toolu_2" }])).toBe(true);
  // The app, running, asks about a call of its own: it stays.
  expect(appShown({ ...step, status: "completed" }, [{ call: step.id, app: true }])).toBe(true);
  expect(appShown({ ...step, status: "declined" }, [])).toBe(false);
});

test("a task that ended reads by whose tool and which, by their titles, and how it ended, with no IDs", () => {
  const ran = {
    id: "t-7874fc17",
    owner: { id: "tasks", title: "Tasks" },
    tool: "matter_tasks_add",
  };
  const lines = [
    taskLine({ ...ran, status: "done" }, quarkTools),
    taskLine({ ...ran, status: "declined" }, quarkTools),
    taskLine({ ...ran, status: "cancelled" }, quarkTools),
    taskLine({ ...ran, status: "failed", reason: "The list is full." }, quarkTools),
  ];
  for (const line of lines) {
    expect(line).toContain("Tasks");
    expect(line).toContain("Add a task");
    expect(line).not.toContain("t-7874fc17");
    expect(line).not.toContain("matter_tasks_add");
  }
  expect(new Set(lines).size).toBe(4);
  expect(lines[0]).toBe("Tasks · Add a task · Done");
  expect(lines[3]).toContain("The list is full.");
  // Matter's own tool, by its catalog title.
  const install = taskLine({
    id: "t-1",
    owner: { id: "matter", title: "Matter" },
    tool: "matter_quark_install",
    status: "done",
  });
  expect(install).not.toContain("matter_quark_install");
});

test("a subagent's result that only repeats its last words, which its work draws, isn't drawn again; one that says more is", () => {
  const report = "The simplest is **provider**.\n\n| a | b |";
  const call = { ...tool("c1", "Find the simplest", "completed"), output: report };
  const work = (last: string) => [
    { kind: "text" as const, key: "w1", text: "First I'll list the examples.", turn: null },
    { kind: "text" as const, key: "w2", text: last, turn: null },
  ];
  expect(resultRepeats(call, work(`${report}\n`))).toBe(true);
  expect(resultRepeats(call, work("Something else entirely."))).toBe(false);
  expect(resultRepeats(call, [])).toBe(false);
});

test("a stopped turn folds its steps too, keeping in view what it last said; a failed one folds nothing", () => {
  const work = (outcome: "cancelled" | "interrupted" | "failed", after?: string): Entry[] => [
    asked(),
    say("a1", "I'll read each example first."),
    tool("c1", "Read appearance", "completed", "read"),
    tool("c2", "Read consumer", "cancelled", "read"),
    ...(after ? [say("a2", after)] : []),
    ended(outcome),
  ];
  const shown = (row: Extract<ReturnType<typeof agentRow>, { kind: "agent" }>) =>
    row.parts.map((part) => (part.kind === "text" ? part.text : part.kind));
  // It ended on a call: what it said before its calls is the last it said,
  // and an agent's words to the person never fold into its work.
  for (const outcome of ["cancelled", "interrupted"] as const) {
    const row = agentRow(work(outcome));
    expect(row.fold?.steps.map((part) => part.kind)).toEqual(["tool", "tool"]);
    expect(shown(row)).toEqual(["I'll read each example first."]);
  }
  // Words after its last call are the last it said: the earlier ones fold with the steps.
  expect(shown(agentRow(work("cancelled", "Stopping here.")))).toEqual(["Stopping here."]);
  // Ending on a call after it spoke twice, only the later words are the last it said.
  const twice = agentRow([
    asked(),
    say("a0", "Looking at the settings."),
    tool("c0", "Read settings", "completed", "read"),
    say("a1", "Now each example."),
    tool("c1", "Read appearance", "cancelled", "read"),
    ended("cancelled"),
  ]);
  expect(shown(twice)).toEqual(["Now each example."]);
  expect(twice.fold?.steps.map((part) => part.kind)).toEqual(["text", "tools"]);
  expect(agentRow(work("failed")).fold).toBeUndefined();
});

test("a question the person answered reads in the words they read and gave, in place of the call that asked, and never folds", () => {
  const replied = (reply: Extract<Entry, { kind: "asked" }>["reply"], call?: string): Entry => ({
    kind: "asked",
    engine: "claude",
    id: "q1",
    at: 1,
    askedAt: 0,
    turn: "t1",
    ...(call ? { call } : {}),
    reply,
  });
  const chose = {
    kind: "answered" as const,
    answers: [
      { question: "Which quark?", chose: ["Shipped This Week"] },
      { question: "Which platforms?", chose: ["macOS"], said: "BSD" },
      { question: "Token", secret: true },
    ],
  } satisfies Extract<Entry, { kind: "asked" }>["reply"];
  const row = agentRow([
    asked(),
    say("a1", "Hi Sam."),
    tool("c1", "Read notes", "completed", "read"),
    tool("ask", "Ask a question", "completed"),
    replied(chose, "ask"),
    say("a2", "Building it."),
    ended("completed"),
  ]);
  // The call that asked isn't a step: the row that says what was asked stands for it.
  expect(row.parts.map((part) => part.kind)).toEqual(["asked", "text"]);
  expect(row.fold?.steps.map((part) => part.kind)).toEqual(["text", "tool"]);
  const part = row.parts[0];
  expect(part?.kind === "asked" && askedLines(part.asked)).toEqual([
    { asked: "Asked: Which quark?", replied: "You chose Shipped This Week" },
    { asked: "Asked: Which platforms?", replied: "You chose macOS and said: BSD" },
    { asked: "Asked: Token", replied: "You answered" },
  ]);
  // A form's own words lead what it asked.
  expect(
    askedLines({
      message: "Set up the quark",
      reply: { kind: "answered", answers: [{ question: "Colour", chose: [], said: "teal" }] },
    }),
  ).toEqual([
    { asked: "Asked: Set up the quark" },
    { asked: "Asked: Colour", replied: "You said: teal" },
  ]);
  // What the person left empty stays, as asked and not answered.
  expect(
    askedLines({
      reply: {
        kind: "answered",
        answers: [
          { question: "Which route should we use?", chose: ["Alpha"] },
          { question: "Which extras should we include?", chose: [] },
        ],
      },
    }),
  ).toEqual([
    { asked: "Asked: Which route should we use?", replied: "You chose Alpha" },
    { asked: "Asked: Which extras should we include?", replied: "You gave no answer" },
  ]);
  // A decline is said once, for everything asked.
  expect(
    askedLines({ reply: { kind: "declined", questions: ["Which quark?", "Which platforms?"] } }),
  ).toEqual([
    { asked: "Asked: Which quark?" },
    { asked: "Asked: Which platforms?", replied: "You declined" },
  ]);
  expect(askedLines({ message: "Go on?", reply: { kind: "declined", questions: [] } })).toEqual([
    { asked: "Asked: Go on?", replied: "You declined" },
  ]);
  // A form that asked for nothing more than a yes says the person gave it.
  expect(askedLines({ message: "Go on?", reply: { kind: "answered", answers: [] } })).toEqual([
    { asked: "Asked: Go on?", replied: "You accepted" },
  ]);
  // A call that failed although the person answered keeps its failure in view
  // beside what they answered; one they declined ends as their decline.
  const failed = (reply: Extract<Entry, { kind: "asked" }>["reply"]) =>
    agentRow([asked(), tool("ask", "Ask a question", "failed"), replied(reply, "ask")]).parts.map(
      (part) => part.kind,
    );
  expect(failed(chose)).toEqual(["tool", "asked"]);
  expect(failed({ kind: "declined", questions: ["Which quark?"] })).toEqual(["asked"]);
  // One that names no call, as an MCP server's form, reads where it was answered, its steps beside it.
  const apart = agentRow([
    asked(),
    tool("c1", "Read notes", "in_progress", "read"),
    replied({ kind: "declined", questions: ["Name"] }),
  ]);
  expect(apart.parts.map((part) => part.kind)).toEqual(["tool", "asked"]);
});

test("a turn the person stopped says Stopped, as no problem", () => {
  expect(
    rowsOf([asked(), say("a1", "Hi Sam."), ended("cancelled")]).flatMap((row) =>
      row.kind === "line" ? [[row.text, row.tone]] : [],
    ),
  ).toEqual([["Stopped", "info"]]);
});

test("a message steered into a turn Stop ended may not have been read when nothing of that turn came after it", () => {
  const steer = (extra: Partial<Entry> = {}): Entry =>
    ({
      kind: "user",
      id: "u2",
      at: 1,
      text: "and b.ts",
      delivery: { state: "accepted", turn: "t1", steered: true },
      ...extra,
    }) as Entry;
  const unread = (entries: Entry[]) => [...maybeUnread(publicEntries(entries))];
  const before = [asked(), say("a1", "Looking.")];
  // Its engine took it, and Stop came before the agent said or did anything after it.
  expect(unread([...before, steer(), ended("cancelled")])).toEqual(["u2"]);
  expect(unread([...before, steer(), ended("interrupted")])).toEqual(["u2"]);
  // Anything the agent did in that turn after it came after reading it.
  expect(unread([...before, steer(), say("a2", "And b.ts."), ended("cancelled")])).toEqual([]);
  expect(
    unread([...before, steer(), tool("c1", "Read b.ts", "cancelled", "read"), ended("cancelled")]),
  ).toEqual([]);
  // A subagent's work says nothing of whether the agent read it.
  expect(
    unread([
      ...before,
      steer(),
      { ...tool("c2", "Search", "cancelled"), parent: "c0" } as Entry,
      ended("cancelled"),
    ]),
  ).toEqual(["u2"]);
  // A turn that ended on its own, or still runs, read it or will.
  expect(unread([...before, steer(), ended("completed")])).toEqual([]);
  expect(unread([...before, steer()])).toEqual([]);
  // One that came for the person, a schedule's run, has no box to go back to.
  expect(
    unread([...before, steer({ schedule: { id: "s", occurrence: "s@1" } }), ended("cancelled")]),
  ).toEqual([]);
});

test("rows carry what the transcript draws beyond their words: each answer's number and end, a fork's carried answers, a stopped or failed turn's end", () => {
  const person = (id: string, turn: string): AgentEntry => ({
    kind: "message",
    id,
    at: 1,
    from: { kind: "person" },
    text: id,
    delivery: { state: "accepted", turn },
  });
  const reply = (turn: string): AgentEntry => ({
    kind: "reply",
    id: `r${turn}`,
    at: 2,
    turn,
    text: "ok",
  });
  const ended = (turn: string, more: object = {}): AgentEntry =>
    ({ kind: "turn", id: turn, at: 3, outcome: "completed", ...more }) as AgentEntry;
  const rows = publicRows([
    {
      kind: "fork",
      id: "f",
      at: 0,
      from: { conversation: { kind: "matter" }, turn: "t1", title: "Matter" },
    },
    person("m1", "t1"),
    reply("t1"),
    ended("t1"),
    person("m2", "t2"),
    reply("t2"),
    ended("t2", { outcome: "cancelled" }),
    person("m3", "t3"),
    reply("t3"),
    ended("t3", {
      outcome: "failed",
      reason: "usage limit",
      cause: { kind: "usageLimit", resetsAt: 9 },
    }),
  ]);
  expect(
    rows.flatMap((row) =>
      row.kind === "agent"
        ? [[row.ordinal, row.end?.id, row.inherited === true]]
        : row.kind === "line"
          ? [[row.text, row.end?.id, row.latest === true]]
          : [],
    ),
  ).toEqual([
    [1, "t1", true],
    [2, "t2", false],
    // A stop the person chose is no failure: its line carries no end to act on.
    ["Stopped", undefined, false],
    [3, "t3", false],
    ["Didn't finish: usage limit", "t3", true],
  ]);
});

test("a usage limit's line goes once a later turn finishes on any model, and stays while none has", () => {
  const person = (id: string, turn: string): AgentEntry => ({
    kind: "message",
    id,
    at: 1,
    from: { kind: "person" },
    text: id,
    delivery: { state: "accepted", turn },
  });
  const ended = (turn: string, more: object = {}): AgentEntry =>
    ({ kind: "turn", id: turn, at: 3, outcome: "completed", ...more }) as AgentEntry;
  const limited = ended("t1", {
    outcome: "failed",
    reason: "usage limit",
    cause: { kind: "usageLimit" },
  });
  const lines = (entries: AgentEntry[]) =>
    publicRows(entries).flatMap((row) =>
      row.kind === "line" ? [[row.text, row.latest === true]] : [],
    );
  const before = [person("m1", "t1"), limited, person("m2", "t2")];
  // The model switched, and its turn failed or was stopped: the limit still says what to do.
  expect(lines([...before, ended("t2", { outcome: "failed", reason: "boom" })])).toEqual([
    ["Didn't finish: usage limit", false],
    ["Didn't finish: boom", true],
  ]);
  expect(lines([...before, ended("t2", { outcome: "cancelled" })])).toEqual([
    ["Didn't finish: usage limit", false],
    ["Stopped", false],
  ]);
  // A turn after it went through: the limit is stale.
  expect(
    lines([...before, { kind: "reply", id: "r2", at: 2, turn: "t2", text: "ok" }, ended("t2")]),
  ).toEqual([]);
});

test("Matter's prompt for the first greeting isn't drawn: the person sees only the answer", () => {
  const prompt = (id: string) =>
    ({
      kind: "message",
      id,
      at: 1,
      from: { kind: "matter" },
      text: "Greet the person.",
      delivery: { state: "accepted", turn: "t1" },
    }) as AgentEntry;
  expect(publicRows([prompt(FIRST_OPEN_GREETING_ID)])).toEqual([]);
  // any other word from Matter still shows
  expect(publicRows([prompt("report-1")]).map((row) => row.kind)).toEqual(["matter"]);
});

/* ── One answer per exchange ── */

const began = (turn: string, at = 1): Entry => ({
  kind: "start",
  id: `s-${turn}`,
  at,
  turn,
  engine: "claude",
});
const reply = (id: string, turn: string, text: string): Entry => ({
  kind: "agent",
  engine: "claude",
  id,
  at: 2,
  turn,
  text,
});
const turnEnd = (id: string, at = 3): Entry => ({
  kind: "turn",
  id,
  at,
  engine: "claude",
  outcome: "completed",
});
const person = (id: string, turn: string): Entry => ({
  kind: "user",
  id,
  at: 1,
  text: "Do it",
  delivery: { state: "accepted", turn },
});
const agentsOf = (entries: Entry[]) => {
  const rows = rowsOf(entries);
  return rows.flatMap((row) => (row.kind === "agent" ? [row] : []));
};

test("each turn is a row of its own, one the agent starts by itself too: two turns never read as one answer", () => {
  const agents = agentsOf([
    person("m1", "a"),
    began("a"),
    reply("r1", "a", "Started."),
    turnEnd("a"),
    began("b"),
    reply("r2", "b", "One is back."),
    turnEnd("b"),
    person("m2", "c"),
    began("c"),
    reply("r3", "c", "On it."),
  ]);
  expect(agents.map((row) => [row.turn, row.parts.map((part) => part.key)])).toEqual([
    ["a", ["r1"]],
    ["b", ["r2"]],
    ["c", ["r3"]],
  ]);
});

test("a turn an answer to a question asked without waiting starts is a row of its own", () => {
  const answer: Entry = {
    kind: "matter",
    id: "answer-q1",
    at: 4,
    text: "The person answered.",
    answering: "q1",
    delivery: { state: "accepted", turn: "b" },
  } as Entry;
  const rows = rowsOf([
    person("m1", "a"),
    began("a"),
    reply("r1", "a", "I asked which target."),
    turnEnd("a"),
    answer,
    began("b"),
    reply("r2", "b", "Building for Linux."),
    turnEnd("b"),
  ]);
  // The answer's message draws nothing: its question's row says it.
  expect(rows.map((row) => row.kind)).toEqual(["user", "agent", "agent"]);
  expect(rows.flatMap((row) => (row.kind === "agent" ? [row.turn] : []))).toEqual(["a", "b"]);
});

test("a turn carried on after a cut-off is a row of its own, under the cut-off's line", () => {
  const rows = rowsOf([
    person("m1", "a"),
    began("a"),
    reply("r1", "a", "Building it."),
    {
      kind: "turn",
      id: "a",
      at: 2,
      engine: "claude",
      outcome: "interrupted",
      reason: "Matter quit",
      cutOff: true,
    },
    {
      kind: "matter",
      id: continueId("a"),
      at: 3,
      text: CONTINUE_TEXT,
      delivery: { state: "accepted", turn: "b" },
    } as Entry,
    began("b", 4),
    reply("r2", "b", "Built."),
    turnEnd("b", 5),
  ]);
  expect(rows.map((row) => (row.kind === "agent" ? `agent ${row.turn}` : row.kind))).toEqual([
    "user",
    "agent a",
    "line",
    "agent b",
  ]);
});

test("what was noted between two turns keeps them apart", () => {
  const agents = agentsOf([
    person("m1", "a"),
    began("a"),
    reply("r1", "a", "Started."),
    { kind: "note", id: "n", at: 2, text: "Lost access", tone: "problem", turn: "a" } as Entry,
    turnEnd("a"),
    began("b"),
    reply("r2", "b", "Back."),
  ]);
  expect(agents).toHaveLength(2);
});

test("each turn folds to its own answer under its own time, and one that wakes the agent reads under it", () => {
  const run: Entry[] = [
    person("m1", "a"),
    began("a", 1_000),
    reply("r1", "a", "Started."),
    tool2("c1", "a"),
    reply("r2", "a", "They run."),
    turnEnd("a", 2_000),
  ];
  const once = agentsOf(run)[0];
  expect(once?.took).toBe(1_000);
  expect(once?.parts.map((part) => part.key)).toEqual(["r2"]);

  // What ended stays as it was, and the running turn is a row under it.
  const [ended, waking] = agentsOf([...run, began("b", 3_000), reply("r3", "b", "One is back.")]);
  expect(ended?.fold?.steps.map((part) => part.key)).toEqual(["r1", "c1"]);
  expect(ended?.took).toBe(1_000);
  expect(ended?.parts.map((part) => part.key)).toEqual(["r2"]);
  expect(waking?.fold).toBeUndefined();
  expect(waking?.parts.map((part) => part.key)).toEqual(["r3"]);

  const [first, done] = agentsOf([
    ...run,
    began("b", 3_000),
    tool2("c2", "b"),
    reply("r3", "b", "All back, and this is what they found."),
    turnEnd("b", 5_000),
  ]);
  expect(first?.parts.map((part) => part.key)).toEqual(["r2"]);
  expect(done?.fold?.steps.map((part) => part.key)).toEqual(["c2"]);
  expect(done?.took).toBe(2_000);
  expect(done?.parts.map((part) => part.key)).toEqual(["r3"]);
});

test("each turn keeps its own answer in view, and what it said in passing folds", () => {
  const long = "The real answer, at some length, which a short follow-up mustn't bury.";
  const rows = agentsOf([
    person("m1", "a"),
    began("a"),
    tool2("c1", "a"),
    reply("r1", "a", "Started."),
    turnEnd("a"),
    began("b"),
    reply("r2", "b", long),
    turnEnd("b"),
    began("c"),
    reply("r3", "c", "Nothing new."),
    turnEnd("c"),
  ]);
  expect(rows.map((row) => row.parts.map((part) => part.key))).toEqual([["r1"], ["r2"], ["r3"]]);
  expect(rows.map((row) => row.fold?.steps.map((part) => part.key))).toEqual([
    ["c1"],
    undefined,
    undefined,
  ]);
  // A turn's words before its last call fold with its work; its answer stays.
  const passing = agentsOf([
    person("m1", "a"),
    began("a"),
    reply("r1", "a", "Looking."),
    tool2("c1", "a"),
    reply("r2", "a", "Found it."),
    turnEnd("a"),
  ]);
  expect(passing.map((row) => row.parts.map((part) => part.key))).toEqual([["r2"]]);
  expect(passing[0]?.fold?.steps.map((part) => part.key)).toEqual(["r1", "c1"]);
  // With no work, there's nothing to fold: words alone all stay.
  const talk = agentsOf([
    person("m1", "a"),
    began("a"),
    reply("r1", "a", "Started."),
    turnEnd("a"),
    began("b"),
    reply("r2", "b", long),
    turnEnd("b"),
    began("c"),
    reply("r3", "c", "Nothing new."),
    turnEnd("c"),
  ]);
  expect(talk.map((row) => row.parts.map((part) => part.key))).toEqual([["r1"], ["r2"], ["r3"]]);
  expect(talk.map((row) => row.fold)).toEqual([undefined, undefined, undefined]);
});

test("a turn stopped after the answer leaves that answer's turn as it was", () => {
  const long = "The real answer, at some length, which stopping what came after mustn't bury.";
  const [answered, stopped] = agentsOf([
    person("m1", "a"),
    began("a"),
    reply("r1", "a", long),
    turnEnd("a"),
    began("b"),
    tool2("c1", "b"),
    { kind: "turn", id: "b", at: 4, engine: "claude", outcome: "cancelled" },
  ]);
  expect(answered?.parts.map((part) => part.key)).toEqual(["r1"]);
  expect(stopped?.parts).toEqual([]);
  expect(stopped?.fold?.steps.map((part) => part.key)).toEqual(["c1"]);
});

test("a turn that said nothing after its last step keeps that step in view, and the turn before keeps its answer", () => {
  const [said, quiet] = agentsOf([
    person("m1", "a"),
    began("a"),
    reply("r1", "a", "The answer."),
    turnEnd("a"),
    began("b"),
    tool2("c1", "b"),
    turnEnd("b"),
  ]);
  expect(said?.parts.map((part) => part.key)).toEqual(["r1"]);
  expect(quiet?.fold).toBeUndefined();
  expect(quiet?.parts.map((part) => part.kind)).toEqual(["tool"]);
});

test("the rail's mark and a fork's carried rows read across an exchange", () => {
  const entries: Entry[] = [
    person("m1", "a"),
    began("a"),
    reply("r1", "a", "Started."),
    turnEnd("a"),
    began("b"),
    reply("r2", "b", "The answer."),
    turnEnd("b"),
  ];
  const publicOnes = publicEntries(entries);
  const [mark] = turnMarks(publicRows(publicOnes), publicOnes);
  expect(mark?.answer).toBe("The answer.");
});

test("a turn is heard for its own words, not those of the turns on its row", () => {
  const entries: Entry[] = [
    person("m1", "a"),
    began("a"),
    reply("r1", "a", "Started."),
    tool2("c1", "a", { subagent: { description: "Watch", state: "running" } }),
    turnEnd("a"),
    began("b"),
    reply("r2", "b", "One is back."),
    turnEnd("b"),
  ];
  const rows = rowsOf(entries);
  const heard = turnAnnouncement(
    rows,
    { kind: "turn", id: "b", at: 3, outcome: "completed" },
    "Claude",
  );
  expect(heard).toContain("One is back.");
  expect(heard).not.toContain("Started.");
});

test("a subagent's report that doesn't say how it ended draws nothing, and the turn it starts is a row of its own", () => {
  const report: Entry = {
    kind: "matter",
    id: "rep",
    at: 2,
    text: 'Codex subagent "Survey" answered',
    data: "Done.",
    report: "c1",
    delivery: { state: "accepted", turn: "b" },
  };
  const rows = rowsOf([
    person("m1", "a"),
    began("a"),
    reply("r1", "a", "Started."),
    turnEnd("a"),
    report,
    began("b"),
    reply("r2", "b", "It's back."),
  ]);
  expect(rows.map((row) => row.kind)).toEqual(["user", "agent", "agent"]);
});

/* ── Subagents as one row ── */

function tool2(id: string, turn: string, more: Partial<ToolEntry> = {}): ToolEntry {
  return {
    kind: "tool",
    engine: "claude",
    id,
    at: 1,
    turn,
    title: id,
    status: "completed",
    ...more,
  };
}
const subagentCall = (
  id: string,
  state: "running" | "done" | "failed" | "stopped" = "running",
  more: Partial<ToolEntry> = {},
): ToolEntry =>
  tool2(id, "a", {
    toolKind: "think",
    status: state === "running" ? "in_progress" : "completed",
    subagent: { description: `Do ${id}`, state },
    ...more,
  });
const partsOf = (entries: Entry[]) => {
  const row = agentsOf(entries)[0];
  return row?.parts ?? [];
};

test("subagents started together are one part, past thinking, and words part them", () => {
  const thought: Entry = {
    kind: "thought",
    engine: "claude",
    id: "th",
    at: 1,
    turn: "a",
    text: "Hm",
  };
  expect(
    partsOf([subagentCall("s1"), thought, subagentCall("s2")]).map((part) => [part.kind, part.key]),
  ).toEqual([
    ["subagents", "subagents:s1"],
    ["thought", "th"],
  ]);
  expect(
    partsOf([subagentCall("s1"), reply("r", "a", "And"), subagentCall("s2")]).map(
      (part) => part.key,
    ),
  ).toEqual(["subagents:s1", "r", "subagents:s2"]);
});

test("a finished turn folds its steps and keeps each subagent it started in view, where it started it", () => {
  const thought: Entry = {
    kind: "thought",
    engine: "claude",
    id: "th",
    at: 1,
    turn: "a",
    text: "Two will do",
  };
  const [row] = agentsOf([
    person("m1", "a"),
    began("a"),
    thought,
    tool2("c1", "a", { toolKind: "read" }),
    reply("r1", "a", "Starting one of each:"),
    subagentCall("s1", "done"),
    subagentCall("s2", "failed"),
    reply("r2", "a", "Both are back."),
    turnEnd("a"),
  ]);
  // Both stay out of the fold, closed or open, a row each before the answer.
  expect(row?.parts.map((part) => part.key)).toEqual(["subagents:s1", "r2"]);
  const [stack] = row?.parts ?? [];
  expect(stack?.kind === "subagents" && stack.calls.map((part) => part.key)).toEqual(["s1", "s2"]);
  // The fold keeps the thinking, the call and the words in passing; its line counts no subagent.
  expect(row?.fold?.steps.map((part) => part.kind)).toEqual(["tools", "text"]);
  expect(row?.fold?.summary.map((group) => group.text)).toEqual(["Read 1 file", "Thought"]);
});

test("a call counts as a subagent's by its state, its kind, or the work under it", () => {
  const counted = (call: ToolEntry, ...work: Entry[]) => {
    const [part] = partsOf([call, ...work]);
    return part?.kind === "subagents";
  };
  expect(counted(subagentCall("s1"))).toBe(true);
  expect(counted(tool2("c", "a", { toolKind: "think", status: "in_progress" }))).toBe(true);
  expect(counted(tool2("c", "a"), { ...tool2("in", "a"), parent: "c" })).toBe(true);
  expect(counted(tool2("c", "a", { toolKind: "read" }))).toBe(false);
});

test("what a subagent was asked comes from its input's prompt, or its input where that's the prompt", () => {
  expect(askedOf({ input: '{"description":"x","prompt":"Map it"}' })).toBe("Map it");
  expect(askedOf({ input: "Map it" })).toBe("Map it");
  // Cut at the transcript's cap, it reads as neither.
  expect(askedOf({ input: '{"description":"x","prompt":"Map i' })).toBeUndefined();
  expect(askedOf({ input: '{"description":"x"}' })).toBeUndefined();
  expect(askedOf({})).toBeUndefined();
});

const subagentConversation = (entries: Entry[]) => {
  const given = publicEntries(entries);
  const part = findCall(publicRows(given), "s1");
  if (!part) throw new Error("No subagent");
  return subagentEntries(given, part, "Parent");
};

test("a subagent's conversation projects its own work and preserves nested ownership", () => {
  const work: Entry[] = [
    { ...tool2("in1", "a", { title: "Read a", toolKind: "read" }), parent: "s1" },
    { ...tool2("in2", "a", { title: "Read b", toolKind: "read" }), parent: "s1" },
    { ...reply("w", "a", "Two copies."), parent: "s1" } as Entry,
    reply("unrelated", "a", "Parent's words"),
  ];
  const live = subagentConversation([subagentCall("s1"), ...work]);
  expect(live.some((entry) => entry.id === "unrelated")).toBe(false);
  expect(live.filter((entry) => entry.kind === "tool").map((entry) => entry.parent)).toEqual([
    undefined,
    undefined,
  ]);
  expect(live.some((entry) => entry.kind === "turn")).toBe(false);
  const ended = subagentConversation([
    subagentCall("s1", "done", { output: "Agent 7 answered.\n\nTwo copies." }),
    ...work,
  ]);
  expect(ended.filter((entry) => entry.kind === "reply").map((entry) => entry.text)).toEqual([
    "Two copies.",
  ]);
  expect(ended.at(-1)).toMatchObject({ kind: "turn", outcome: "completed" });
  const row = publicRows(ended).find((row) => row.kind === "agent");
  expect(row?.kind === "agent" && row.fold?.summary.map((group) => group.text)).toEqual([
    "Read 2 files",
  ]);
  const nested = subagentConversation([
    subagentCall("s1"),
    { ...subagentCall("s2"), parent: "s1" },
    { ...reply("deep", "a", "Nested words"), parent: "s2" } as Entry,
  ]);
  expect(nested.find((entry) => entry.id === "deep")).toMatchObject({ parent: "s2" });
});

test("a call is found wherever its row draws it", () => {
  const rows = rowsOf([
    person("m1", "a"),
    began("a"),
    subagentCall("s1", "done"),
    { ...subagentCall("s2", "done"), parent: "s1" },
    reply("r", "a", "Done."),
    turnEnd("a"),
  ]);
  expect(findCall(rows, "s1")?.key).toBe("s1");
  expect(findCall(rows, "s2")?.key).toBe("s2");
  expect(findCall(rows, "gone")).toBeUndefined();
});

test("a capped result gives way to the recorded whole report, without repeating tool instructions", () => {
  const words = "Two copies of Zod, and here is why at length. ".repeat(20);
  const projected = subagentConversation([
    subagentCall("s1", "done", {
      output: `Agent 7 answered.\n\n${words.slice(0, 600)}…`,
      outputChars: 40_000,
    }),
    { ...reply("w", "a", words), parent: "s1" } as Entry,
  ]);
  expect(projected.filter((entry) => entry.kind === "reply").map((entry) => entry.text)).toEqual([
    words,
  ]);
});

test.each([
  ["Deployment failed…", 18],
  ["A long handback of its own…", 40_000],
])("a distinct report stays the final answer: %s", (report, chars) => {
  const projected = subagentConversation([
    subagentCall("s1", "done", { output: report, outputChars: chars }),
    { ...reply("w", "a", "Passing words."), parent: "s1" } as Entry,
  ]);
  expect(projected.at(-2)).toMatchObject({ kind: "reply", text: report, final: true });
});

test("an answer whose subagent still waits reads Waiting where it arrived, never Finished", () => {
  const rows = rowsOf([
    person("m1", "a"),
    began("a"),
    subagentCall("s1", "running"),
    turnEnd("a"),
    began("b", 5),
    {
      kind: "matter",
      id: "rep",
      at: 5,
      text: 'Claude subagent "Do s1" answered',
      report: "s1",
      ended: { state: "done", line: "The build runs.", waits: true },
      delivery: { state: "accepted", turn: "b" },
    },
  ]);
  const row = rows[2];
  expect(row).toMatchObject({ kind: "subagent-ended", end: { line: "The build runs." } });
  expect(row?.kind === "subagent-ended" && ENDED_WORDS[row.end.state]).toBe("Waiting");
});

test("a subagent's end reads as its row where it arrived, before the turn it starts", () => {
  const end: Entry = {
    kind: "matter",
    id: "rep",
    at: 5,
    text: 'Codex subagent "Do s1" answered',
    data: "It ran in mode default:\n\nAll green.",
    report: "s1",
    ended: { state: "done", line: "All green." },
    delivery: { state: "accepted", turn: "b" },
  };
  const before = [
    person("m1", "a"),
    began("a"),
    subagentCall("s1", "done"),
    turnEnd("a"),
    // Its record came as the turn it started began.
    began("b", 5),
    end,
  ];
  // Nothing said yet in the turn it started: that turn's output follows it.
  const went = rowsOf(before);
  expect(went.map((row) => row.kind)).toEqual(["user", "agent", "subagent-ended"]);
  expect(liveRowOf(went, { agent: { id: "claude" }, turn: "b" })).toBe(went[2]);
  const rows = rowsOf([...before, reply("r2", "b", "It's back.")]);
  expect(rows.map((row) => row.kind)).toEqual(["user", "agent", "subagent-ended", "agent"]);
  expect(rows[2]).toMatchObject({
    key: "rep",
    part: { key: "s1" },
    end: { key: "rep", at: 5, state: "done", line: "All green." },
  });
});

test("a subagent's end a wait took reads as its row where it arrived, in the turn that waited", () => {
  const end: Entry = {
    kind: "matter",
    id: "rep",
    at: 5,
    text: 'Codex subagent "Do s1" failed',
    report: "s1",
    ended: { state: "failed", line: "Out of tokens" },
    delivery: { state: "carried" },
  };
  const rows = rowsOf([
    person("m1", "a"),
    began("a"),
    subagentCall("s1", "failed"),
    end,
    reply("r2", "a", "It failed; I'll do it."),
    turnEnd("a"),
  ]);
  expect(rows.map((row) => row.kind)).toEqual(["user", "agent", "subagent-ended", "agent"]);
  expect(rows[2]).toMatchObject({
    part: { key: "s1" },
    end: { state: "failed", line: "Out of tokens" },
  });
});

test("a subagent's report that didn't arrive draws as any message that didn't", () => {
  const report = (delivery: Extract<Entry, { kind: "matter" }>["delivery"]): Entry => ({
    kind: "matter",
    id: "rep",
    at: 2,
    text: 'Codex subagent "Survey" answered',
    report: "c1",
    delivery,
  });
  expect(rowsOf([report({ state: "accepted", turn: "b" })]).map((row) => row.kind)).toEqual([]);
  expect(rowsOf([report({ state: "unknown", turn: "b" } as never)]).map((row) => row.kind)).toEqual(
    ["matter"],
  );
});

test("what the agent's status says is its latest thought, not a subagent's or an earlier turn's", () => {
  const thinking = (entries: Entry[]) => agentThinking(publicEntries(entries), "a");
  const thought: Entry = {
    kind: "thought",
    engine: "claude",
    id: "th",
    at: 1,
    turn: "a",
    text: "First\n**Then this**",
  };
  expect(thinking([began("a")])).toBeUndefined();
  expect(thinking([began("a"), thought])).toBe("Then this");
  // The step it is on has its own line.
  expect(thinking([began("a"), thought, tool2("c", "a", { status: "in_progress" })])).toBe(
    "Then this",
  );
  const subagent: Entry = { ...thought, id: "sub", text: "A subagent's", parent: "s1" } as Entry;
  expect(thinking([began("a"), thought, subagent])).toBe("Then this");
  expect(thinking([{ ...thought, turn: "z" } as Entry, began("a")])).toBeUndefined();
});

test("a long path in a one-line status reads as its file's name", () => {
  expect(shortPaths("Reading ~/Projects/matter/src/ui/Transcript.tsx")).toBe(
    "Reading Transcript.tsx",
  );
  expect(shortPaths("wc -l /Users/a/b/flow.ts now")).toBe("wc -l flow.ts now");
  expect(shortPaths("see src/ui/glide.ts")).toBe("see glide.ts");
  expect(shortPaths("C:\\dev\\a\\b.ts ok")).toBe("b.ts ok");
  // What isn't a long path stays as it is.
  expect(shortPaths("https://x.com/a/b/c")).toBe("https://x.com/a/b/c");
  expect(shortPaths("read and/or write")).toBe("read and/or write");
  expect(shortPaths("Reading the logs")).toBe("Reading the logs");
});

test("what waits is held oldest first, a subagent's call's named for the subagent", () => {
  const entries = publicEntries([
    subagentCall("s1"),
    { ...tool2("in", "a", { status: "pending" }), parent: "s1" },
    tool2("own", "a", { status: "pending" }),
  ]);
  const owner = { kind: "matter" as const };
  const approval = (id: string, askedAt: number, call?: string) => ({
    owner,
    kind: "approval" as const,
    approval: { id, askedAt, title: "T", options: [], ...(call ? { call } : {}) },
  });
  const question = {
    owner,
    kind: "question" as const,
    question: { id: "q", askedAt: 2, message: "Q", fields: [] },
  };
  const asks = pendingAsks(
    [approval("a1", 4, "in"), approval("a2", 3, "own"), approval("a3", 1), question],
    entries,
  );
  expect(
    asks.map(({ request, whose }) => [
      request.kind === "approval" ? request.approval.id : "question",
      whose,
    ]),
  ).toEqual([
    ["a3", undefined],
    ["question", undefined],
    ["a2", undefined],
    ["a1", "Do s1"],
  ]);
});

test("a message just sent sits halfway, higher when it wouldn't fit, and never against the top", () => {
  expect(sentMessageLead(800, 100)).toBe(400);
  expect(sentMessageLead(800, 500)).toBe(288);
  expect(sentMessageLead(800, 1_000)).toBe(12);
});

test("a live answer's replacement and completion read their own words and folded work", () => {
  const history: AgentEntry[] = [
    {
      kind: "message",
      id: "q-stream",
      at: 1,
      text: "Check",
      from: { kind: "person" },
      delivery: { state: "accepted", turn: "stream" },
    },
    { kind: "start", id: "s-stream", at: 2, turn: "stream" },
    {
      kind: "tool",
      id: "c-stream",
      at: 3,
      turn: "stream",
      title: "Check",
      toolKind: "execute",
      status: "completed",
    },
  ];
  const reply = (text: string): AgentEntry => ({
    kind: "reply",
    id: "r-stream",
    at: 4,
    turn: "stream",
    text,
  });
  const first = [...history, reply("First")];
  expect(publicRows(first).at(-1)).toMatchObject({
    parts: expect.arrayContaining([expect.objectContaining({ text: "First" })]),
  });
  expect(turnMarks(publicRows(first), first).at(-1)?.answer).toBe("First");
  const second = [...history, reply("First word")];
  expect(publicRows(second).at(-1)).toMatchObject({
    parts: expect.arrayContaining([expect.objectContaining({ text: "First word" })]),
  });
  expect(turnMarks(publicRows(second), second).at(-1)?.answer).toBe("First word");
  const finished: AgentEntry[] = [
    ...second,
    { kind: "turn", id: "stream", at: 5, outcome: "completed" },
  ];
  expect(publicRows(finished).at(-1)).toMatchObject({
    took: 3,
    fold: { steps: expect.arrayContaining([expect.objectContaining({ key: "c-stream" })]) },
  });
  const edited = [
    { ...history[0], text: "Different question" } as AgentEntry,
    ...history.slice(1),
    reply("Changed answer"),
  ];
  expect(turnMarks(publicRows(edited), edited).at(-1)).toMatchObject({
    question: "Different question",
    answer: "Changed answer",
  });
});

test("two cards that waited at once count their shared time once", () => {
  // Shown at 10 s and 11 s, answered at 40 s and 45 s: the person held the
  // turn from 10 s to 45 s, so of its 60 s it worked 25.
  expect(
    workedTime(0, 60_000, [
      { from: 10_000, to: 40_000 },
      { from: 11_000, to: 45_000 },
    ]),
  ).toBe(25_000);
  // One wait inside another, and one that began before the turn.
  expect(
    workedTime(5_000, 60_000, [
      { from: 0, to: 20_000 },
      { from: 8_000, to: 12_000 },
      { from: 30_000, to: 40_000 },
    ]),
  ).toBe(30_000);
});

test("a stopped turn says how long it worked, on the line its steps fold under", () => {
  const row = agentRow([
    asked(),
    started(1_000),
    tool("e1", "Edit a.ts", "completed", "edit"),
    say("a1", "Running the tests."),
    tool("c1", "npm test", "cancelled", "execute"),
    ended("cancelled", 8_000),
  ]);
  expect(row.fold?.summary).toMatchObject([{ text: "Changed 1 file" }]);
  expect(row.took).toBe(7_000);
});

test("a turn that answers with a plan folds its steps over the plan, which stays in view", () => {
  const row = agentRow([
    asked(),
    started(1_000),
    tool("r1", "Read a.ts", "completed", "read"),
    tool("s1", "Search for minify", "completed", "search"),
    {
      kind: "proposal",
      engine: "claude",
      id: "p1",
      at: 1,
      turn: "t1",
      text: "# Cache it",
      state: "open",
    },
    ended("completed", 13_000),
  ]);
  expect(row.fold?.summary).toMatchObject([{ text: "Read 1 file" }, { text: "Searched once" }]);
  expect(row.parts.map((part) => part.kind)).toEqual(["proposal"]);
  expect(row.took).toBe(12_000);
});

test("an agent's answer reads as that agent's from its stamp, even one named You, with an empty or secret answer", () => {
  const rows = (reply: Extract<Entry, { kind: "asked" }>["reply"]) => {
    const [shown] = publicEntries([
      {
        kind: "asked",
        id: "q",
        at: 1,
        askedAt: 0,
        turn: null,
        engine: "claude",
        reply,
        answeredBy: { kind: "quark", quark: "Code", name: "You" },
      },
    ]);
    return shown?.kind === "asked" ? askedLines(shown) : [];
  };
  expect(
    rows({
      kind: "answered",
      answers: [
        { question: "Target?", chose: ["Linux"] },
        { question: "Secret?", secret: true },
      ],
    }),
  ).toEqual([
    { asked: "Asked: Target?", replied: `Answered by the "Code" quark's agent "You": Linux` },
    { asked: "Asked: Secret?", replied: `Answered by the "Code" quark's agent "You"` },
  ]);
  expect(rows({ kind: "answered", answers: [] })).toEqual([
    { asked: "Asked a question", replied: `Answered by the "Code" quark's agent "You"` },
  ]);
});

test("a running turn keeps twenty steps and their intervening thoughts in one ordered run", () => {
  const row = publicRows(twentySteps()).find((row) => row.kind === "agent");
  if (row?.kind !== "agent") throw new Error("No agent row");
  expect(row.parts).toHaveLength(1);
  const run = row.parts[0];
  if (run?.kind !== "tools") throw new Error("No counted run");
  expect(run.parts.map((part) => part.key)).toEqual(
    twentySteps()
      .filter((entry) => entry.kind === "tool" || entry.kind === "thought")
      .map((entry) => entry.id),
  );
  expect(stepsSummary(run.parts)).toEqual([
    { text: "Read 19 files", count: 19, failed: 0, declined: 0 },
    { text: "Thought 19 times", count: 19, failed: 0, declined: 0 },
  ]);
  expect(liveStep(row.parts)?.id).toBe("read-20");
});

test("opening a running work line and ending the turn keep the same step and thought order", () => {
  const [live] = publicRows(twentySteps()).filter((row) => row.kind === "agent");
  const [ended] = publicRows(finishSteps()).filter((row) => row.kind === "agent");
  const run = live?.parts[0];
  expect(live?.parts).toHaveLength(1);
  if (run?.kind !== "tools") throw new Error("No counted run");
  expect(ended?.fold?.steps.map((part) => part.key)).toEqual(run.parts.map((part) => part.key));
});

test("what the agent says separates two running work lines", () => {
  const work = twentySteps();
  const at = work.findIndex((entry) => entry.id === "read-10") + 1;
  work.splice(at, 0, {
    kind: "reply",
    id: "said",
    at: 1220,
    turn: "t",
    agent: { id: "a", name: "Alice" },
    text: "Half the files are counted.",
  });
  const [row] = publicRows(work).filter((row) => row.kind === "agent");
  expect(row?.parts.map((part) => part.kind)).toEqual(["tools", "text", "tools"]);
  expect(row?.parts[1]).toMatchObject({ text: "Half the files are counted." });
});

test("adjacent thoughts after subagents still share one quiet row", () => {
  const task = tool("task", "Inspect the files", "in_progress", "think");
  const thinking = (id: string, text: string): Entry => ({
    kind: "thought",
    engine: "claude",
    id,
    at: 2,
    turn: "t1",
    text,
  });
  const [row] = rowsOf([task, thinking("one", "First thought"), thinking("two", "Second thought")]);
  expect(row?.kind === "agent" && row.parts.map((part) => part.kind)).toEqual([
    "subagents",
    "thought",
  ]);
  expect(row?.kind === "agent" && row.parts[1]).toMatchObject({
    key: "one",
    text: "First thought\n\nSecond thought",
  });
});

test("an item several calls of one reply brought is drawn once, under the last that brought it; the earlier keep their own line", () => {
  const held = (id: string, title: string) => ({
    quark: { id: "code", installation: "i1", title: "Code" },
    kind: "thread-gluon",
    id,
    title,
  });
  const thread = held("t-1", "Particle masses");
  const other = held("t-2", "Lattice notes");
  const call = (id: string, title: string, gluons: ReturnType<typeof held>[]) => ({
    ...tool(id, title, "completed"),
    gluons,
  });
  const rows = rowsOf([
    {
      kind: "message",
      id: "m1",
      at: 1,
      from: { kind: "person" },
      text: "Start it, then rename it",
      delivery: { state: "accepted", turn: "t1" },
    },
    call("c1", "Start a Code thread", [thread]),
    call("c2", "Wait for a Code thread", [thread, other]),
    call("c3", "Rename a Code thread", [thread, thread]),
    { kind: "reply", id: "r1", at: 2, turn: "t1", text: "Renamed." },
    { kind: "turn", id: "t1", at: 3, outcome: "completed" },
  ] as Entry[]);
  const row = rows.find((each) => each.kind === "agent");
  if (row?.kind !== "agent") throw new Error("no answer");
  const calls = [...(row.fold?.steps ?? []), ...row.parts].flatMap(function each(part): {
    id: string;
    held: string[];
  }[] {
    if (part.kind === "tool")
      return [{ id: part.call.id, held: (part.call.gluons ?? []).map((gluon) => gluon.id) }];
    return part.kind === "tools" ? part.parts.flatMap(each) : [];
  });
  expect(calls.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
    { id: "c1", held: [] },
    { id: "c2", held: ["t-2"] },
    { id: "c3", held: ["t-1"] },
  ]);
});

test("each reply draws its own: an item two replies brought is under each", () => {
  const thread = {
    quark: { id: "code", installation: "i1", title: "Code" },
    kind: "thread-gluon",
    id: "t-1",
    title: "Particle masses",
  };
  const turn = (n: number) => [
    {
      kind: "message",
      id: `m${n}`,
      at: n * 10,
      from: { kind: "person" },
      text: "Again",
      delivery: { state: "accepted", turn: `t${n}` },
    },
    { ...tool(`c${n}`, "Read a Code thread", "completed"), turn: `t${n}`, gluons: [thread] },
    { kind: "reply", id: `r${n}`, at: n * 10 + 1, turn: `t${n}`, text: "Read." },
    { kind: "turn", id: `t${n}`, at: n * 10 + 2, outcome: "completed" },
  ];
  const rows = rowsOf([...turn(1), ...turn(2)] as Entry[]);
  const held = rows.flatMap((row) =>
    row.kind === "agent"
      ? row.parts.flatMap((part) => (part.kind === "tool" ? (part.call.gluons ?? []) : []))
      : [],
  );
  expect(held.map((gluon) => gluon.id)).toEqual(["t-1", "t-1"]);
});

test("a subagent's work draws an item once too, under its last call, apart from the reply", () => {
  const thread = {
    quark: { id: "code", installation: "i1", title: "Code" },
    kind: "thread-gluon",
    id: "t-1",
    title: "Particle masses",
  };
  const rows = rowsOf([
    {
      kind: "message",
      id: "m1",
      at: 1,
      from: { kind: "person" },
      text: "Have a helper do it",
      delivery: { state: "accepted", turn: "t1" },
    },
    {
      ...tool("s:task", "Rename it", "completed", "think"),
      subagent: { description: "Rename it", state: "done" },
      gluons: [thread],
    },
    { ...tool("c1", "Read a Code thread", "completed"), parent: "s:task", gluons: [thread] },
    { ...tool("c2", "Rename a Code thread", "completed"), parent: "s:task", gluons: [thread] },
    { kind: "reply", id: "r1", at: 2, turn: "t1", text: "Renamed." },
    { kind: "turn", id: "t1", at: 3, outcome: "completed" },
  ] as Entry[]);
  const row = rows.find((each) => each.kind === "agent");
  if (row?.kind !== "agent") throw new Error("no answer");
  const held = new Map<string, string[]>();
  const visit = (part: Part): void => {
    if (part.kind === "tool") {
      held.set(
        part.call.id,
        (part.call.gluons ?? []).map((gluon) => gluon.id),
      );
      part.work.forEach(visit);
    }
    if (part.kind === "tools") part.parts.forEach(visit);
    if (part.kind === "subagents") part.calls.forEach(visit);
  };
  [...(row.fold?.steps ?? []), ...row.parts].forEach(visit);
  expect(Object.fromEntries(held)).toEqual({
    "s:task": ["t-1"],
    c1: [],
    c2: ["t-1"],
  });
});
