// Where one of the person's messages stands until the journal holds it, and
// when one that waited goes by itself: the rules alone, apart from any window.
import { expect, test } from "vitest";
import type { AgentControlsBridge } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { failureError } from "../src/sdk/errors.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import {
  afterFailure,
  goesByItself,
  type Outgoing,
  outboxOf,
  waitingBack,
  wentOn,
} from "../src/ui/conversation/outbox.ts";
import { sendFromAfar } from "../src/ui/conversation/send-from-afar.ts";

const message = { id: "m1", text: "Ship it" };
const refused = { [IPC_FAILURE]: true, code: "COMPUTER_AWAY", message: "studio is away" };
const lost = {
  [IPC_FAILURE]: true,
  code: "COMPUTER_DIDNT_ANSWER",
  message: "studio didn't answer",
};
const unknown = {
  state: "unknown",
  problem: { code: "AGENT_REQUEST_FAILED", message: "Maybe there" },
  again: true,
} as const;

test("a try refused for sure puts a message never sent back into the box; one that may be there stays as it was, by construction", () => {
  const fresh: Outgoing = { message, at: 1, standing: { state: "sending" } };
  expect(afterFailure(fresh, refused)).toBe("back");
  const again: Outgoing = { message, at: 1, standing: { state: "sending", was: unknown } };
  expect(afterFailure(again, refused)).toEqual(unknown);
});

test("a message its computer didn't answer goes again by itself up to twice, then is of unknown outcome, offered again at a press", () => {
  const fresh: Outgoing = { message, at: 1, standing: { state: "sending" } };
  const first = afterFailure(fresh, lost);
  expect(first).toEqual({ state: "resending", tries: 0 });
  const second = afterFailure(
    { message, at: 1, standing: { state: "sending", was: first as never } },
    lost,
  );
  expect(second).toEqual({ state: "resending", tries: 1 });
  const third = afterFailure(
    { message, at: 1, standing: { state: "sending", was: second as never } },
    lost,
  );
  expect(third).toMatchObject({ state: "unknown", again: true });
  // Every try counts, whatever its end: one refused as away too.
  expect(
    afterFailure({ message, at: 1, standing: { state: "sending", was: first as never } }, refused),
  ).toEqual({ state: "resending", tries: 1 });
  expect(
    afterFailure({ message, at: 1, standing: { state: "sending", was: second as never } }, refused),
  ).toMatchObject({ state: "unknown", again: true });
});

test("a message going again that its computer answers with a failure goes no more by itself: it says why, offered again at a press", () => {
  // As a send's answer that is a failure comes: thrown from its problem.
  const full = failureError({
    code: "AGENT_JOURNAL_FAILED",
    message: "Matter couldn't save this conversation.",
  });
  const going: Outgoing = {
    message,
    at: 1,
    standing: { state: "sending", was: { state: "resending", tries: 0 } },
  };
  expect(afterFailure(going, full)).toEqual({
    state: "unknown",
    problem: { code: "AGENT_JOURNAL_FAILED", message: "Matter couldn't save this conversation." },
    again: true,
  });
});

test("a message going again goes once its computer is live and its conversation read again, in front or not, unless the journal holds it", () => {
  const life = { kind: "quark", installation: "code", key: "fix", record: "r1" } as const;
  const resending: Outgoing = {
    message,
    at: 1,
    standing: { state: "resending", tries: 0 },
    owner: life,
  };
  const now = {
    live: true,
    read: true,
    front: false,
    entries: [turnEnd("t1"), turnEnd("t2")],
    owner: life,
  };
  expect(goesByItself(resending, now)).toBe(true);
  expect(goesByItself(resending, { ...now, live: false })).toBe(false);
  expect(goesByItself(resending, { ...now, read: false })).toBe(false);
  expect(goesByItself(resending, { ...now, entries: [said("m1", "person")] })).toBe(false);
  expect(goesByItself(resending, { ...now, owner: { ...life, record: "r2" } })).toBe(false);
});

const said = (id: string, from: "person" | "agent"): AgentEntry =>
  ({
    kind: "message",
    id,
    at: 1,
    from: from === "person" ? { kind: "person" } : { kind: "agent", name: "Claude" },
    text: id,
    delivery: { state: "accepted", turn: "t" },
  }) as AgentEntry;
const turnEnd = (id: string): AgentEntry =>
  ({ kind: "turn", id, at: 1, outcome: "completed" }) as AgentEntry;

test("the conversation went on after a waiting message when a person's message or a turn's end came after where it was typed", () => {
  const before = [said("a", "person"), turnEnd("t1")];
  expect(wentOn(before, "t1")).toBe(false);
  expect(wentOn([...before, said("b", "agent")], "t1")).toBe(false);
  expect(wentOn([...before, said("b", "person")], "t1")).toBe(true);
  expect(wentOn([...before, turnEnd("t2")], "t1")).toBe(true);
  // Typed with nothing read, or measured from what the journal no longer has: can't be told.
  expect(wentOn([], undefined)).toBe(false);
  expect(wentOn(before, undefined)).toBe(true);
  expect(wentOn(before, "gone")).toBe(true);
  // A mark gone from an empty journal: the conversation was replaced by a new one.
  expect(wentOn([], "t1")).toBe(true);
});

