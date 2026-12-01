import type { ConversationAddress } from "../src/sdk/conversations.ts";
// @vitest-environment jsdom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { classifyQuotaOutcome } from "../src/agent/drivers/antigravity-outcome.ts";
import { turnEnd as agyTurnEnd } from "../src/agent/drivers/antigravity-turns.ts";
import { turnFailure } from "../src/agent/engine-failures.ts";
import type { AgentControlResult } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { continueId } from "../src/sdk/cut-off.ts";
import type { TimeFormat } from "../src/sdk/preferences.ts";
import type { ScheduleView } from "../src/sdk/schedules.ts";
import { LiveThought } from "../src/ui/conversation/AgentOutput.tsx";
import { AgentPicker, type AgentPickerHandle } from "../src/ui/conversation/AgentPicker.tsx";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import {
  type ConversationActivity,
  ConversationTranscript,
} from "../src/ui/conversation/Transcript.tsx";
import type { TranscriptActions } from "../src/ui/conversation/turn-actions.tsx";
import { conversationHost } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const claude = { id: "claude", name: "Claude" };
const OK: AgentControlResult = { ok: true };
const person = (
  id: string,
  text: string,
  delivery: Extract<AgentEntry, { kind: "message" }>["delivery"],
): AgentEntry => ({
  kind: "message",
  id,
  at: 1,
  from: { kind: "person" },
  text,
  delivery,
});
const reply = (turn: string, text: string): AgentEntry => ({
  kind: "reply",
  id: `r-${turn}`,
  at: 2,
  turn,
  text,
  agent: claude,
});
const end = (turn: string, more: object = {}): AgentEntry =>
  ({
    kind: "turn",
    id: turn,
    at: 3,
    agent: claude,
    outcome: "completed",
    ...more,
  }) as AgentEntry;

async function show(
  entries: AgentEntry[],
  actions: TranscriptActions,
  {
    active,
    schedules,
    timeFormat = "system",
    owner,
  }: {
    active?: ConversationActivity;
    schedules?: ScheduleView[];
    timeFormat?: TimeFormat;
    owner?: ConversationAddress;
  } = {},
) {
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={conversationHost({ timeFormat })}>
        <ConversationTranscript
          entries={entries}
          {...(active ? { active } : {})}
          {...(schedules ? { schedules } : {})}
          {...(owner ? { owner } : {})}
          actions={actions}
          name="Claude"
          onOpenLink={() => {}}
          onOpenAttachment={() => {}}
        />
      </ConversationHostContext.Provider>,
    ),
  );
}
const named = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (button) => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === name,
  );
const click = (element: Element | undefined) =>
  act(async () => {
    if (!element) throw new Error("Nothing to click");
    (element as HTMLElement).click();
  });

/** A visible text node, independent of its surrounding layout. */
const text = (value: string) =>
  [...container.querySelectorAll("*")].find(
    (element) => element.childElementCount === 0 && element.textContent === value,
  );

test("a steered message its agent hasn't gone on from shows waiting, dimmed with a clock, then Delivered once it has", async () => {
  const entries = [
    person("m1", "run the tests", { state: "accepted", turn: "t" }),
    person("m2", "and lint after", { state: "accepted", turn: "t", steered: true }),
  ];
  const running: ConversationActivity = { agent: claude, turn: "t", waiting: false };
  const row = () => container.querySelector('[data-entry="m2"]');
  await show(entries, { waiting: new Set(["m2"]) }, { active: running });
  expect(row()?.querySelector('[role="img"][aria-label="Waiting"]')).not.toBeNull();
  expect(row()?.hasAttribute("data-waiting")).toBe(true);
  expect(row()?.textContent).not.toContain("Delivered");
  await show(entries, {}, { active: running });
  expect(row()?.querySelector('[aria-label="Waiting"]')).toBeNull();
  expect(row()?.hasAttribute("data-waiting")).toBe(false);
  expect(row()?.textContent).toContain("Delivered");
});

