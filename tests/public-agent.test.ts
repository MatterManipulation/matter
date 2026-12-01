import { describe, expect, it } from "vitest";
import {
  answeredOf,
  publicEntry,
  publicOptions,
  publicState,
  settledOf,
} from "../src/agent/public-agent.ts";
import type { SessionView } from "../src/agent/view.ts";
import type { Entry } from "../src/home/transcript.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { AgentJournalKeeper } from "../src/sdk/agent-journal.ts";
import { agentStatusOf } from "../src/sdk/agent-state.ts";

const idle: SessionView = {
  engine: "claude",
  auth: { state: "unknown" },
  connection: { state: "ready" },
  options: [],
  running: false,
  queued: [],
  approvals: [],
  questions: [],
  commands: [],
};
const asked: Entry = {
  kind: "user",
  id: "m1",
  at: 0,
  text: "Build it",
  delivery: { state: "accepted", turn: "t1" },
};
const start: Entry = { kind: "start", id: "s1", at: 0, turn: "t1", engine: "claude" };
const ended = {
  kind: "turn" as const,
  id: "t1",
  at: 1,
  engine: "claude" as const,
  outcome: "completed" as const,
};
/** What the agent said in it, so it answered. */
const reply: Entry = {
  kind: "agent",
  id: "r1",
  at: 1,
  turn: "t1",
  text: "Built.",
  engine: "claude",
};

describe("a turn that said nothing", () => {
  const turnOf = (...said: Entry[]) => [asked, start, ...said, ended];
  it("hasn't answered with nothing of its own, and has with a step or a card the person answered", () => {
    expect(answeredOf(idle, turnOf())).toBe(false);
    const thought: Entry = {
      kind: "thought",
      id: "th",
      at: 0,
      turn: "t1",
      text: "Hmm",
      engine: "claude",
    };
    expect(answeredOf(idle, turnOf(thought))).toBe(false);
    const tool = {
      kind: "tool",
      id: "tl",
      at: 0,
      turn: "t1",
      title: "Read a.ts",
      status: "completed",
      engine: "claude",
    } as Entry;
    expect(answeredOf(idle, turnOf(tool))).toBe(true);
    const card: Entry = {
      kind: "answer",
      id: "an",
      at: 0,
      askedAt: 0,
      turn: "t1",
      decision: "allow_once",
      engine: "claude",
    };
    expect(answeredOf(idle, turnOf(card))).toBe(true);
    // One that failed says why: that is its answer.
    const failed: Entry = { ...ended, outcome: "failed", reason: "Claude is busy" } as Entry;
    expect(answeredOf(idle, [asked, start, failed])).toBe(true);
  });
});

describe("an agent's settled state", () => {
  it("isn't settled once it stops running until its turn's end is written", () => {
    expect(settledOf(idle, [asked, start])).toBe(false);
    expect(settledOf(idle, [asked, start, ended])).toBe(true);
  });

  it("isn't settled while something waits for the person or in its queue", () => {
    const approval = { id: "a", askedAt: 0, title: "Install", options: [] };
    expect(settledOf({ ...idle, approvals: [approval] }, [asked, start, ended])).toBe(false);
    const queued = {
      ...asked,
      id: "m2",
      delivery: { state: "queued" as const, position: [1] },
    };
    expect(settledOf({ ...idle, queued: [queued] }, [asked, start, ended, queued])).toBe(false);
  });

  it("has answered but isn't settled while its engine works in the background", () => {
    expect(answeredOf({ ...idle, background: true }, [asked, start, reply, ended])).toBe(true);
    expect(settledOf({ ...idle, background: true }, [asked, start, ended])).toBe(false);
  });

  it("is settled after a message typed in another client until a turn starts", () => {
    const typed: Entry = {
      ...asked,
      id: "m2",
      delivery: { state: "accepted", turn: "t2" },
      remote: true,
    };
    expect(settledOf(idle, [asked, start, ended, typed])).toBe(true);
  });

  it("is settled with nothing said yet", () => {
    expect(settledOf(idle, [])).toBe(true);
  });
});

