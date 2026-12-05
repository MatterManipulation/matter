// @vitest-environment jsdom
// The subagents' one line over the message box, and the list it opens.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import type { ConversationRequest } from "../src/ui/conversation/types.ts";
import { WindowFrameContext } from "../src/ui/frame.tsx";
import { conversationHost } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
const NOW = 100_000_000;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete (window as { matterAgent?: unknown }).matterAgent;
  vi.useRealTimers();
});

const ignore = () => {};
type Subagent = NonNullable<Extract<AgentEntry, { kind: "tool" }>["subagent"]>;
type Engine = NonNullable<Subagent["runs"]>["engine"];
const asked: AgentEntry = {
  kind: "message",
  id: "m",
  at: 1,
  from: { kind: "person" },
  text: "Survey it",
  delivery: { state: "accepted", turn: "t" },
};
const call = (
  id: string,
  state: Subagent["state"],
  more: Partial<Subagent> & { engine?: Engine } = {},
): AgentEntry => {
  const { engine = "claude", ...rest } = more;
  return {
    kind: "tool",
    id,
    at: NOW - 8 * 3_600_000,
    turn: "t",
    title: "Task",
    status: state === "running" ? "in_progress" : "completed",
    subagent: {
      description: id,
      state,
      runs: { engine },
      startedAt: NOW - 6 * 60_000,
      ...(state === "running" ? {} : { endedAt: NOW - 1_000 }),
      ...rest,
    },
  };
};
const approval = (on: string): ConversationRequest => ({
  owner: { kind: "matter" },
  kind: "approval",
  approval: { id: "q", askedAt: 1, call: on, title: "git push", options: [] },
});

async function show(
  entries: AgentEntry[],
  more: {
    asks?: string;
    running?: boolean;
    compact?: boolean;
    host?: Partial<ConversationHost>;
  } = {},
) {
  await act(async () =>
    root.render(
      <WindowFrameContext.Provider
        value={more.compact ? ({ compact: true, inSight: true } as never) : null}
      >
        <ConversationHostContext.Provider value={conversationHost(more.host)}>
          <AgentConversationView
            label="Conversation"
            transcript={{
              entries: [asked, ...entries],
              name: "Claude",
              owner: { kind: "matter" },
              onOpenLink: ignore,
              onOpenAttachment: ignore,
              ...(more.asks ? { requests: [approval(more.asks)] } : {}),
            }}
            composer={{
              conversation: "c",
              draft: EMPTY_DRAFT,
              onDraftChange: ignore,
              onSend: async () => {},
              ...(more.running === undefined ? {} : { running: more.running }),
              onStop: async () => {},
              availability: { kind: "ready" },
            }}
          />
        </ConversationHostContext.Provider>
      </WindowFrameContext.Provider>,
    ),
  );
}

const strip = () => container.querySelector('section[aria-label="Subagents"]');
/** The line, folded or the open list's head: the strip's first press. */
const line = () => {
  const found = strip()?.querySelector<HTMLButtonElement>("button[aria-expanded]");
  if (!found) throw new Error("No line");
  return found;
};
const press = (element: HTMLElement | null | undefined) =>
  act(async () => {
    if (!element) throw new Error("Nothing to press");
    element.click();
  });
const named = (words: string) =>
  [...(strip()?.querySelectorAll("button") ?? [])].find((each) =>
    [each.textContent, each.getAttribute("aria-label")].includes(words),
  );
const list = () => strip()?.querySelector('section[aria-label="Subagent list"]');
const listed = () =>
  [...(list()?.querySelectorAll('button[aria-label^="Open "]') ?? [])].map((each) =>
    each.getAttribute("aria-label"),
  );
/** The line's marks, by the state each is ringed in. */
const marks = () =>
  [...line().querySelectorAll("[data-state]")].map((each) => each.getAttribute("data-state"));