test("a finished answer's menu offers New chat from here, saying past the cache that it uses more of the limit, one from a summary, and a side question", async () => {
  const forks: [string, boolean][] = [];
  let forked = () => {};
  let sides = 0;
  const actions: TranscriptActions = {
    // Over IPC, a fork takes longer than a frame.
    fork: (turn, summary) => {
      forks.push([turn, summary]);
      return new Promise((resolve) => {
        forked = () => resolve(OK);
      });
    },
    side: async () => {
      sides += 1;
      return OK;
    },
  };
  await show(
    [
      person("m1", "plan it", { state: "accepted", turn: "t1" }),
      reply("t1", "Here is the plan."),
      end("t1", { fork: { rereads: 32_250 } }),
    ],
    actions,
  );
  await click(named("More for Claude's answer 1 “Here is the plan.”"));
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
  // Past the cache: a plain new chat reads it all again, so the summary comes first.
  expect(items).toEqual([
    "New chat from a summary",
    "New chat from hereUses more of your limit",
    "Side questionAsk about this without adding to the chat",
  ]);
  await click(document.querySelectorAll('[role="menuitem"]')[1]);
  expect(forks).toEqual([["t1", false]]);
  // Closed, the focus is back on its button, which says it is busy while the
  // fork runs and keeps the focus past the next frame, where the page takes it
  // from what can't hold it.
  const more = named("More for Claude's answer 1 “Here is the plan.”");
  expect(document.activeElement).toBe(more);
  expect(more?.getAttribute("aria-disabled")).toBe("true");
  await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(document.activeElement).toBe(more);
  await click(more);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await act(async () => forked());
  expect(document.activeElement).toBe(more);
  expect(more?.hasAttribute("aria-disabled")).toBe(false);
  await click(more);
  await click(document.querySelectorAll('[role="menuitem"]')[2]);
  expect(sides).toBe(1);
});

test("an answer whose engine can't cut there offers no fork, and a refusal says why", async () => {
  await show(
    [person("m1", "go", { state: "accepted", turn: "t1" }), reply("t1", "Done."), end("t1")],
    { fork: async () => OK },
  );
  expect(named("More for Claude's answer 1 “Done.”")).toBeUndefined();
  await show(
    [
      person("m1", "go", { state: "accepted", turn: "t1" }),
      reply("t1", "Done."),
      end("t1", { fork: {} }),
    ],
    { fork: async () => ({ ok: false, problem: { message: "The engine couldn't fork." } }) },
  );
  await click(named("More for Claude's answer 1 “Done.”"));
  await click(document.querySelector('[role="menuitem"]') ?? undefined);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("The engine couldn't fork.");
});

