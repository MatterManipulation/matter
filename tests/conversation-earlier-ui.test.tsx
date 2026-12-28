// @vitest-environment jsdom

import { ComputerAwayContext, QuarkScopeContext } from "@matter/ui/host";
import { act } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { journalWindow } from "../src/agent/journal-window.ts";
import type { ConversationNews, ConversationRead, JournalPage } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import { AgentConversation } from "../src/ui/conversation/AgentConversation.tsx";
import type { HostConversationChange } from "../src/ui/conversation/host.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { conversationPlace, forgetKeptPlaces } from "../src/ui/conversation/place.ts";
import { agentBridge, noConversation } from "./bridge-fixture.ts";
import { hostedRoot } from "./hosted-root.tsx";
import { layoutStubs } from "./message-box-fixture.ts";
import { HERE } from "./window-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: ReturnType<typeof hostedRoot>;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = hostedRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  forgetConversations();
  forgetKeptPlaces();
  delete window.matterAgent;
});

const state: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
};
const asked = (n: number): AgentEntry => ({
  kind: "message",
  id: `m${n}`,
  at: n * 10,
  from: { kind: "person" },
  text: `Question ${n}`,
  delivery: { state: "accepted", turn: `t${n}` },
});
const said = (n: number): AgentEntry => ({
  kind: "reply",
  id: `r${n}`,
  at: n * 10 + 1,
  turn: `t${n}`,
  text: `Answer ${n}.`,
  final: true,
});
const ended = (n: number): AgentEntry => ({
  kind: "turn",
  id: `t${n}`,
  at: n * 10 + 2,
  outcome: "completed",
});
const turns = (count: number) =>
  Array.from({ length: count }, (_, n) => [asked(n), said(n), ended(n)]).flat();

/** A Matter that reads `journal` as its server does, each earlier part once
 * the test lets it come, and what a window missed as the test says. */