test("while subagents work the line says how many and the longest current work's time, folded until it is pressed, whether or not the lead's turn ended", async () => {
  const working = [
    call("Types", "running"),
    call("Delta", "running", { startedAt: NOW - 2 * 60_000 }),
  ];
  for (const running of [true, false, undefined]) {
    await show([...working, { kind: "turn", id: "t", at: NOW - 90_000, outcome: "completed" }], {
      ...(running === undefined ? {} : { running }),
    });
    expect(line().textContent).toBe("2 at work6m");
    expect(line().getAttribute("aria-expanded")).toBe("false");
    // Both on one engine: its one mark.
    expect(marks()).toEqual(["running"]);
    expect(list()).toBeNull();
    // Its Stop is in the list, and it isn't said to wait on them.
    expect(strip()?.textContent).not.toMatch(/Waiting|Stop/);
  }
  await press(line());
  expect(line().getAttribute("aria-expanded")).toBe("true");
  expect(listed()).toEqual(["Open Types", "Open Delta"]);
  await press(line());
  expect(list()).toBeNull();
});

test("folded, the line has one mark for each engine at work, however many work on it, and says how many in words", async () => {
  await show([
    call("a", "running", { engine: "codex" }),
    call("b", "running", { engine: "codex" }),
  ]);
  expect(marks()).toEqual(["running"]);
  expect(line().textContent).toBe("2 at work6m");
  await show([
    ...["a", "b", "c"].map((id) => call(id, "running")),
    ...["d", "e"].map((id) => call(id, "running", { engine: "codex" })),
    call("f", "running", { engine: "antigravity" }),
  ]);
  expect(marks()).toEqual(["running", "running", "running"]);
  expect(line().textContent).toBe("6 at work6m");
});

test("open, the head is its words and chevron alone, and each row has its one mark: as many turning as work", async () => {
  await show([
    call("a", "running", { engine: "codex" }),
    call("b", "running", { engine: "codex" }),
    call("c", "running"),
  ]);
  expect(marks()).toHaveLength(2);
  await press(line());
  expect(line().getAttribute("aria-expanded")).toBe("true");
  expect(line().textContent).toBe("3 at work");
  expect(marks()).toEqual([]);
  const ringed = [...(list()?.querySelectorAll('[data-state="running"]') ?? [])];
  expect(ringed).toHaveLength(3);
});

test("one that waits for the person comes first, ringed, and the line names it", async () => {
  const entries = [call("Types", "running"), call("Lint", "running", { engine: "codex" })];
  await show(entries, { asks: "Lint" });
  expect(marks()).toEqual(["asking", "running"]);
  expect(line().textContent).toContain("Lint asks you");
  expect(line().textContent).not.toContain("at work");
});

test("a failure since the person's last message is ringed and named until the list is opened, also once none works, and again when it fails again", async () => {
  const failed = call("Types", "failed");
  await show([failed, call("Delta", "running")]);
  expect(line().textContent).toContain("Types failed");
  expect(marks()).toEqual(["failed", "running"]);
  await show([failed, call("Delta", "done")]);
  expect(line().textContent).toBe("Types failed");
  await press(line());
  // Open, the failure is in view, and the strip is the line that counts.
  expect(listed()).toContain("Open Types");
  expect(strip()?.textContent).toContain("Subagents · 1 finished · 1 failed");
  expect(document.activeElement).toBe(line());
  await press(line());
  expect(strip()?.textContent).toBe("Subagents · 1 finished · 1 failed");
  await show([call("Types", "failed", { endedAt: NOW }), call("Delta", "running")]);
  expect(line().textContent).toContain("Types failed");
  await press(line());
  // The one at work alone is the head, the failure under it.
  expect(opens("Delta")).toBe(1);
  expect(listed()).toEqual(["Open Types"]);
});

test("a failure before the person's last message isn't on the line; a schedule's message is none of theirs", async () => {
  const failed = call("Types", "failed", { endedAt: NOW - 60_000 });
  const said = { ...asked, id: "m2", at: NOW - 30_000 } as Extract<AgentEntry, { kind: "message" }>;
  await show([failed, { ...said, schedule: { id: "s", occurrence: "o" } }]);
  expect(line().textContent).toBe("Types failed");
  await show([failed, said]);
  expect(strip()?.textContent).toBe("Subagents · 1 failed");
  await show([failed, said, call("Delta", "running")]);
  expect(line().textContent).toBe("Running · Delta6m");
});