test("a turn its usage limit stopped says when the limit resets: continuing by itself then, with Cancel, and Continue then once cancelled", async () => {
  // Noon on the computer's clock: the reset, three hours on, is the same day.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 3, 12, 0));
  const resetsAt = Date.now() + 3 * 3_600_000;
  const at = new Date(resetsAt);
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const continued: string[] = [];
  const cancelled: string[] = [];
  const actions: TranscriptActions = {
    continueAt: async (turn) => {
      continued.push(turn);
      return OK;
    },
    cancelSchedule: async (id) => {
      cancelled.push(id);
      return OK;
    },
  };
  const entries = [
    person("m1", "keep going", { state: "accepted", turn: "t1" }),
    end("t1", {
      outcome: "failed",
      reason: "the plan's usage limit was reached",
      cause: { kind: "usageLimit", resetsAt },
    }),
  ];
  await show(entries, actions);
  // Cancelled, or never set: it offers to continue then.
  expect(text(`Limit reached · resets ${time}`)).toBeDefined();
  expect(named("Continue then")).toBeDefined();
  await click(
    [...container.querySelectorAll("button")].find((b) => b.textContent === "Continue then"),
  );
  expect(continued).toEqual(["t1"]);
  const schedule: ScheduleView = {
    id: "s1",
    conversation: { kind: "matter" },
    text: "continue",
    repeat: { kind: "reset", at: resetsAt, turn: "t1", engine: "claude" },
    on: true,
    next: resetsAt,
  };
  // Set to continue by itself at the reset, as Matter sets it.
  await show(entries, actions, { schedules: [schedule] });
  expect(text(`Limit reached · resets ${time}`)).toBeDefined();
  expect(text("Continues then")).toBeDefined();
  expect(named(`Cancel continuing at ${time}`)).toBeDefined();
  await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Cancel"));
  expect(cancelled).toEqual(["s1"]);
  // Its run skipped: what happened, and no Cancel for what won't run.
  const { next: _next, ...ran } = schedule;
  await show(entries, actions, {
    schedules: [
      {
        ...ran,
        on: false,
        last: { outcome: "skipped", at: resetsAt, reason: "the conversation moved on" },
      },
    ],
  });
  expect(text(`Limit reached · resets ${time}`)).toBeDefined();
  expect(text("Didn't continue: the conversation moved on")).toBeDefined();
  // Turned off, or sent: the limit alone.
  await show(entries, actions, { schedules: [{ ...ran, on: false }] });
  expect(text(`Limit reached · resets ${time}`)).toBeDefined();
  expect(named("Continue then")).toBeUndefined();
  expect(named(`Cancel continuing at ${time}`)).toBeUndefined();
  await show(entries, actions, {
    schedules: [{ ...ran, on: false, last: { outcome: "sent", at: resetsAt } }],
  });
  expect(text(`Limit reached · resets ${time}`)).toBeDefined();
  expect(named("Continue then")).toBeUndefined();
  expect(named(`Cancel continuing at ${time}`)).toBeUndefined();
  // A later turn that was stopped: the conversation moved on, and the offer
  // goes, as does what was set to continue, whose run is skipped as it comes due.
  const stopped = [
    ...entries,
    person("m2", "never mind", { state: "accepted", turn: "t2" }),
    end("t2", { outcome: "cancelled" }),
  ];
  await show(stopped, actions, { schedules: [schedule] });
  expect(text(`Limit reached · resets ${time}`)).toBeDefined();
  expect(named("Continue then")).toBeUndefined();
  expect(named(`Cancel continuing at ${time}`)).toBeUndefined();
  // One that went through: the limit is past, and its row goes.
  await show(
    [...entries, person("m2", "never mind", { state: "accepted", turn: "t2" }), end("t2")],
    actions,
    { schedules: [schedule] },
  );
  expect(container.querySelector(".conversation-continue")).toBeNull();
  // An engine that said no reset time: nothing continues by itself, so the
  // row says so and what the person can do now.
  const noReset = [
    person("m1", "keep going", { state: "accepted", turn: "t1" }),
    end("t1", { outcome: "failed", cause: { kind: "usageLimit" } }),
  ];
  await show(noReset, actions);
  expect(text("Limit reached · no reset time given")).toBeDefined();
  expect(text("Choose another agent or model below, or try again later.")).toBeDefined();
  expect(named("Continue then")).toBeUndefined();
  // A helper's box has no agent or model to choose: the agent that started it can.
  await show(noReset, actions, {
    owner: { kind: "helper", parent: { kind: "matter" }, helper: "a".repeat(32) },
  });
  expect(
    text("The agent that started it can start another on another model, or try again later."),
  ).toBeDefined();
  expect(text("Choose another agent or model below, or try again later.")).toBeUndefined();
  await show(noReset, actions);
  // Moved on since, with no turn through: the limit alone.
  await show(
    [
      ...noReset,
      person("m2", "never mind", { state: "accepted", turn: "t2" }),
      end("t2", { outcome: "cancelled" }),
    ],
    actions,
  );
  expect(container.querySelector(".conversation-continue")?.textContent).toBe("Limit reached");
});

