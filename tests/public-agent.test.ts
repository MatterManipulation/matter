import { describe, expect, it } from "vitest";
import { answeredOf, publicEntry, publicState, settledOf } from "../src/agent/public-agent.ts";
import type { SessionView } from "../src/agent/view.ts";
import type { Entry } from "../src/home/transcript.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { AgentJournalKeeper } from "../src/sdk/agent-journal.ts";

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
});

it("a call keeps its input, which the window draws as its detail or a subagent's brief", () => {
  const input = '{"prompt":"Find the entry point"}';
  expect(
    publicEntry({
      kind: "tool",
      id: "a",
      at: 2,
      turn: "t1",
      title: "Task",
      status: "completed",
      engine: "claude",
      input,
      subagent: { description: "Survey repo", state: "done" },
    }),
  ).toMatchObject({ input });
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