describe("what a quark reads of its agent", () => {
  it("names who a message is from: the person, another agent, the quark, or Matter", () => {
    const base = { id: "m", at: 0, text: "x", delivery: { state: "accepted" as const, turn: "t" } };
    expect(publicEntry({ ...base, kind: "user" })).toMatchObject({ from: { kind: "person" } });
    expect(
      publicEntry({
        ...base,
        kind: "matter",
        writer: { kind: "helper", description: "Reviewer" },
      }),
    ).toMatchObject({
      from: { kind: "agent", name: "Reviewer" },
    });
    expect(
      publicEntry({ ...base, kind: "matter", quark: { id: "projects", title: "Projects" } }),
    ).toMatchObject({
      from: { kind: "quark" },
    });
    expect(publicEntry({ ...base, kind: "matter" })).toMatchObject({ from: { kind: "matter" } });
    expect(publicEntry({ ...base, kind: "user", remote: true })).toMatchObject({
      from: { kind: "person" },
      remote: true,
    });
  });

  it("carries a turn's tokens as its engine reported them", () => {
    const usage = { totalTokens: 3, inputTokens: 1, outputTokens: 2 };
    expect(publicEntry({ ...ended, usage })).toMatchObject({ kind: "turn", usage });
    expect(publicEntry(ended)).not.toHaveProperty("usage");
  });

  it("carries its session's context and its plan's limits, as Matter's own agent shows them", () => {
    const quota = {
      state: "near" as const,
      extraUsage: false,
      windows: [
        { id: "five_hour", label: "5-hour", short: "5h", scope: "plan" as const, usedPercent: 84 },
      ],
    };
    const state = publicState({ ...idle, usage: { used: 50_000, size: 200_000 }, quota }, true);
    expect(state).toMatchObject({ usage: { used: 50_000, size: 200_000 }, quota });
    expect(publicState(idle, true)).not.toHaveProperty("usage");
  });

  it("offers the welcome's three ways of asking, then Plan, and another mode only while it is the one in use", () => {
    const modes = (current: string) =>
      publicOptions(
        {
          options: [],
          mode: {
            current,
            values: [
              { value: "bypassPermissions", name: "Works on its own" },
              { value: "auto", name: "Decides when to ask" },
              { value: "acceptEdits", name: "Accept edits" },
              { value: "default", name: "Asks before each change" },
              { value: "plan", name: "Plan" },
            ],
          },
        },
        "claude",
      ).mode;
    // Plan is the last of the menu's choices, and the menu names it as the engine's plan mode.
    expect(modes("default")).toMatchObject({ plan: "plan" });
    // Each way says what it does in the welcome's words, and Plan in its own.
    expect(modes("default")?.values?.map((value) => value.description)).toEqual([
      "Does anything you can on this computer, without asking.",
      "Judges each step itself: most go ahead, some ask you, some it stops.",
      "Reads on its own, and asks before it changes anything.",
      "Reads and proposes a plan; changes nothing until you say.",
    ]);
    expect(modes("default")?.values?.map((value) => value.value)).toEqual([
      "bypassPermissions",
      "auto",
      "default",
      "plan",
    ]);
    expect(modes("acceptEdits")?.values?.map((value) => value.value)).toEqual([
      "bypassPermissions",
      "auto",
      "acceptEdits",
      "default",
      "plan",
    ]);
    // While it plans, the menu reads Plan.
    expect(modes("plan")?.name).toBe("Plan");
  });

  it("names the option a saved choice must be made again for", () => {
    const state = publicState(
      { ...idle, connection: { state: "needsChoice", option: "model", saved: "old-model" } },
      false,
    );
    expect(state).toMatchObject({ connection: "needsChoice", needed: "model", saved: "old-model" });
  });

  it("offers the live session's commands, and says a failure with what to do", () => {
    const commands = [{ name: "compact", description: "Compact the conversation" }];
    expect(publicState({ ...idle, commands }, true).commands).toEqual(commands);
    expect(publicState(idle, true)).not.toHaveProperty("commands");
    const failed = publicState(
      {
        ...idle,
        connection: { state: "failed", problem: { message: "It ended.", guidance: "Sign in." } },
        transcriptProblem: { message: "Not saved.", guidance: "Try again." },
      },
      false,
    );
    expect(failed).toMatchObject({
      problem: "It ended. Sign in.",
      journalProblem: "Not saved. Try again.",
    });
    // A message with no full stop of its own gets one before its guidance, as everywhere on screen.
    const download = publicState(
      {
        ...idle,
        connection: {
          state: "failed",
          problem: {
            message: "Claude needs one download, and Matter couldn't connect to registry.npmjs.org",
            guidance: "Check your connection, then try again.",
          },
        },
      },
      false,
    );
    expect(download.problem).toBe(
      "Claude needs one download, and Matter couldn't connect to registry.npmjs.org. Check your connection, then try again.",
    );

    // Matter's tools that don't reach it are a row's problem too, its own line.
    const lost = publicState({ ...idle, toolsLost: true }, true);
    expect(lost.toolsProblem).toBe("Matter's tools aren't reaching this conversation.");
    expect(agentStatusOf(lost).problem).toBe(lost.toolsProblem);
    expect(publicState(idle, true)).not.toHaveProperty("toolsProblem");
  });

  it("exposes the selected values and their pending or refused state while resting", () => {
    const state = publicState(
      {
        ...idle,
        connection: { state: "stopped" },
        options: [
          {
            id: "model",
            name: "Model",
            current: "small",
            values: [],
            choice: { value: "large", state: "pending", when: "connection" },
          },
        ],
        mode: {
          current: "ask",
          values: [],
          choice: {
            value: "full",
            state: "failed",
            problem: { code: "MODE_REFUSED", message: "Unavailable" },
          },
        },
      },
      true,
    );
    expect(state.options).toMatchObject([
      { value: "small", choice: { value: "large", state: "pending", when: "connection" } },
    ]);
    expect(state.mode).toMatchObject({
      id: "ask",
      choice: { value: "full", state: "failed", problem: { code: "MODE_REFUSED" } },
    });
  });

  it("lists what waits for the person without the approval's tool input", () => {
    const state = publicState(
      {
        ...idle,
        approvals: [
          {
            id: "a",
            askedAt: 0,
            title: "Install Reading list",
            input: "secret input",
            options: [],
          },
        ],
      },
      false,
    );
    expect(state.waiting).toEqual([{ id: "a", kind: "approval", title: "Install Reading list" }]);
    expect(JSON.stringify(state)).not.toContain("secret input");
  });
});