test.each([
  ["24h", "Limit reached · resets 21:05"],
  ["12h", "Limit reached · resets 9:05"],
] as const)("the reset reads in the person's %s time format", async (timeFormat, words) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 3, 12, 0));
  const resetsAt = new Date(2026, 10, 3, 21, 5).getTime();
  const entries = [
    person("m1", "keep going", { state: "accepted", turn: "t1" }),
    end("t1", { outcome: "failed", cause: { kind: "usageLimit", resetsAt } }),
  ];
  await show(entries, { continueAt: async () => OK }, { timeFormat });
  const limit = container.querySelector(".conversation-continue-limit")?.textContent;
  expect(limit).toContain(words);
  expect(limit?.includes("21:05")).toBe(timeFormat === "24h");
});

test("an Antigravity usage-limit turn renders the limit words with and without a reset time", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = new Date(2026, 10, 3, 12, 0).getTime();
  vi.setSystemTime(now);
  const withoutReset = agyTurnEnd({ stopReason: "refusal" });
  expect(withoutReset).toMatchObject({ outcome: "failed", cause: "usageLimit" });
  await show(
    [
      person("m1", "keep going", { state: "accepted", turn: "t1" }),
      end("t1", {
        outcome: "failed",
        reason: turnFailure("antigravity", withoutReset.outcome === "failed" ? withoutReset : {}),
        cause: { kind: "usageLimit" },
      }),
    ],
    { continueAt: async () => OK },
  );
  expect(text("Limit reached · no reset time given")).toBeDefined();
  expect(text("Choose another agent or model below, or try again later.")).toBeDefined();

  const payload = Buffer.from(
    "RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 2h.",
  );
  const withReset = classifyQuotaOutcome("end_turn", { type: 17, payload }, now)?.end;
  expect(withReset).toMatchObject({
    outcome: "failed",
    cause: "usageLimit",
    resetsAt: now + 2 * 3_600_000,
  });
  await show(
    [
      person("m1", "keep going", { state: "accepted", turn: "t1" }),
      end("t1", {
        outcome: "failed",
        reason: turnFailure("antigravity", withReset ?? {}),
        cause: {
          kind: "usageLimit",
          ...(withReset?.resetsAt ? { resetsAt: withReset.resetsAt } : {}),
        },
      }),
    ],
    { continueAt: async () => OK },
    { timeFormat: "24h" },
  );
  expect(text("Limit reached · resets 14:00")).toBeDefined();
  expect(named("Continue then")).toBeDefined();
});

test("Continue then and its Cancel keep the focus while they run, take no second press, and a refusal says why beside them", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 3, 12, 0));
  const resetsAt = Date.now() + 3 * 3_600_000;
  let asked = 0;
  let refuse = () => {};
  const refused = () => {
    asked += 1;
    return new Promise<AgentControlResult>((resolve) => {
      refuse = () =>
        resolve({ ok: false, problem: { message: "The schedule couldn't be saved." } });
    });
  };
  const actions: TranscriptActions = { continueAt: refused, cancelSchedule: refused };
  const entries = [
    person("m1", "keep going", { state: "accepted", turn: "t1" }),
    end("t1", {
      outcome: "failed",
      reason: "the plan's usage limit was reached",
      cause: { kind: "usageLimit", resetsAt },
    }),
  ];
  /** Pressed from the keyboard, `button` says it is busy and keeps the focus
   * past the next frame, where the page takes it from what can't hold it,
   * and through the refusal, which shows beside it. */
  const kept = async (button: HTMLButtonElement | undefined) => {
    const before = asked;
    button?.focus();
    await click(button);
    expect(button?.getAttribute("aria-disabled")).toBe("true");
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(button);
    await click(button);
    expect(asked).toBe(before + 1);
    await act(async () => refuse());
    expect(document.activeElement).toBe(button);
    expect(button?.hasAttribute("aria-disabled")).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "The schedule couldn't be saved.",
    );
  };
  await show(entries, actions);
  await kept(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Continue then",
    ),
  );
  const schedule: ScheduleView = {
    id: "s1",
    conversation: { kind: "matter" },
    text: "continue",
    repeat: { kind: "reset", at: resetsAt, turn: "t1", engine: "claude" },
    on: true,
    next: resetsAt,
  };
  await show(entries, actions, { schedules: [schedule] });
  await kept([...container.querySelectorAll("button")].find((b) => b.textContent === "Cancel"));
});