test("one that fails while the list is open is seen there", async () => {
  await show([call("Types", "running"), call("Delta", "running")]);
  await press(line());
  await show([call("Types", "failed"), call("Delta", "running")]);
  expect(strip()?.textContent).not.toContain("at work");
  expect(opens("Delta")).toBe(1);
  await press(line());
  expect(line().textContent).toBe("Running · Delta6m");
});

test("one that finishes while others work is ringed and named for a moment, then leaves", async () => {
  await show([call("Types", "running"), call("Delta", "running")]);
  await show([call("Types", "running"), call("Delta", "done")]);
  expect(line().textContent).toContain("Delta finished");
  expect(marks()).toEqual(["done", "running"]);
  await act(async () => vi.advanceTimersByTime(2_500));
  expect(line().textContent).toContain("Delta finished");
  await act(async () => vi.advanceTimersByTime(1_000));
  expect(line().textContent).toBe("Running · Types6m 4s");
  expect(marks()).toEqual(["running"]);
  // The last one leaves no moment: the strip is the line that counts.
  await show([call("Types", "done"), call("Delta", "done")]);
  expect(strip()?.textContent).toBe("Subagents · 2 finished");
});

test("a conversation first read with finished ones says nothing of them while others work", async () => {
  await show([]);
  await show([call("Delta", "done"), call("Types", "running")]);
  expect(line().textContent).toBe("Running · Types6m");
});

test("the list's foot counts the ended, and Stop all stops each at work while more than one is", async () => {
  const acts: unknown[] = [];
  let refuse: string | undefined = "Types is still starting.";
  Object.defineProperty(window, "matterAgent", {
    configurable: true,
    value: {
      act: async (_owner: unknown, action: { call: string }) => {
        acts.push(action);
        return refuse && action.call === "Types"
          ? { ok: false, problem: { message: refuse } }
          : { ok: true };
      },
      schedules: { list: async () => [], onChange: () => () => {} },
    },
  });
  await show([call("Types", "running"), call("Delta", "running"), call("Old", "done")]);
  await press(line());
  expect(named("1 finished")?.getAttribute("aria-pressed")).toBe("false");
  await press(named("Stop all"));
  expect(acts).toEqual([
    { op: "stop-subagent", call: "Types" },
    { op: "stop-subagent", call: "Delta" },
  ]);
  expect(strip()?.querySelector('[role="alert"]')?.textContent).toBe("Types is still starting.");
  refuse = undefined;
  await press(named("Stop all"));
  expect(strip()?.querySelector('[role="alert"]')).toBeNull();
  await show([call("Types", "running"), call("Delta", "done"), call("Old", "done")]);
  expect(named("Stop all")).toBeUndefined();
  expect(named("2 finished")).toBeDefined();
});

const swipe = (on: Element | null | undefined, by: { x?: number; y?: number }) =>
  act(async () => {
    const touch = (type: string, x: number, y: number) =>
      on?.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true }), {
          touches: [{ clientX: x, clientY: y }],
        }),
      );
    touch("touchstart", 100, 100);
    touch("touchmove", 100 + (by.x ?? 0), 100 + (by.y ?? 0));
  });

test("swiping down folds the open list, unless the list itself scrolls that way", async () => {
  await show([call("Types", "running"), call("Delta", "running")], { compact: true });
  await press(line());
  await swipe(line(), { y: -80 });
  await swipe(line(), { x: 90, y: 60 });
  await swipe(line(), { y: 10 });
  expect(list()).not.toBeNull();
  const rows = list();
  if (!rows) throw new Error("No list");
  rows.scrollTop = 40;
  await swipe(rows.firstElementChild, { y: 80 });
  expect(list()).not.toBeNull();
  rows.scrollTop = 0;
  await swipe(rows.firstElementChild, { y: 80 });
  expect(list()).toBeNull();
  await press(line());
  await swipe(line(), { y: 80 });
  expect(list()).toBeNull();
});