async function drawn(journal: AgentEntry[], left?: string) {
  const places = Object.fromEntries(journal.map((entry, index) => [entry.id, index]));
  const waiting: ((page: JournalPage) => void)[] = [];
  const befores: number[] = [];
  const sinces: unknown[] = [];
  const listeners = new Set<(news: ConversationNews) => void>();
  const address = { kind: "quark", installation: "inst-t", key: "k", record: "life" } as const;
  const asks = { approvals: [], questions: [] };
  const whole = (feed: string): ConversationRead => ({
    ok: true,
    address,
    snapshot: { seq: 1, feed, last: journal.length - 1, state, ...journalWindow(journal, places) },
    asks,
  });
  let read: () => ConversationRead | Promise<ConversationRead> = () => whole("f");
  const entryCalls: (readonly string[])[] = [];
  let entryFailure: string | undefined;
  window.matterAgent = agentBridge({
    conversation: {
      ...noConversation,
      snapshot: async (conversation, since) => {
        if (conversation.kind !== "quark" || conversation.key !== "k")
          return { ok: false, problem: { message: "Another conversation" } };
        sinces.push(since);
        return read();
      },
      earlier: (_of, before) => {
        befores.push(before);
        return new Promise((resolve) => waiting.push(resolve));
      },
      entries: async (_of, ids) => {
        entryCalls.push([...ids]);
        if (entryFailure) return { ok: false, problem: { message: entryFailure } };
        const wanted = new Set(ids);
        const found = journal.filter((each) => wanted.has(each.id));
        return found.length > 0
          ? { ok: true, entries: found }
          : { ok: false, problem: { message: "Entry not found" } };
      },
      news: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  const draw = (key = "k", away = false) =>
    act(async () =>
      root.render(
        <ComputerAwayContext.Provider value={away}>
          <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
            <AgentConversation key={key} agent={{ key, name: "Ada" }} onOpenLink={() => {}} />
          </QuarkScopeContext.Provider>
        </ComputerAwayContext.Provider>,
      ),
    );
  if (left) conversationPlace(HERE, address).scroll = { row: left, above: 0 };
  await draw();
  const news = (change: Omit<HostConversationChange["change"], "state">) => ({
    type: "change" as const,
    address,
    change,
  });
  return {
    /** Where the person is left in it. */
    place: () => conversationPlace(HERE, address).scroll?.row,
    /** Its computer goes away. */
    goesAway: () => draw("k", true),
    comesBack: () => draw(),
    /** Another conversation is shown in its place. */
    switchAway: (key = "other") => draw(key),
    /** How Matter answers its next reads. */
    answers: (next: typeof read) => {
      read = next;
    },
    whole,
    /** What it missed, as Matter answers it. */
    missed: (seq: number, entries: AgentEntry[], at: Record<string, number>): ConversationRead => ({
      ok: true,
      address,
      change: { seq, feed: "f", state, entries, places: at },
      asks,
    }),
    tell: (change: Parameters<typeof news>[0]) =>
      act(async () => {
        for (const listener of listeners) listener(news(change));
      }),
    sinces,
    asks: () => befores.length,
    come: (feed = "f") =>
      act(async () => {
        const before = befores[befores.length - waiting.length] as number;
        waiting.shift()?.({
          ok: true,
          page: { seq: 1, feed, ...journalWindow(journal, places, before) },
        });
      }),
    fail: () =>
      act(async () => waiting.shift()?.({ ok: false, problem: { message: "It went away." } })),
    entryCalls: () => [...entryCalls],
    setEntryFailure: (message: string | undefined) => {
      entryFailure = message;
    },
  };
}
const log = () => container.querySelector('[role="log"]')?.textContent ?? "";
const button = (name: string) =>
  [...container.querySelectorAll("button")].find((each) => each.textContent === name);
const press = (name: string) => act(async () => button(name)?.click());
// Read each rendered paragraph separately so an adjacent <time> (e.g. "1 Jan 1970"
// in en-GB) never runs its leading digit into "Question <n>".
const questions = () =>
  [...container.querySelectorAll('[role="log"] p')]
    .map((p) => /^Question (\d+)$/.exec(p.textContent ?? ""))
    .filter((match): match is RegExpExecArray => match !== null)
    .map(([, n]) => Number(n));
const numbers = (from: number, to: number) => Array.from({ length: to - from }, (_, n) => from + n);

test("Show earlier reads the part before what is held, until the conversation is whole", async () => {
  const page = await drawn(turns(25));
  expect(questions()).toEqual(numbers(15, 25));
  await press("Show earlier");
  expect(button("Loading earlier…")).toBeDefined();
  // A second press while it is on its way asks nothing more.
  await press("Loading earlier…");
  expect(page.asks()).toBe(1);
  await page.come();
  expect(questions()).toEqual(numbers(5, 25));
  await press("Show earlier");
  await page.come();
  expect(questions()).toEqual(numbers(0, 25));
  expect(button("Show earlier")).toBeUndefined();
});

test("a part that doesn't come says why, and is asked for again at a press", async () => {
  const page = await drawn(turns(15));
  await press("Show earlier");
  await page.fail();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("It went away.");
  await press("Show earlier");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await page.come();
  expect(questions()).toEqual(numbers(0, 15));
});

const reply25 = { ...said(25), id: "r25" } as AgentEntry;
/** Said meanwhile, in the row already there. */
const more = { ...said(24), text: "Said meanwhile." } as AgentEntry;

test("read up, another conversation shown and back: the parts read stay, and only what was missed is asked for", async () => {
  const page = await drawn(turns(25));
  await press("Show earlier");
  await page.come();
  expect(questions()).toEqual(numbers(5, 25));
  await page.switchAway();
  page.answers(() => page.missed(2, [more], { r24: 73 }));
  await page.comesBack();
  expect(page.sinces).toEqual([undefined, { feed: "f", seq: 1 }]);
  expect(questions()).toEqual(numbers(5, 25));
  expect(log()).toContain("Said meanwhile.");
  // And what is before them is still there to read.
  await press("Show earlier");
  await page.come();
  expect(questions()).toEqual(numbers(0, 25));
});

test("its computer away and back, the parts read stay, and what was missed comes in", async () => {
  const page = await drawn(turns(25));
  await press("Show earlier");
  await page.come();
  await page.goesAway();
  expect(questions()).toEqual(numbers(5, 25));
  page.answers(() => page.missed(2, [more], { r24: 73 }));
  await page.comesBack();
  expect(page.sinces.at(-1)).toEqual({ feed: "f", seq: 1 });
  expect(questions()).toEqual(numbers(5, 25));
  expect(log()).toContain("Said meanwhile.");
});

test("more missed than Matter says at once, or another agent process there: the latest part, and the earlier ones go", async () => {
  const page = await drawn(turns(25));
  await press("Show earlier");
  await page.come();
  await page.goesAway();
  page.answers(() => page.whole("another"));
  await page.comesBack();
  expect(questions()).toEqual(numbers(15, 25));
  // Its next asks name that one.
  await page.goesAway();
  await page.comesBack();
  expect(page.sinces.at(-1)).toEqual({ feed: "another", seq: 1 });
});

test("news heard while what was missed is on its way never hides it", async () => {
  const page = await drawn(turns(15));
  await page.goesAway();
  let come: (read: ConversationRead) => void = () => {};
  page.answers(() => new Promise((resolve) => (come = resolve)));
  await page.comesBack();
  await page.tell({
    seq: 4,
    feed: "f",
    entries: [{ ...said(40), id: "r40" }],
    places: { r40: 99 },
  });
  await act(async () => come(page.missed(3, [reply25], { r25: 45 })));
  expect(log()).toContain("Answer 25.");
  expect(log()).toContain("Answer 40.");
});

test("the rest of an answer joins what is held of it, and is read again where what is held ends elsewhere", async () => {
  const page = await drawn(turns(2));
  const answer = (text: string) => ({ ...said(9), text }) as AgentEntry;
  const places = { r9: 9 };
  await page.tell({ seq: 2, feed: "f", entries: [answer("One ")], places });
  await page.tell({ seq: 3, feed: "f", entries: [answer("two ")], places, grown: { r9: 4 } });
  expect(log()).toContain("One two");
  let come: (read: ConversationRead) => void = () => {};
  page.answers(() => new Promise((resolve) => (come = resolve)));
  await page.tell({ seq: 5, feed: "f", entries: [answer("four ")], places, grown: { r9: 14 } });
  expect(page.sinces.at(-1)).toEqual({ feed: "f", seq: 3 });
  expect(log()).not.toContain("four");
  // The journal is behind what was told, and the news after its reading is whole.
  await page.tell({ seq: 6, feed: "f", entries: [answer("One two three four five")], places });
  await act(async () => come(page.missed(5, [answer("One two th")], places)));
  expect(log()).toContain("One two three four five");
  expect(page.sinces).toHaveLength(2);
  // It was written anew, shorter, in news that never came.
  page.answers(() => page.missed(8, [answer("Anew again")], places));
  await page.tell({ seq: 8, feed: "f", entries: [answer(" again")], places, grown: { r9: 4 } });
  expect(log()).toContain("Anew again");
  expect(page.sinces).toHaveLength(3);
  // Half an emoji, as the wire carries it, is told again with its other half.
  await page.tell({ seq: 9, feed: "f", entries: [answer("Anew \ufffd")], places });
  await page.tell({ seq: 10, feed: "f", entries: [answer("😀.")], places, grown: { r9: 5 } });
  expect(log()).toContain("Anew 😀.");
  expect(page.sinces).toHaveLength(3);
});

test("a read that failed is made again at its next news, which alone would leave a gap", async () => {
  const page = await drawn(turns(15));
  await page.goesAway();
  page.answers(() => ({ ok: false, problem: { message: "Not now" } }));
  await page.comesBack();
  const reads = page.sinces.length;
  page.answers(() => page.missed(5, [reply25], { r25: 45 }));
  await page.tell({ seq: 5, feed: "f", entries: [], places: {} });
  expect(page.sinces).toHaveLength(reads + 1);
  expect(log()).toContain("Answer 25.");
});

test("news or a part numbered by another agent process has the conversation read again, and joins nothing", async () => {
  const page = await drawn(turns(25));
  page.answers(() => page.whole("another"));
  await page.tell({ seq: 2, feed: "another", entries: [reply25], places: { r25: 3 } });
  expect(page.sinces).toHaveLength(2);
  expect(questions()).toEqual(numbers(15, 25));
  expect(log()).not.toContain("Answer 25.");
  await press("Show earlier");
  page.answers(() => page.whole("third"));
  await page.come("third");
  expect(page.sinces).toHaveLength(3);
  expect(questions()).toEqual(numbers(15, 25));
  await press("Show earlier");
  await page.come("third");
  expect(questions()).toEqual(numbers(5, 25));
});

test("a conversation not shown is held until twenty-four others were shown since, then read as anew", async () => {
  const page = await drawn(turns(25));
  await press("Show earlier");
  await page.come();
  for (let n = 0; n < 23; n++) await page.switchAway(`other-${n}`);
  await page.comesBack();
  expect(page.sinces.at(-1)).toEqual({ feed: "f", seq: 1 });
  for (let n = 0; n < 25; n++) await page.switchAway(`another-${n}`);
  await page.comesBack();
  expect(page.sinces.at(-1)).toBeUndefined();
  expect(questions()).toEqual(numbers(15, 25));
});

test("opened again where the person left it, in the part before the latest: that part is read before it shows", async () => {
  const page = await drawn(turns(25), "m7");
  expect(page.asks()).toBe(1);
  expect(log()).not.toContain("Question 20");
  // Said meanwhile, it waits for the part too.
  await page.tell({ seq: 2, feed: "f", entries: [reply25], places: { r25: 75 } });
  expect(log()).not.toContain("Answer 25.");
  await page.come();
  expect(questions()).toContain(7);
  expect(log()).toContain("Answer 25.");
  expect(page.place()).toBe("m7");
  expect(page.asks()).toBe(1);
});

test("left further up than that, or that part not coming, it opens at the latest, and its place goes", async () => {
  const page = await drawn(turns(45), "m7");
  await page.come();
  expect(page.asks()).toBe(1);
  expect(questions()).toContain(44);
  expect(page.place()).toBeUndefined();
  await act(async () => root.render(null));
  forgetConversations();
  const again = await drawn(turns(25), "m7");
  await again.fail();
  expect(questions()).toEqual(numbers(15, 25));
  expect(again.place()).toBeUndefined();
});

test("left in the latest part, or at the end, nothing more is read to open", async () => {
  expect((await drawn(turns(25), "m20")).asks()).toBe(0);
  await act(async () => root.render(null));
  forgetConversations();
  forgetKeptPlaces();
  expect((await drawn(turns(25))).asks()).toBe(0);
});

test("expanding trimmed tool calls and grouped thoughts fetches full payloads in batches and retries cleanly after failure", async () => {
  const fullOutput = `FULL_TOOL_OUTPUT_MARKER\n${"line ".repeat(120)}`;
  const firstThought = `First thought heading\nFIRST_THOUGHT_BODY_MARKER ${"reasoning ".repeat(40)}`;
  const secondThought = `Second thought heading\nSECOND_THOUGHT_BODY_MARKER ${"more reasoning ".repeat(40)}`;
  const journal: AgentEntry[] = [
    {
      kind: "message",
      id: "m0",
      at: 1,
      from: { kind: "person" },
      text: "Check the file",
      delivery: { state: "accepted" },
    },
    { kind: "start", id: "s0", at: 2, turn: "t0" },
    { kind: "thought", id: "th-1", at: 3, turn: "t0", text: firstThought },
    { kind: "thought", id: "th-2", at: 4, turn: "t0", text: secondThought },
    {
      kind: "tool",
      id: "call-1",
      at: 5,
      turn: "t0",
      title: "Read example.ts",
      toolKind: "read",
      status: "completed",
      input: JSON.stringify({ path: "example.ts" }),
      output: fullOutput,
    },
    { kind: "reply", id: "r0", at: 6, turn: "t0", text: "Checked example.ts." },
    { kind: "turn", id: "t0", at: 7, outcome: "completed" },
  ];
  const page = await drawn(journal);
  expect(log()).not.toContain("FULL_TOOL_OUTPUT_MARKER");
  expect(log()).not.toContain("FIRST_THOUGHT_BODY_MARKER");
  expect(log()).not.toContain("SECOND_THOUGHT_BODY_MARKER");
  expect(page.entryCalls()).toEqual([]);

  // Open the completed turn fold first, then expand the tool row; fail the first fetch.
  const turnFoldBtn = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
  expect(turnFoldBtn).toBeTruthy();
  await act(async () => turnFoldBtn?.click());

  page.setEntryFailure("Temporary network error");
  const toolBtn = [
    ...container.querySelectorAll<HTMLButtonElement>("button.conversation-tool-row"),
  ].find((btn) => btn.textContent?.includes("Read example.ts"));
  expect(toolBtn).toBeTruthy();
  await act(async () => toolBtn?.click());
  expect(page.entryCalls()).toEqual([["call-1"]]);
  expect(log()).toContain("Temporary network error");

  // Try again succeeds and hydrates full output in place.
  page.setEntryFailure(undefined);
  const retryBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent?.trim() === "Try again",
  );
  expect(retryBtn).toBeTruthy();
  await act(async () => retryBtn?.click());
  expect(page.entryCalls()).toEqual([["call-1"], ["call-1"]]);
  expect(log()).toContain("FULL_TOOL_OUTPUT_MARKER");

  // Collapsing and reopening uses the hydrated entry with 0 extra fetches.
  await act(async () => toolBtn?.click());
  await act(async () => toolBtn?.click());
  expect(page.entryCalls()).toEqual([["call-1"], ["call-1"]]);

  // Expanding a grouped thought hydrates ALL trimmed member thoughts in 1 batched call.
  const thoughtBtn = [
    ...container.querySelectorAll<HTMLButtonElement>("button.conversation-tool-row"),
  ].find((btn) => btn.textContent?.includes("Thinking"));
  expect(thoughtBtn).toBeTruthy();
  await act(async () => thoughtBtn?.click());
  expect(page.entryCalls()).toEqual([["call-1"], ["call-1"], ["th-1", "th-2"]]);
  expect(log()).toContain("FIRST_THOUGHT_BODY_MARKER");
  expect(log()).toContain("SECOND_THOUGHT_BODY_MARKER");
});

test("Find hydrates trimmed tool outputs and matches text inside them", async () => {
  const { findOwner, runFind } = await import("../src/ui/conversation/find-owner.ts");
  const fullOutput = `prefix\n${"padding ".repeat(60)}\nFIND_NEEDLE_IN_TRIMMED_OUTPUT\n`;
  const journal: AgentEntry[] = [
    {
      kind: "message",
      id: "m0",
      at: 1,
      from: { kind: "person" },
      text: "Search for the error",
      delivery: { state: "accepted" },
    },
    { kind: "start", id: "s0", at: 2, turn: "t0" },
    {
      kind: "tool",
      id: "call-find",
      at: 3,
      turn: "t0",
      title: "Run diagnostic",
      toolKind: "execute",
      status: "completed",
      input: JSON.stringify({ command: "check" }),
      output: fullOutput,
    },
    { kind: "reply", id: "r0", at: 4, turn: "t0", text: "Done." },
    { kind: "turn", id: "t0", at: 5, outcome: "completed" },
  ];
  const page = await drawn(journal);
  expect(page.entryCalls()).toEqual([]);

  const area = findOwner(document.body);
  expect(area).toBeTruthy();
  await act(async () => {
    if (area) runFind(area);
  });

  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Find in conversation"]',
  );
  expect(input).toBeTruthy();
  await act(async () => {
    if (!input) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "FIND_NEEDLE_IN_TRIMMED_OUTPUT");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    await Promise.resolve();
  });

  expect(page.entryCalls()).toEqual([["call-find"]]);
  expect(log()).toContain("FIND_NEEDLE_IN_TRIMMED_OUTPUT");
  expect(container.textContent).toContain("1 of 1");
});