test("a side question's answer brings its words back to the conversation it came from", async () => {
  const brought: string[] = [];
  await show(
    [
      person("m1", "which file?", { state: "accepted", turn: "t1" }),
      reply("t1", "src/app.ts"),
      end("t1"),
    ],
    { quoteInChat: (text) => brought.push(text) },
  );
  await click(named("Quote in chat answer 1 “src/app.ts”"));
  expect(brought).toEqual(["src/app.ts"]);
  // What came from the conversation it was asked from brings nothing back.
  await show(
    [
      // The fork's first line tops what it carries, up to the turn it was cut at.
      {
        kind: "fork",
        id: "f",
        at: 4,
        from: { conversation: { kind: "matter" }, turn: "t0", title: "Matter" },
      },
      person("m0", "earlier", { state: "accepted", turn: "t0" }),
      reply("t0", "An answer from before"),
      end("t0"),
      person("m1", "which file?", { state: "accepted", turn: "t1" }),
      reply("t1", "src/app.ts"),
      end("t1"),
    ],
    { quoteInChat: (text) => brought.push(text) },
  );
  expect(
    [...container.querySelectorAll("button")]
      .map((button) => button.getAttribute("aria-label"))
      .filter((label) => /^(Quote in chat|Quoted) /.test(label ?? "")),
  ).toEqual(["Quoted answer 2 “src/app.ts”"]);
});

test("Matter's note to the agent reads as one quiet line, a command in it drawn as code", async () => {
  await show(
    [
      {
        kind: "message",
        id: "n",
        at: 1,
        from: { kind: "matter" },
        text: "The person stopped `npm test` to send their last message now: answer it.",
        delivery: { state: "accepted", turn: "t" },
      },
    ],
    {},
  );
  const line = container.querySelector(".conversation-passing-line");
  expect(line?.querySelector("code")?.textContent).toBe("npm test");
  expect(line?.textContent).toBe(
    "The person stopped npm test to send their last message now: answer it.",
  );
});

test("inside the engine's cache a fork offers itself alone, with no cost to state", async () => {
  await show(
    [
      person("m1", "plan it", { state: "accepted", turn: "t1" }),
      reply("t1", "Here is the plan."),
      end("t1", { fork: { rereads: 32_250 } }),
    ],
    { fork: async () => OK, forkCachedUntil: Date.now() + 60_000 },
  );
  await click(named("More for Claude's answer 1 “Here is the plan.”"));
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
  ).toEqual(["New chat from here"]);
});

test("the next message in the queue says it sends when the running turn ends, and nothing at rest", async () => {
  const waiting = { state: "queued" as const, position: [1] };
  const entries = [
    person("m1", "run the tests", { state: "accepted", turn: "t" }),
    person("m2", "and lint after", waiting),
    person("m3", "then commit", { ...waiting, position: [2] }),
  ];
  const says = (id: string) => container.querySelector(`[data-entry="${id}"]`)?.textContent;
  await show(entries, {}, { active: { agent: claude, turn: "t", waiting: false } });
  expect(says("m2")).toContain("Sends when this turn ends");
  // The one after it waits for that message's turn, not this one.
  expect(says("m3")).not.toContain("Sends when");
  // With no turn running it goes as soon as its engine can take it.
  await show(entries, {});
  expect(says("m2")).not.toContain("Sends when");
});