it("keeps the content needed to display a journal outside Matter's agent", () => {
  const item = { kind: "link" as const, url: "https://example.com/notes", title: "Notes" };
  const message = publicEntry({
    ...asked,
    context: [item],
    delivery: { state: "accepted", turn: "t1", steered: true },
    attachments: [
      { id: "copy", name: "notes.pdf", kind: "file", type: "application/pdf", size: 12 },
    ],
  });
  expect(message).toMatchObject({
    kind: "message",
    from: { kind: "person" },
    delivery: { state: "accepted", turn: "t1", steered: true },
    context: [item],
    attachments: [{ id: "copy", name: "notes.pdf" }],
  });
  const edit = publicEntry({
    kind: "tool",
    id: "edit",
    at: 1,
    turn: "t1",
    engine: "codex",
    title: "Edit notes",
    status: "completed",
    toolKind: "edit",
    input: "replace heading",
    output: "edited",
    inputChars: 15,
    outputChars: 6,
    locations: [{ path: "notes.md", line: 1 }],
    diffs: [{ path: "notes.md", before: "old", after: "new" }],
  });
  expect(edit).toMatchObject({
    agent: { id: "codex", name: "Codex" },
    toolKind: "edit",
    input: "replace heading",
    output: "edited",
    inputChars: 15,
    outputChars: 6,
    locations: [{ path: "notes.md", line: 1 }],
    diffs: [{ path: "notes.md", before: "old", after: "new" }],
  });
  // A call's pictures, by the copies Matter keeps of them.
  const picture = { id: "c".repeat(64), type: "image/png" } as const;
  expect(
    publicEntry({
      kind: "tool",
      id: "read",
      at: 1,
      turn: "t1",
      engine: "claude",
      title: "Read icon.png",
      status: "completed",
      images: [picture],
    }),
  ).toMatchObject({ images: [picture] });
  // What the person reads of an approval's answer and a task's end comes as written.
  expect(
    publicEntry({
      kind: "answer",
      id: "an1",
      at: 1,
      askedAt: 0,
      turn: "t1",
      call: "s:edit",
      decision: "allow_always",
      engine: "codex",
    }),
  ).toEqual({
    kind: "answer",
    id: "an1",
    at: 1,
    askedAt: 0,
    turn: "t1",
    call: "s:edit",
    decision: "allow_always",
    agent: { id: "codex", name: "Codex" },
  });
  const task = {
    id: "t-1",
    owner: { id: "outbox", title: "Outbox" },
    tool: "matter_outbox_send",
    status: "done",
  } as const;
  expect(
    publicEntry({
      kind: "matter",
      id: "matter:t-1",
      at: 1,
      text: "Matter: task t-1 finished.",
      task,
      delivery: { state: "accepted", turn: "t2" },
    }),
  ).toMatchObject({ kind: "message", from: { kind: "matter" }, task });
});