test("folding the ended ones lets their filter go, and a failure's line lists it whatever count was pressed", async () => {
  await show([call("Types", "running"), call("Old", "done"), call("Gone", "stopped")]);
  await press(line());
  await press(named("1 finished"));
  expect(listed()).toEqual(["Open Old"]);
  await press(named("Ended subagents"));
  expect(listed()).toEqual([]);
  expect(opens("Types")).toBe(1);
  expect(named("1 finished")?.getAttribute("aria-pressed")).toBe("false");
  await press(named("1 stopped"));
  await press(line());
  await show([
    call("Types", "running"),
    call("Old", "done"),
    call("Gone", "stopped"),
    call("Bad", "failed"),
  ]);
  expect(line().textContent).toContain("Bad failed");
  await press(line());
  expect(listed()).toContain("Open Bad");
});

/** The strip's buttons that open `name`'s conversation, head or list. */
const opens = (name: string) =>
  [...(strip()?.querySelectorAll(`button[aria-label="Open ${name}"]`) ?? [])].length;

test("open, one alone at work is the top line, its row with the fold's chevron, and not counted above itself; two get the count", async () => {
  await show([call("Types", "running"), call("Old", "done")]);
  expect(line().textContent).toBe("Running · Types6m");
  await press(line());
  expect(strip()?.textContent).not.toContain("at work");
  expect(opens("Types")).toBe(1);
  // The ended wait under the foot's count, folded.
  expect(listed()).toEqual([]);
  expect(named("1 finished")).toBeDefined();
  // The first press of the strip is that row's, then the fold.
  const presses = [...(strip()?.querySelectorAll("button") ?? [])];
  expect(presses[0]?.getAttribute("aria-label")).toBe("Open Types");
  expect(line().getAttribute("aria-expanded")).toBe("true");
  await press(line());
  expect(list()).toBeNull();
  expect(line().textContent).toBe("Running · Types6m");
  await show([call("Types", "running"), call("Delta", "running"), call("Old", "done")]);
  await press(line());
  expect(line().textContent).toBe("2 at work");
  expect(listed()).toEqual(["Open Types", "Open Delta"]);
});

test("one that starts while a count is pressed lets the count go, so what works shows; and a count pressed while some work still lists them", async () => {
  const ended = [call("Old", "done"), call("Gone", "stopped")];
  await show(ended);
  await press(line());
  await press(named("1 finished"));
  expect(listed()).toEqual(["Open Old"]);
  await show([...ended, call("New", "running")]);
  expect(opens("New")).toBe(1);
  expect(named("1 finished")?.getAttribute("aria-pressed")).toBe("false");
  expect(listed()).toEqual(["Open Old", "Open Gone"]);
  await show([...ended, call("New", "running"), call("Next", "running")]);
  await press(named("1 stopped"));
  expect(line().textContent).toBe("2 at work");
  expect(listed()).toEqual(["Open New", "Open Next", "Open Gone"]);
});

test("folded, one subagent alone is named on the line with its time, which counts on past a minute; one that asks is still said so", async () => {
  await show([call("Types", "running")]);
  expect(line().textContent).toBe("Running · Types6m");
  expect(named("Stop Types")).toBeUndefined();
  await act(async () => vi.advanceTimersByTime(14_000));
  expect(line().textContent).toBe("Running · Types6m 14s");
  await show([call("Types", "running")], { asks: "Types" });
  expect(line().textContent).toMatch(/^Types asks you/);
});

const MACBOOK = { id: "studio-id", name: "MacBook Pro M4 Max", device: "here-on-it" };
const elsewhere = (id: string, on = MACBOOK) =>
  call(id, "running", { helper: { helper: `${id}-there`, on } });
/** A row in the open list as it reads, by its subagent's name: its button
 * and the machine and time beside it. */
const rowOf = (name: string) =>
  list()?.querySelector(`button[aria-label="Open ${name}"]`)?.closest("[data-entry]");
/** What each image in `row` is called, as a screen reader names it. */
const images = (row: Element | null | undefined) =>
  [...(row?.querySelectorAll('[role="img"]') ?? [])].map((each) => each.getAttribute("aria-label"));
/** The tooltips showing, by their words. */
const tips = () => [...document.querySelectorAll('[role="tooltip"]')].map((tip) => tip.textContent);
/** The pointer come to rest on `element`, as a mouse leaves it. */
const rest = async (element: Element) => {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    element.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTime(600));
};

