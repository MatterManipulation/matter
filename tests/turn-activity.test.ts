// The turn the transcript draws at work (`turnActivity`): from the press of
// Send, the next turn's row, never an ended turn brought back with its old
// clock; a message sent while a turn runs starts nothing of its own.
import { expect, test } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { turnActivity } from "../src/ui/conversation/outbox.ts";

const AGENT = { id: "claude", name: "Claude" };
const IDLE = { running: false, waiting: [], connection: "ready" } as const;
const RUNNING = { running: true, waiting: [], connection: "ready" } as const;

/** A turn that ran and ended, ten minutes ago. */
const before: AgentEntry[] = [
  {
    kind: "message",
    id: "m1",
    at: 1,
    from: { kind: "person" },
    text: "First",
    delivery: { state: "accepted", turn: "t1" },
  },
  { kind: "start", id: "s1", at: 2, turn: "t1" },
  { kind: "reply", id: "r1", at: 3, turn: "t1", text: "Done." },
  { kind: "turn", id: "t1", at: 4, outcome: "completed" },
];
/** The person's next message as the journal holds it at each step of a Send
 * (`turn-starting-join.test.ts`): on its way, kept queued, written sending
 * with its turn, then accepted. */
const message = (delivery: Extract<AgentEntry, { kind: "message" }>["delivery"]): AgentEntry => ({
  kind: "message",
  id: "m2",
  at: 600_000,
  from: { kind: "person" },
  text: "Next",
  delivery,
});
const ON_ITS_WAY = message({ state: "sending" });
const QUEUED = message({ state: "queued", position: [600_000] });
const SENDING = message({ state: "sending", turn: "t2" });
const START: AgentEntry = { kind: "start", id: "s2", at: 600_001, turn: "t2" };

test("from the press, the next turn's row says its message is on its way, then that its turn starts while it is queued and until its turn's start is written, then the turn", () => {
  const phase = (entries: AgentEntry[], kept: string[], running: boolean) =>
    turnActivity(entries, new Set(kept), running ? RUNNING : IDLE, AGENT);
  expect(phase([...before, ON_ITS_WAY], [], false)).toEqual({
    agent: AGENT,
    turn: null,
    waiting: false,
    starting: "sending",
  });
  expect(phase([...before, QUEUED], ["m2"], false)?.starting).toBe("starting");
  expect(phase([...before, QUEUED], ["m2"], true)).toMatchObject({
    turn: null,
    starting: "starting",
  });
  expect(phase([...before, SENDING], ["m2"], true)).toMatchObject({
    turn: "t2",
    starting: "starting",
  });
  expect(phase([...before, SENDING, START], ["m2"], true)).toEqual({
    agent: AGENT,
    turn: "t2",
    waiting: false,
  });
});

test("a turn its engine began itself, before its first entry came, is a new one, never the turn that ended", () => {
  expect(turnActivity(before, new Set(), RUNNING, AGENT)).toEqual({
    agent: AGENT,
    turn: null,
    waiting: false,
  });
});

test("a message sent while a turn runs starts nothing: that turn stays the one at work", () => {
  const running: AgentEntry[] = before.slice(0, 3);
  expect(turnActivity([...running, QUEUED], new Set(["m2"]), RUNNING, AGENT)).toEqual({
    agent: AGENT,
    turn: "t1",
    waiting: false,
  });
});

test("a message kept in the queue draws no row while what holds the queue is the conversation's to say", () => {
  const entries = [...before, QUEUED];
  const kept = new Set(["m2"]);
  for (const held of [
    { ...IDLE, connection: "needsSignIn" },
    { ...IDLE, connection: "failed" },
    { ...IDLE, connection: "needsSetup" },
    { ...IDLE, journalProblem: "Matter couldn't save the conversation." },
    {
      ...IDLE,
      engineChoice: { value: "codex", state: "failed", problem: { message: "No" } },
    },
  ] as const)
    expect(turnActivity(entries, kept, held, AGENT)).toBeUndefined();
  // While its engine comes up, it starts.
  expect(turnActivity(entries, kept, { ...IDLE, connection: "connecting" }, AGENT)?.starting).toBe(
    "starting",
  );
});

test("with nothing on its way and no turn running, nothing is at work", () => {
  expect(turnActivity(before, new Set(), IDLE, AGENT)).toBeUndefined();
});