describe("the journal as a window or a quark keeps it", () => {
  const message = (id: string, state: "queued" | "accepted"): AgentEntry => ({
    kind: "message",
    id,
    at: 0,
    from: { kind: "person" },
    text: id,
    delivery: state === "queued" ? { state, position: [1] } : { state, turn: "t1" },
  });
  const note = (id: string, text: string): AgentEntry => ({
    kind: "note",
    id,
    at: 0,
    text,
    tone: "info",
  });
  it("keeps a record in its place, and moves a message that left the queue to the end, as the journal does", () => {
    const keeper = new AgentJournalKeeper();
    const state = publicState(idle, true);
    keeper.read({ seq: 1, state, entries: [message("m1", "queued"), note("n1", "before")] });
    keeper.changed({ seq: 2, entries: [note("n2", "answer"), note("n1", "after")] });
    expect(keeper.value?.entries.map((entry) => entry.id)).toEqual(["m1", "n1", "n2"]);
    expect(keeper.value?.entries[1]).toMatchObject({ text: "after" });
    keeper.changed({ seq: 3, entries: [message("m1", "accepted")] });
    expect(keeper.value?.entries.map((entry) => entry.id)).toEqual(["n1", "n2", "m1"]);
    // News it already holds changes nothing.
    keeper.changed({ seq: 3, entries: [note("n3", "old")] });
    expect(keeper.value?.entries).toHaveLength(3);
  });
});

describe("forking and a plan's reset, as the window reads them", () => {
  const checkpoint = (engine: "claude" | "codex", context?: number) => ({
    engine,
    session: "s1",
    at: "m-1",
    ...(context === undefined ? {} : { context }),
  });
  it("offers Fork from here only where the engine can cut, with how much it would read again past the cache", () => {
    expect(publicEntry(ended)).not.toHaveProperty("fork");
    expect(publicEntry({ ...ended, checkpoint: checkpoint("claude", 90_000) })).toMatchObject({
      fork: { rereads: 90_000 },
    });
    // Without the context's reading, the turn's own input stands in.
    expect(
      publicEntry({
        ...ended,
        usage: { totalTokens: 120, inputTokens: 100, outputTokens: 20 },
        checkpoint: checkpoint("codex"),
      }),
    ).toMatchObject({ fork: { rereads: 100 } });
  });
  it("says until when a fork reads the conversation from its engine's cache", () => {
    expect(publicState({ ...idle, forkCachedUntil: 5_000 }, true)).toMatchObject({
      forkCachedUntil: 5_000,
    });
  });
  it("keeps a failed turn's cause and, for a usage limit, when it resets", () => {
    expect(
      publicEntry({
        ...ended,
        outcome: "failed",
        reason: "Claude's usage limit is reached",
        cause: { kind: "usageLimit", resetsAt: 1_790_000_000_000 },
      }),
    ).toMatchObject({ cause: { kind: "usageLimit", resetsAt: 1_790_000_000_000 } });
  });
});

it("a cut-off turn keeps its identity and cut-off signal in the public journal", () => {
  expect(
    publicEntry({
      kind: "turn",
      id: "cut",
      at: 123,
      engine: "claude",
      outcome: "interrupted",
      cutOff: true,
    }),
  ).toMatchObject({ kind: "turn", id: "cut", at: 123, outcome: "interrupted", cutOff: true });
});

it("queued delivery in public entries carries no revision field", () => {
  const projected = publicEntry({
    kind: "user",
    id: "q1",
    at: 1,
    text: "later",
    delivery: { state: "queued", position: [1] },
  });
  expect(projected).toMatchObject({ delivery: { state: "queued", position: [1] } });
  expect(projected.kind === "message" && "revision" in projected.delivery).toBe(false);
});