test("a waiting message goes by itself only with its computer live, its conversation read again, the page in front, and nothing after it", () => {
  const waiting: Outgoing = {
    message,
    at: 1,
    standing: { state: "waiting", after: "t1" },
    owner: { kind: "quark", installation: "code", key: "fix", record: "r1" },
  };
  const life = { kind: "quark", installation: "code", key: "fix", record: "r1" } as const;
  const now = { live: true, read: true, front: true, entries: [turnEnd("t1")], owner: life };
  expect(goesByItself(waiting, now)).toBe(true);
  expect(goesByItself(waiting, { ...now, live: false })).toBe(false);
  expect(goesByItself(waiting, { ...now, read: false })).toBe(false);
  expect(goesByItself(waiting, { ...now, front: false })).toBe(false);
  expect(goesByItself(waiting, { ...now, entries: [turnEnd("t1"), turnEnd("t2")] })).toBe(false);
  // Its quark made the agent again under the key: another life, which it never goes to.
  expect(goesByItself(waiting, { ...now, owner: { ...life, record: "r2" } })).toBe(false);
  // Only a waiting one: never one on its way or of unknown outcome.
  expect(goesByItself({ ...waiting, standing: unknown }, now)).toBe(false);
});

test("waitingBack returns waiting, resending, and unknown messages to draft without silent loss", () => {
  const computer = "00000000-0000-4000-8000-000000000099";
  const box = outboxOf(computer, { kind: "matter" });
  box.add({ message: { id: "w1", text: "Wait one" }, at: 1, standing: { state: "waiting" } });
  box.add({
    message: { id: "r1", text: "Resending one" },
    at: 2,
    standing: { state: "resending", tries: 1 },
  });
  box.add({ message: { id: "u1", text: "Unknown one" }, at: 3, standing: unknown });
  const returned = box.waitingBack();
  expect(returned).toBe(3);
  expect(box.held.draft.text).toContain("Wait one");
  expect(box.held.draft.text).toContain("Resending one");
  expect(box.held.draft.text).toContain("Unknown one");
  expect(box.held.outgoing).toEqual([]);
  expect(waitingBack(computer)).toBe(0);
});

/** Matter's conversation on a computer as the bar reaches it: its state's
 * `connection`, and every request sent to it. */
function farAgent(connection: string, more: Record<string, unknown> = {}) {
  const sent: unknown[] = [];
  const agent = {
    conversation: {
      snapshot: async () => ({
        ok: true,
        address: { kind: "matter" },
        asks: {},
        snapshot: {
          seq: 1,
          state: { engine: "claude", connection, ...more },
          entries: [],
          last: 0,
        },
      }),
      request: async (_to: unknown, request: unknown) => {
        sent.push(request);
        return { ok: true };
      },
    },
  } as unknown as AgentControlsBridge;
  return { agent, sent };
}

test("words from the bar are sent as their own message, the box's unfinished draft left as it was", async () => {
  const computer = "00000000-0000-4000-8000-0000000000a1";
  const box = outboxOf(computer, { kind: "matter" });
  box.setDraft({ ...box.held.draft, text: "half a thought" });
  const { agent, sent } = farAgent("ready");
  await sendFromAfar(agent, computer, { kind: "matter" }, "Why did the build fail?", undefined);
  expect(sent).toEqual([{ op: "send", id: expect.any(String), text: "Why did the build fail?" }]);
  expect(box.held.draft.text).toBe("half a thought");
  expect(box.held.outgoing.map((each) => each.message.text)).toEqual(["Why did the build fail?"]);
});

test("words from the bar show on their way at once, before their conversation is read", async () => {
  const computer = "00000000-0000-4000-8000-0000000000c1";
  const box = outboxOf(computer, { kind: "matter" });
  const going = sendFromAfar(
    farAgent("ready").agent,
    computer,
    { kind: "matter" },
    "Still there?",
    undefined,
  );
  expect(box.held.outgoing.map((each) => each.message.text)).toEqual(["Still there?"]);
  await going;
});

test("words from the bar stay in the box, after its draft, none sent, wherever the box would take no message", async () => {
  // Its engine to set up, as its state says; its engine's download under
  // way, as the conversation's host says; its journal unwritable (the box
  // holds Send then too).
  const installing = () => ({ kind: "waiting", why: "Claude is downloading" }) as const;
  for (const [n, connection, readiness, more] of [
    [1, "needsSetup", undefined, {}],
    [2, "stopped", installing, {}],
    [3, "ready", undefined, { journalProblem: "Matter can't write this conversation." }],
  ] as const) {
    const computer = `00000000-0000-4000-8000-0000000000b${n}`;
    const box = outboxOf(computer, { kind: "matter" });
    box.setDraft({ ...box.held.draft, text: "half a thought" });
    const { agent, sent } = farAgent(connection, more);
    await sendFromAfar(agent, computer, { kind: "matter" }, "Why did the build fail?", readiness);
    expect(sent).toEqual([]);
    expect(box.held.draft.text).toContain("half a thought");
    expect(box.held.draft.text).toContain("Why did the build fail?");
    expect(box.held.outgoing).toEqual([]);
  }
});