test("a turn the person's message started that ended with no reply says so in one line, read from its records alone", async () => {
  const says = () => container.textContent ?? "";
  const line = "Claude ended its turn without a reply";
  const asked = (text: string, steered = false) =>
    person("m1", text, { state: "accepted", turn: "t", ...(steered ? { steered: true } : {}) });
  await show([asked("hello"), end("t")], {});
  expect(says()).toContain(line);
  // One that replied, a command its engine handled, a turn the engine began
  // that the person steered into, or one whose record is a compaction it
  // finished, says nothing of it.
  await show([asked("hello"), reply("t", "Hi."), end("t")], {});
  expect(says()).not.toContain(line);
  await show([asked("/clear"), end("t")], {});
  expect(says()).not.toContain(line);
  await show([asked("mind the cache", true), end("t")], {});
  expect(says()).not.toContain(line);
  const compacted = {
    kind: "compaction",
    id: "c1",
    at: 2,
    turn: "t",
    state: "done",
    agent: claude,
    before: 182_000,
  } as AgentEntry;
  await show([asked("go on"), compacted, end("t")], {});
  expect(says()).not.toContain(line);
});

test("the first message a usage limit holds says it waits for the limit, and Send now sends what it holds", async () => {
  const waiting = { state: "queued" as const, position: [1] };
  const entries = [
    person("m1", "write the report", { state: "accepted", turn: "t" }),
    end("t", {
      outcome: "failed",
      cause: { kind: "usageLimit", resetsAt: Date.now() + 3_600_000 },
    }),
    person("m2", "and add a summary", waiting),
    person("m3", "then send it", { ...waiting, position: [2] }),
  ];
  const sent: string[][] = [];
  const says = (id: string) => container.querySelector(`[data-entry="${id}"]`)?.textContent;
  await show(entries, {
    held: {
      ids: new Set(["m2", "m3"]),
      send: async () => {
        sent.push(["m2", "m3"]);
        return OK;
      },
    },
  });
  expect(says("m2")).toContain("Waits for the limit");
  expect(says("m3")).not.toContain("Waits for the limit");
  await click(named("Send now"));
  expect(sent).toEqual([["m2", "m3"]]);
  // Nothing held, it says nothing of the limit.
  await show(entries, {});
  expect(says("m2")).not.toContain("Waits for the limit");
});

test("a usage limit holding only Matter's own message says so under it, with Send now", async () => {
  const sent: string[] = [];
  await show(
    [
      person("m1", "write the report", { state: "accepted", turn: "t" }),
      end("t", {
        outcome: "failed",
        cause: { kind: "usageLimit", resetsAt: Date.now() + 3_600_000 },
      }),
      {
        kind: "message",
        id: "report",
        at: 4,
        from: { kind: "matter" },
        text: "The review is done.",
        delivery: { state: "queued", position: [1] },
      },
    ],
    {
      held: {
        ids: new Set(["report"]),
        send: async () => {
          sent.push("report");
          return OK;
        },
      },
    },
  );
  expect(container.textContent).toContain("Waits for the limit");
  await click(named("Send now"));
  expect(sent).toEqual(["report"]);
});

test("a message its computer holds while no turn runs yet, its agent connecting, says nothing of a turn ending", async () => {
  // Sent while its computer was away, now in that computer's journal: it
  // starts the turn as its agent connects; no turn runs that it waits on.
  const queued = person("m1", "Reply with the single word: here", {
    state: "queued",
    position: [1],
  });
  const says = (id: string) => container.querySelector(`[data-entry="${id}"]`)?.textContent;
  await show(
    [queued],
    {},
    { active: { agent: claude, turn: null, waiting: false, starting: "starting" } },
  );
  expect(says("m1")).not.toContain("Sends when this turn ends");
});