test("a row on another computer shows its machine before its time, named for a screen reader and under the pointer, not in words", async () => {
  await show([elsewhere("Types"), call("Delta", "running")]);
  await press(line());
  const types = rowOf("Types");
  expect(types?.textContent).toBe("TypesWorking6m");
  // Its sign, then its machine: one image more than a row here has.
  expect(images(types)).toEqual([`Running · ${MACBOOK.name}`, MACBOOK.name]);
  expect(images(rowOf("Delta"))).toEqual(["Running"]);
  const machine = types?.querySelector(`[aria-label="${MACBOOK.name}"]`);
  if (!machine) throw new Error("No machine");
  await rest(machine);
  expect(tips()).toEqual([MACBOOK.name]);
});

test("on a compact page a tap on the machine shows its name beside the row's status, and another hides it", async () => {
  await show([elsewhere("Types"), call("Delta", "running")], { compact: true });
  await press(line());
  const machine = () =>
    rowOf("Types")?.querySelector<HTMLButtonElement>(`button[aria-label="${MACBOOK.name}"]`);
  expect(machine()?.getAttribute("aria-pressed")).toBe("false");
  expect(rowOf("Types")?.textContent).not.toContain(MACBOOK.name);
  await press(machine());
  expect(machine()?.getAttribute("aria-pressed")).toBe("true");
  expect(rowOf("Types")?.textContent).toContain(MACBOOK.name);
  await press(machine());
  expect(rowOf("Types")?.textContent).not.toContain(MACBOOK.name);
});

/** The row where a helper was started, in the conversation, by its name. */
const startedRow = (name: string) =>
  container
    .querySelector(`[role="log"] button[aria-label^="Open ${name}"]`)
    ?.closest("[data-entry]");

test("where a helper was started, its row on another computer shows the same machine before its time, never its name in words, and no stop for the keys", async () => {
  await show([elsewhere("Types"), call("Delta", "running")]);
  const types = startedRow("Types");
  expect(types?.textContent).toMatch(/^TypesWorking6m/);
  expect(types?.textContent).not.toContain(MACBOOK.name);
  expect(images(types)).toEqual([`Running · ${MACBOOK.name}`, MACBOOK.name]);
  expect(images(startedRow("Delta"))).toEqual(["Running"]);
  const machine = types?.querySelector<HTMLElement>(`[aria-label="${MACBOOK.name}"]`);
  if (!machine) throw new Error("No machine");
  // On a computer the keys pass it by: the row's own name says the computer.
  expect(machine.tabIndex).toBe(-1);
  await rest(machine);
  expect(tips()).toEqual([MACBOOK.name]);
});

test("where a helper was started, its row's own name and focus tooltip say the computer it works on", async () => {
  await show([elsewhere("Types"), call("Delta", "running")]);
  const open = (name: string) =>
    startedRow(name)?.querySelector<HTMLButtonElement>(`button[aria-label^="Open ${name}"]`);
  expect(open("Types")?.getAttribute("aria-label")).toBe(`Open Types, on ${MACBOOK.name}`);
  expect(open("Delta")?.getAttribute("aria-label")).toBe("Open Delta");
  await act(async () => open("Types")?.focus());
  expect(tips()).toEqual([`Types · ${MACBOOK.name}`]);
});

test("on a compact page a tap on the machine of the row where a helper was started shows its name, and another hides it", async () => {
  await show([elsewhere("Types"), call("Delta", "running")], { compact: true });
  const machine = () =>
    startedRow("Types")?.querySelector<HTMLButtonElement>(`button[aria-label="${MACBOOK.name}"]`);
  expect(machine()?.getAttribute("aria-pressed")).toBe("false");
  expect(startedRow("Types")?.textContent).not.toContain(MACBOOK.name);
  await press(machine());
  expect(machine()?.getAttribute("aria-pressed")).toBe("true");
  expect(startedRow("Types")?.textContent).toContain(MACBOOK.name);
  await press(machine());
  expect(startedRow("Types")?.textContent).not.toContain(MACBOOK.name);
});
