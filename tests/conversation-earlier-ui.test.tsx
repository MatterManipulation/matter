// @vitest-environment jsdom

import { ComputerAwayContext, QuarkScopeContext } from "@matter/ui/host";
import { act } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { ConversationNews, ConversationRead, JournalPage } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import { journalWindow } from "../src/server/journal-window.ts";
import { AgentConversation } from "../src/ui/conversation/AgentConversation.tsx";
import { runFind } from "../src/ui/conversation/find-owner.ts";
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
const asked = (n: number, more: object = {}): AgentEntry => ({
  kind: "message",
  id: `m${n}`,
  at: n * 10,
  from: { kind: "person" },
  text: `Question ${n}`,
  delivery: { state: "accepted", turn: `t${n}` },
  ...more,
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
  const news = (
    change: Omit<Extract<ConversationNews, { type: "change" }>["change"], "state">,
  ) => ({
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

test("read up by a finger, a part that comes is drawn once the finger is up and the view has rested, and a pull at the very top asks for the next", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const page = await drawn(turns(45));
  const scroller = container.querySelector('[role="log"]') as HTMLElement;
  const row = scroller.querySelector("[data-row]") as HTMLElement;
  const touch = (kind: string, at: Element, touches: { clientY: number }[]) =>
    act(async () => {
      const event = Object.assign(new Event(kind, { bubbles: true }), { touches });
      at.dispatchEvent(event);
    });
  // Up, as a finger drags it, to the top.
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 5000 });
  scroller.scrollTop = 300;
  await touch("touchstart", row, [{ clientY: 10 }]);
  await touch("touchmove", row, [{ clientY: 60 }]);
  await act(async () => {
    scroller.scrollTop = 100;
    scroller.dispatchEvent(new Event("scroll"));
  });
  expect(page.asks()).toBe(1);
  await page.come();
  expect(questions()).toEqual(numbers(35, 45));
  expect(button("Loading earlier…")).toBeDefined();
  await act(async () => vi.advanceTimersByTime(1000));
  expect(questions()).toEqual(numbers(35, 45));
  // Up, its fling goes on.
  await touch("touchend", row, []);
  await act(async () => vi.advanceTimersByTime(100));
  await act(async () => {
    scroller.scrollTop = 40;
    scroller.dispatchEvent(new Event("scroll"));
  });
  await act(async () => vi.advanceTimersByTime(100));
  expect(questions()).toEqual(numbers(35, 45));
  await act(async () => vi.advanceTimersByTime(60));
  expect(questions()).toEqual(numbers(25, 45));
  // At the very top, where a pull scrolls nothing.
  await act(async () => {
    scroller.scrollTop = 0;
  });
  await touch("touchstart", scroller, [{ clientY: 10 }]);
  await touch("touchmove", scroller, [{ clientY: 60 }]);
  await touch("touchend", scroller, []);
  await act(async () => vi.advanceTimersByTime(200));
  expect(page.asks()).toBe(2);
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

test("Find reads the earlier parts one after another while it is open, and none once closed", async () => {
  const page = await drawn(turns(45));
  const area = container.querySelector(".conversation");
  if (!area) throw new Error("No conversation");
  await act(async () => runFind(area));
  expect(page.asks()).toBe(1);
  const field = container.querySelector<HTMLInputElement>(
    'input[aria-label="Find in conversation"]',
  );
  if (!field) throw new Error("No Find field");
  await act(async () => {
    const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    value?.set?.call(field, "Question 2");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const count = () => container.querySelector(".conversation-find-count")?.textContent;
  expect(count()).toBe("Searching…");
  await page.come();
  // Questions 25 to 29, and more may come.
  expect(page.asks()).toBe(2);
  expect(count()).toMatch(/of 5\+$/);
  await page.come();
  expect(page.asks()).toBe(3);
  expect(count()).toMatch(/of 10\+$/);
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  await page.come();
  expect(page.asks()).toBe(3);
});

test("a quote's source in an earlier part is read, shown, and said to load meanwhile", async () => {
  const quote = {
    context: [{ kind: "text", title: "Ada: Answer 3", text: "Answer 3", source: "r3" }],
  };
  const page = await drawn([...turns(25), asked(25, quote), said(25), ended(25)]);
  const chip = () => button("Answer 3");
  await act(async () => chip()?.click());
  expect(chip()?.closest("li")?.querySelector('[role="status"]')?.textContent).toBe(
    "Loading earlier…",
  );
  await page.come();
  // Its part is the one before that too.
  expect(page.asks()).toBe(2);
  await page.come();
  expect(log()).toContain("Answer 3.");
  expect(chip()?.closest("li")?.querySelector('[role="status"]')).toBeNull();
});

test("a quote's source that no earlier part holds says it can't be shown", async () => {
  const quote = {
    context: [{ kind: "text", title: "Ada: Gone", text: "Gone", source: "r99" }],
  };
  const page = await drawn([...turns(15), asked(15, quote), said(15), ended(15)]);
  await act(async () => button("Gone")?.click());
  await page.come();
  expect(button("Gone")?.closest("li")?.querySelector('[role="status"]')?.textContent).toBe(
    "Its answer couldn't be loaded.",
  );
});

test("a subagent at work from an earlier part is listed whole and drawn with its part; the list's foot says there is more", async () => {
  const call = (id: string, at: string): AgentEntry => ({
    kind: "tool",
    id,
    at: 1,
    turn: "t0",
    title: id,
    toolKind: "think",
    status: "completed",
    subagent: { state: at, description: id } as never,
  });
  const [first, ...rest] = turns(25);
  const page = await drawn([
    first as AgentEntry,
    call("Reads the docs", "running"),
    call("Read the code", "completed"),
    ...rest,
    call("Ran the tests", "completed"),
  ]);
  const list = () => container.querySelector('[aria-label="Subagents"]')?.textContent ?? "";
  await openStrip();
  expect(list()).toContain("Reads the docs");
  expect(log()).not.toContain("Reads the docs");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Ended subagents"]')?.click(),
  );
  expect(list()).toContain("Ran the tests");
  expect(list()).not.toContain("Read the code");
  const foot = [...container.querySelectorAll('[aria-label="Subagents"] button')].find(
    (each) => each.textContent === "Show earlier",
  );
  await act(async () => (foot as HTMLButtonElement | undefined)?.click());
  await page.come();
  await act(async () => (foot as HTMLButtonElement | undefined)?.click());
  await page.come();
  expect(list()).toContain("Read the code");
});

test("what was on its way as its computer went away is no longer said to load, nor to be searched", async () => {
  const page = await drawn(turns(25));
  await press("Show earlier");
  expect(button("Loading earlier…")).toBeDefined();
  await page.goesAway();
  expect(button("Loading earlier…")).toBeUndefined();
  expect(button("Show earlier")).toBeDefined();
  const area = container.querySelector(".conversation");
  if (!area) throw new Error("No conversation");
  await act(async () => runFind(area));
  const field = container.querySelector<HTMLInputElement>(
    'input[aria-label="Find in conversation"]',
  );
  if (!field) throw new Error("No Find field");
  await act(async () => {
    const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    value?.set?.call(field, "Question 2,");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.querySelector(".conversation-find-count")?.textContent).toBe(
    "No matches loaded",
  );
});

const strip = () => container.querySelector('section[aria-label="Subagents"]');
const openStrip = () =>
  act(async () => strip()?.querySelector<HTMLButtonElement>("button[aria-expanded]")?.click());
const inStrip = (name: string) =>
  [...(strip()?.querySelectorAll("button") ?? [])].find((each) => each.textContent === name);
const call = (id: string, at: string): AgentEntry => ({
  kind: "tool",
  id,
  at: 1,
  turn: "t0",
  title: id,
  toolKind: "think",
  status: "completed",
  subagent: { state: at, description: id } as never,
});

test("with only running subagents held, the list's foot reads the ended ones that came before", async () => {
  const [first, ...rest] = turns(15);
  const page = await drawn([
    first as AgentEntry,
    call("Read the code", "completed"),
    ...rest,
    call("Reads the docs", "running"),
  ]);
  await openStrip();
  expect(strip()?.textContent).not.toContain("Read the code");
  await act(async () => inStrip("Show earlier")?.click());
  await page.come();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Ended subagents"]')?.click(),
  );
  expect(strip()?.textContent).toContain("Read the code");
  expect(inStrip("Show earlier")).toBeUndefined();
});

test("with none held, one row reads those that came before; a conversation that had none shows nothing", async () => {
  const [first, ...rest] = turns(15);
  const page = await drawn([first as AgentEntry, call("Read the code", "completed"), ...rest]);
  await act(async () => inStrip("Show earlier subagents")?.click());
  await page.come();
  expect(strip()?.textContent).toContain("1 stopped");
  expect(inStrip("Show earlier subagents")).toBeUndefined();
  await act(async () => root.render(null));
  forgetConversations();
  await drawn(turns(15));
  expect(strip()).toBeNull();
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

test("a conversation not shown is held until eight others were shown since, then read as anew", async () => {
  const page = await drawn(turns(25));
  await press("Show earlier");
  await page.come();
  for (let n = 0; n < 7; n++) await page.switchAway(`other-${n}`);
  await page.comesBack();
  expect(page.sinces.at(-1)).toEqual({ feed: "f", seq: 1 });
  for (let n = 0; n < 10; n++) await page.switchAway(`another-${n}`);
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