test("two answers that start alike have controls named apart by their number", async () => {
  await show(
    [
      person("m1", "one", { state: "accepted", turn: "t1" }),
      reply("t1", "Done"),
      end("t1", { fork: {} }),
      person("m2", "two", { state: "accepted", turn: "t2" }),
      reply("t2", "Done"),
      end("t2", { fork: {} }),
    ],
    { fork: async () => OK, quoteInChat: () => {} },
  );
  const names = [...container.querySelectorAll("button")]
    .map((button) => button.getAttribute("aria-label") ?? "")
    .filter((name) => name.startsWith("More for") || name.startsWith("Quote in chat"));
  expect(names).toEqual([
    "Quote in chat answer 1 “Done”",
    "More for Claude's answer 1 “Done”",
    "Quote in chat answer 2 “Done”",
    "More for Claude's answer 2 “Done”",
  ]);
});

test.each(["again", "old"] as const)(
  "a held cut-off turn says why (%s) and Continue names that turn",
  async (reason) => {
    vi.useFakeTimers();
    vi.setSystemTime(2 * 24 * 60 * 60 * 1_000);
    const sent: string[] = [];
    const entries: AgentEntry[] =
      reason === "again"
        ? [
            end("previous", { outcome: "interrupted", cutOff: true }),
            {
              kind: "message",
              id: continueId("previous"),
              at: 4,
              from: { kind: "matter" },
              text: "carry on",
              delivery: { state: "accepted", turn: "held" },
            },
            { kind: "start", id: "start", at: 5, turn: "held" },
          ]
        : [];
    entries.push(
      end("held", { outcome: "interrupted", cutOff: true, at: reason === "old" ? 1 : Date.now() }),
    );
    await show(entries, {
      continueCutOff: async (turn) => {
        sent.push(turn);
        return OK;
      },
    });
    expect(container.textContent).toContain(
      reason === "again" ? "Interrupted again after resuming." : "Interrupted over a day ago.",
    );
    await click(named("Continue"));
    expect(sent).toEqual(["held"]);
  },
);

test("a provider failure's recovery opens this conversation's model picker", async () => {
  function Conversation() {
    const picker = useRef<AgentPickerHandle>(null);
    return (
      <ConversationHostContext.Provider value={conversationHost()}>
        <ConversationTranscript
          entries={[
            person("mine", "Hello", { state: "accepted", turn: "t" }),
            end("t", {
              outcome: "failed",
              reason: "Qwen couldn't be reached",
              cause: { kind: "modelUnreachable" },
            }),
          ]}
          actions={{ chooseModel: () => picker.current?.open() }}
          name="OpenCode"
          onOpenLink={() => {}}
          onOpenAttachment={() => {}}
        />
        <AgentPicker
          ref={picker}
          engine={{ value: "opencode" }}
          options={[
            {
              id: "model",
              name: "Model",
              value: "qwen",
              values: [
                { value: "qwen", name: "Qwen" },
                { value: "free", name: "Free model" },
              ],
            },
          ]}
          onOption={async () => {}}
        />
      </ConversationHostContext.Provider>
    );
  }
  await act(async () => root.render(<Conversation />));
  expect(container.textContent).toContain("Qwen couldn't be reached");
  await click(named("Choose another model"));
  expect(container.querySelector('[role="dialog"][aria-label="Agent and model"]')).not.toBeNull();
  expect(container.textContent).toContain("Free model");
});

test("live thinking stays folded until the person opens it", async () => {
  await act(async () =>
    root.render(<LiveThought record="first" doing="Check the private details first." />),
  );
  expect(container.textContent).not.toContain("Check the private details first.");
  await click(named("Thinking"));
  expect(container.textContent).toContain("Check the private details first.");
  await act(async () =>
    root.render(<LiveThought record="next" doing="The next thought stays closed." />),
  );
  expect(container.textContent).not.toContain("The next thought stays closed.");
  expect(named("Thinking")?.getAttribute("aria-expanded")).toBe("false");
});
