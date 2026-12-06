// @vitest-environment jsdom

import * as Effect from "effect/Effect";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { publicEntry } from "../src/agent/public-agent.ts";
import { type Entry, Transcript } from "../src/home/transcript.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { findOwner } from "../src/ui/conversation/find-owner.ts";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import type { ConversationActivity } from "../src/ui/conversation/Transcript.tsx";
import type { ConversationRequest } from "../src/ui/conversation/types.ts";
import { WindowFrameContext } from "../src/ui/frame.tsx";
import { agentBridge, conversationHost, noConversation } from "./bridge-fixture.ts";
import { memoryFile } from "./transcript-file.ts";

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
  delete (window as { matterAgent?: unknown }).matterAgent;
  delete (window as { matchMedia?: unknown }).matchMedia;
  vi.useRealTimers();
});

const ignore = () => {};
type Tool = Extract<AgentEntry, { kind: "tool" }>;
type Subagent = NonNullable<Tool["subagent"]>;
const call = (id: string, subagent: Subagent, parent?: string): Tool => ({
  kind: "tool",
  id,
  at: Date.now() - 65_000,
  turn: "t",
  title: "Task",
  status: subagent.state === "running" ? "in_progress" : "completed",
  subagent,
  ...(parent ? { parent } : {}),
});
const step = (
  id: string,
  parent: string | undefined,
  title: string,
  status: Tool["status"],
): Tool => ({
  kind: "tool",
  id,
  at: Date.now() - 10_000,
  turn: "t",
  title,
  status,
  ...(parent ? { parent } : {}),
});
const asked: AgentEntry = {
  kind: "message",
  id: "m",
  at: 1,
  from: { kind: "person" },
  text: "Survey it",
  delivery: { state: "accepted", turn: "t" },
};
const claude = { id: "claude", name: "Claude" };
const working: ConversationActivity = { agent: claude, turn: "t", waiting: false };
const approval = (id: string, on: string, title: string): ConversationRequest => ({
  owner: { kind: "matter" },
  kind: "approval",
  approval: {
    id,
    askedAt: 1,
    call: on,
    title,
    options: [{ id: "y", name: "Allow once", kind: "allow_once" }],
  },
});

async function show(
  entries: AgentEntry[],
  more: {
    active?: ConversationActivity;
    requests?: ConversationRequest[];
    aside?: () => React.ReactNode;
    folder?: string;
    owner?: ConversationAddress;
    name?: string;
    /** Its own turn runs, or the person's messages wait in it. */
    running?: boolean;
    /** What the page's host does beside the fixture's. */
    host?: Partial<ConversationHost>;
    /** On a compact page. */
    compact?: boolean;
  } = {},
) {
  await act(async () =>
    root.render(
      <WindowFrameContext.Provider
        value={more.compact ? ({ compact: true, inSight: true } as never) : null}
      >
        <ConversationHostContext.Provider value={conversationHost(more.host ?? {})}>
          <AgentConversationView
            label="Conversation"
            folder={more.folder}
            transcript={{
              entries,
              name: more.name ?? "Claude",
              owner: more.owner ?? { kind: "matter" },
              onOpenLink: ignore,
              onOpenAttachment: ignore,
              ...(more.active ? { active: more.active } : {}),
              ...(more.requests ? { requests: more.requests } : {}),
            }}
            composer={{
              conversation: "c",
              draft: EMPTY_DRAFT,
              onDraftChange: ignore,
              onSend: async () => {},
              running: more.running ?? true,
              onStop: async () => {},
              availability: { kind: "ready" },
            }}
            {...(more.aside ? { aside: more.aside } : {})}
          />
        </ConversationHostContext.Provider>
      </WindowFrameContext.Provider>,
    ),
  );
}

const visible = (element: Element) => !element.closest('[aria-hidden="true"], [inert]');
const strip = () =>
  [...container.querySelectorAll('section[aria-label="Subagents"]')].find(visible);
const log = () => [...container.querySelectorAll<HTMLElement>('[role="log"]')].find(visible);
const view = (name: string) => container.querySelector(`section[aria-label="Subagent: ${name}"]`);
const button = (where: Element | null | undefined, text: string) => {
  const found = [...(where?.querySelectorAll("button") ?? [])]
    .filter(visible)
    .find((each) => each.textContent?.includes(text) || each.getAttribute("aria-label") === text);
  if (!found) throw new Error(`No button with ${text}`);
  return found;
};
/** A subagent's row as it reads, by its name: its button, and in the strip
 * the machine and time beside it. */
const rowOf = (where: Element | null | undefined, name: string) => {
  const found = button(where, `Open ${name}`).closest("[data-entry]");
  if (!found) throw new Error(`No row of ${name}`);
  return found;
};
/** What a subagent's row's sign says to whoever can't see its dot. */
const sign = (where: Element | null | undefined, name: string) =>
  button(where, `Open ${name}`).querySelector('[role="img"]')?.getAttribute("aria-label");
const press = async (where: Element | null | undefined, text: string) => {
  await act(async () => button(where, text).click());
};
/** The strip's line or head, which opens and folds its list. */
const head = () => {
  const found = strip()?.querySelector<HTMLButtonElement>("button[aria-expanded]");
  if (!found) throw new Error("No line");
  return found;
};
const toggle = () => act(async () => head().click());
const acting = (act: (owner: unknown, action: unknown) => Promise<unknown>) =>
  Object.defineProperty(window, "matterAgent", {
    configurable: true,
    value: { act, schedules: { list: async () => [], onChange: () => () => {} } },
  });

test("a subagent opens as a conversation, with its brief as a message, folded steps, then its report", async () => {
  const task = "Map every folder.\nKeep the source and test folders separate.";
  await show([
    asked,
    {
      ...call("a", {
        description: "Survey repo",
        state: "done",
        runs: { engine: "codex", model: "gpt-6" },
        endedAt: 20_000,
      }),
      input: JSON.stringify({ prompt: task }),
      at: 1000,
    },
    { ...step("s1", "a", "List folders", "completed"), toolKind: "execute" },
    { ...step("s2", "a", "Read readme", "completed"), toolKind: "read" },
    { kind: "reply", id: "report", at: 18_000, turn: "t", parent: "a", text: "All surveyed." },
  ]);
  const parent = log();
  const row = button(log(), "Open Survey repo");
  await act(async () => {
    row.focus();
    row.click();
  });
  const open = view("Survey repo");
  expect(open?.textContent).toContain("gpt-6");
  expect(open?.querySelector("header")?.textContent).toBe("Survey repo");
  expect(parent?.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(document.activeElement).toBe(button(open, "Back to Lead"));
  expect(open?.querySelector("textarea")).toBeNull();
  const briefMessage = open?.querySelector('section[aria-label="Message from Lead"]');
  expect(briefMessage?.textContent).toContain("Map every folder.");
  expect(briefMessage?.textContent).toContain(task.split("\n")[1]);
  expect(log()?.textContent).toContain("All surveyed.");
  expect(log()?.textContent).not.toContain("List folders");
  const fold = [...(open?.querySelectorAll("button[aria-expanded]") ?? [])].find((b) =>
    b.textContent?.includes("Worked for"),
  );
  expect(fold).toBeDefined();
  await act(async () => (fold as HTMLButtonElement).click());
  expect(button(open, "List folders")).toBeDefined();
  expect(button(open, "Read readme")).toBeDefined();
  expect(button(open, "Copy Survey repo's answer")).toBeDefined();
  await press(open, "Back to Lead");
  expect(log()).toBe(parent);
  expect(document.activeElement).toBe(row);
});

test.each([
  ["running", "Working 1m 5s", true],
  ["done", "Done in 5s", false],
  ["failed", "Failed", false],
  ["stopped", "Stopped", false],
] as const)(
  "a native subagent's bar reads its %s state and offers Stop only while working",
  async (state, words, canStop) => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const entry = call("a", {
      description: "Survey repo",
      state,
      startedAt: 35_000,
      ...(state !== "running" ? { endedAt: 40_000 } : {}),
      runs: { engine: "claude", model: "haiku", effort: "Low" },
    });
    await show([asked, entry]);
    await act(async () => button(log(), "Open Survey repo").focus());
    await press(log(), "Open Survey repo");
    const open = view("Survey repo");
    const bar = open?.querySelector('[aria-label="Subagent controls"]');
    expect(bar?.textContent).toContain("haikuLow");
    expect(bar?.textContent).toContain(words);
    expect(bar?.textContent).toContain("Runs on its own");
    expect(
      [...(bar?.querySelectorAll("button") ?? [])].some(
        (button) => button.getAttribute("aria-label") === "Stop Survey repo",
      ),
    ).toBe(canStop);
    expect(open?.querySelector("header")?.textContent).toBe("Survey repo");
    expect(open?.querySelector("textarea")).toBeNull();
    if (state === "running") {
      await act(async () => vi.advanceTimersByTime(2_000));
      expect(bar?.textContent).toContain("Working 1m 7s");
    }
    await press(strip(), "Back to Lead");
    expect(log()?.textContent).toContain("Survey it");
    expect(document.activeElement).toBe(button(log(), "Open Survey repo"));
  },
);

test("a side question keeps its place while a subagent occupies the conversation", async () => {
  await show([asked, call("a", { description: "Survey repo", state: "done" })], {
    aside: () => <aside aria-label="Side question">The side question</aside>,
  });
  const side = container.querySelector('aside[aria-label="Side question"]');
  await press(log(), "Open Survey repo");
  expect(container.querySelector('aside[aria-label="Side question"]')).toBe(side);
  expect(side?.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull();
});

test("a running view grows live and Stop targets that call, keeping a failure visible", async () => {
  const acts: unknown[] = [];
  acting(async (owner, action) => {
    acts.push({ owner, action });
    return { ok: false, problem: { message: "Still stopping; try Stop again." } };
  });
  const running = call("a", { description: "Survey repo", state: "running" });
  await show([asked, running]);
  await press(log(), "Open Survey repo");
  const first = log();
  if (!first) throw new Error("No subagent transcript");
  let height = 900;
  let top = 0;
  Object.defineProperties(first, {
    clientHeight: { configurable: true, value: 300 },
    scrollHeight: { configurable: true, get: () => height },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, height - 300));
      },
    },
  });
  await show([
    asked,
    running,
    { kind: "reply", id: "live", at: 3, turn: "t", parent: "a", text: "Reading folders." },
  ]);
  expect(log()).toBe(first);
  expect(log()?.textContent).toContain("Reading folders.");
  expect(top).toBe(600);
  height = 1200;
  await show([
    asked,
    running,
    {
      kind: "reply",
      id: "live",
      at: 3,
      turn: "t",
      parent: "a",
      text: "Reading folders. More arrived.",
    },
  ]);
  expect(log()).toBe(first);
  expect(top).toBe(900);

  await press(
    view("Survey repo")?.querySelector('[aria-label="Subagent controls"]'),
    "Stop Survey repo",
  );
  expect(acts).toEqual([{ owner: { kind: "matter" }, action: { op: "stop-subagent", call: "a" } }]);
  expect(view("Survey repo")?.querySelector('[role="alert"]')?.textContent).toBe(
    "Still stopping; try Stop again.",
  );
});

test("a row's stop is busy until its result, and failed Stop can be pressed again", async () => {
  const acts: unknown[] = [];
  let answer: (value: unknown) => void = ignore;
  acting(async (_owner, action) => {
    acts.push(action);
    return new Promise((resolve) => {
      answer = resolve;
    });
  });
  await show([asked, call("a", { description: "Survey repo", state: "running" })]);
  await toggle();
  await press(strip(), "Stop Survey repo");
  expect(button(strip(), "Stop Survey repo").disabled).toBe(true);
  expect(rowOf(strip(), "Survey repo").textContent).toContain("Stopping");
  await act(async () => answer({ ok: false, problem: { message: "Try Stop again." } }));
  expect(strip()?.querySelector('[role="alert"]')?.textContent).toBe("Try Stop again.");
  expect(button(strip(), "Stop Survey repo").disabled).toBe(false);
  expect(acts).toEqual([{ op: "stop-subagent", call: "a" }]);
});

test("a helper whose question waits for the person after its turn ended is listed and counted as waiting, never finished", async () => {
  const done = (id: string, description: string) =>
    call(id, { helper: id.repeat(32), description, state: "done", endedAt: Date.now() });
  await show([asked, done("a", "Ask colour"), done("b", "Delegate")], {
    requests: [
      {
        owner: { kind: "helper", parent: { kind: "matter" }, helper: "a".repeat(32) },
        helper: { call: "a", name: "Ask colour" },
        kind: "question",
        question: {
          id: "q",
          askedAt: 1,
          fields: [{ key: "colour", kind: "text", title: "Red or Yellow?", required: true }],
        },
      },
    ],
  });
  expect(head().textContent).toBe("Ask colour asks you");
  await toggle();
  expect(button(strip(), "1 finished")).toBeDefined();
  // Alone, it is the head, with the ended folded: no list under it.
  expect(strip()?.querySelector('section[aria-label="Subagent list"]')).toBeNull();
  expect(strip()?.querySelectorAll("[data-now]")).toHaveLength(1);
  expect(strip()?.textContent).not.toContain("asks you");
  // Said by its sign.
  expect(sign(strip(), "Ask colour")).toBe("Awaiting input");
  expect(sign(log(), "Ask colour")).toBe("Awaiting input");
  expect(rowOf(log(), "Ask colour").textContent).not.toContain("Awaiting input");
});

test("a helper stopped and given work again can be stopped again", async () => {
  acting(async () => ({ ok: true }));
  const running = call("a", { description: "Survey repo", state: "running" });
  await show([asked, running]);
  await press(log(), "Stop Survey repo");
  expect(rowOf(log(), "Survey repo").textContent).toContain("Stopping");
  await show([asked, call("a", { description: "Survey repo", state: "stopped" })]);
  // More work: the same row works again.
  await show([asked, running]);
  expect(button(log(), "Stop Survey repo").disabled).toBe(false);
  expect(rowOf(log(), "Survey repo").textContent).not.toContain("Stopping");
});

test("a cold journal lists and opens a finished subagent, without a live session", async () => {
  const file = memoryFile();
  const records: Entry[] = [
    { kind: "user", id: "m", at: 1, text: "Survey it", delivery: { state: "accepted", turn: "t" } },
    {
      kind: "tool",
      id: "a",
      at: 2,
      turn: "t",
      title: "Task",
      status: "completed",
      engine: "claude",
      input: '{"prompt":"Find the entry point"}',
      subagent: { description: "Survey repo", state: "done", endedAt: 12_000 },
    },
    {
      kind: "tool",
      id: "child",
      at: 3,
      turn: "t",
      title: "Read index.ts",
      toolKind: "read",
      status: "completed",
      engine: "codex",
      parent: "a",
    },
    {
      kind: "agent",
      id: "last",
      at: 4,
      turn: "t",
      text: "The entry point is index.ts.",
      engine: "codex",
      parent: "a",
    },
  ];
  const saved = await Effect.runPromise(Transcript.open(file.value));
  for (const entry of records) await Effect.runPromise(saved.put(entry));
  const cold = await Effect.runPromise(Transcript.open(file.value));
  await show(cold.list().map(publicEntry));
  await press(log(), "Open Survey repo");
  expect(log()?.textContent).toContain("The entry point is index.ts.");
  expect(
    view("Survey repo")?.querySelector('section[aria-label="Message from Lead"]')?.textContent,
  ).toContain("Find the entry point");
});

const panel = () =>
  [...container.querySelectorAll('section[aria-label="Waiting for your answer"]')].find(visible);

test("a subagent's approval waits in the one panel over the box, oldest first, named for the subagent that asks", async () => {
  const entries = [
    asked,
    { ...call("a", { description: "Survey the repo", state: "running" }), agent: claude },
    { ...call("b", { description: "Read the lockfile", state: "running" }), agent: claude },
    step("s1", "a", "Run the tests", "pending"),
    step("s2", "b", "Show the commit", "pending"),
  ];
  await show(entries, {
    active: working,
    requests: [approval("q1", "s1", "pnpm test"), approval("q2", "s2", "git show")],
  });
  expect(panel()?.textContent).toContain("Survey the repo");
  expect(panel()?.textContent).toContain("pnpm test");
  expect(panel()?.textContent).not.toContain("git show");
  expect(panel()?.textContent).toContain("1 of 2");
  // The strip and the rows say who waits; what each asks is the panel's alone to say.
  expect(strip()?.textContent).toContain("2 ask you");
  expect(strip()?.textContent).not.toContain("pnpm");
  for (const name of ["Survey the repo", "Read the lockfile"]) {
    expect(sign(log(), name)).toBe("Pending approval");
    expect(rowOf(log(), name).textContent).not.toContain("Pending approval");
    expect(rowOf(log(), name).textContent).not.toContain("pnpm");
  }
  // The agent waits on the person while its subagent does: the card says so, not its line.
  expect(log()?.querySelector('section[aria-label="Claude"]')?.textContent).not.toContain(
    "Pending approval",
  );

  await show(entries, { active: working, requests: [approval("q2", "s2", "git show")] });
  expect(panel()?.textContent).toContain("Read the lockfile");
  expect(panel()?.textContent).toContain("git show");
  expect(panel()?.textContent).not.toContain("1 of");
});

test("the agent's own approval waits in the same panel, its card the one ask: its step and its line don't say it again", async () => {
  await show([asked, { ...step("own", undefined, "Clear the build", "pending"), agent: claude }], {
    active: working,
    requests: [approval("q", "own", "rm -rf build")],
  });
  expect(panel()?.textContent).toContain("rm -rf build");
  expect(log()?.querySelector('section[aria-label="Waiting for your answer"]')).toBeNull();
  expect(strip()).toBeUndefined();
  expect(button(log(), "Clear the build").textContent).toBe("Clear the build");
  expect(log()?.querySelector('section[aria-label="Claude"]')?.textContent).not.toContain(
    "Pending approval",
  );
});

test("in a subagent's view, the panel is over its box, and its line says nothing more", async () => {
  await show(
    [
      asked,
      call("a", { description: "Survey repo", state: "running" }),
      step("s1", "a", "Run tests", "pending"),
    ],
    { requests: [approval("ap", "s1", "pnpm test")] },
  );
  await press(log(), "Open Survey repo");
  expect(panel()?.textContent).toContain("pnpm test");
  expect(panel()?.textContent).toContain("Survey repo");
  expect(log()?.textContent).not.toContain("Pending approval");
  expect(log()?.textContent).not.toContain("Thinking");
  expect(strip()?.querySelector('section[aria-label="Subagent list"]')).toBeNull();
  await press(view("Survey repo"), "Back to Lead");
  expect(strip()?.textContent).toContain("Survey repo asks you");
  expect(strip()?.textContent).not.toContain("at work");
});

test("Find on the page selects the open subagent, then its parent after Back", async () => {
  await show([asked, call("a", { description: "Survey repo", state: "done" })]);
  const parent = log()?.closest("section");
  await press(log(), "Open Survey repo");
  expect(findOwner(document.body)).toBe(view("Survey repo"));
  await press(view("Survey repo"), "Back to Lead");
  expect(findOwner(document.body)).toBe(parent?.closest(".conversation"));
});

test("Stop stays busy until the journal records that the opened subagent stopped", async () => {
  const acts: unknown[] = [];
  acting(async (_owner, action) => {
    acts.push(action);
    return { ok: true };
  });
  const running = call("a", { description: "Survey repo", state: "running" });
  await show([asked, running]);
  await press(log(), "Open Survey repo");
  await press(
    view("Survey repo")?.querySelector('[aria-label="Subagent controls"]'),
    "Stop Survey repo",
  );
  const stop = button(
    view("Survey repo")?.querySelector('[aria-label="Subagent controls"]'),
    "Stop Survey repo",
  );
  expect(stop.textContent).toBe("Stopping");
  expect(stop.disabled).toBe(true);
  expect(acts).toEqual([{ op: "stop-subagent", call: "a" }]);
  await show([
    asked,
    {
      ...running,
      status: "completed",
      subagent: { description: "Survey repo", state: "stopped", endedAt: Date.now() },
    },
  ]);
  expect(view("Survey repo")?.textContent).toContain("Stopped");
  expect(
    [...(view("Survey repo")?.querySelectorAll("button") ?? [])].some(
      (b) => b.getAttribute("aria-label") === "Stop Survey repo",
    ),
  ).toBe(false);
  // Back in its parent, the strip stays as its one folded line, which counts it as stopped.
  await press(view("Survey repo"), "Back to Lead");
  expect(strip()?.textContent).toBe("Subagents · 1 stopped");
  expect(button(strip(), "Subagents").getAttribute("aria-expanded")).toBe("false");
});

test.each(["button", "Escape", "mouse"])(
  "a nested helper's %s returns to the helper below, keeping its scroll and focus",
  async (how) => {
    await show([
      asked,
      call("parent", { description: "Survey repo", state: "running" }),
      call("child", { description: "Read lockfile", state: "done" }, "parent"),
    ]);
    await press(log(), "Open Survey repo");
    const parent = log();
    if (!parent) throw new Error("No helper conversation");
    Object.defineProperties(parent, {
      scrollHeight: { configurable: true, value: 2400 },
      clientHeight: { configurable: true, value: 400 },
    });
    await act(async () => {
      parent.scrollTop = 325;
      parent.dispatchEvent(new WheelEvent("wheel", { deltaY: -50, bubbles: true }));
      parent.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    const row = button(log(), "Open Read lockfile");
    await act(async () => {
      row.focus();
      row.click();
    });
    const child = view("Read lockfile");
    expect(button(child, "Back to Survey repo")).toBeDefined();
    expect(findOwner(document.body)).toBe(child);
    await act(async () => {
      if (how === "button") button(child, "Back to Survey repo").click();
      else if (how === "Escape")
        button(child, "Back to Survey repo").dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      else
        child?.dispatchEvent(
          new MouseEvent("auxclick", { button: 3, bubbles: true, cancelable: true }),
        );
    });
    expect(log()).toBe(parent);
    expect(parent.scrollTop).toBe(325);
    expect(document.activeElement).toBe(row);
    expect(button(view("Survey repo"), "Back to Lead")).toBeDefined();
    await press(view("Survey repo"), "Back to Lead");
    expect(view("Survey repo")).toBeNull();
  },
);

test("starting the conversation over closes a removed helper and returns focus to the composer", async () => {
  await show([asked, call("a", { description: "Survey repo", state: "done" })]);
  const row = button(log(), "Open Survey repo");
  await act(async () => {
    row.focus();
    row.click();
  });
  await show([]);
  expect(view("Survey repo")).toBeNull();
  expect(document.activeElement).toBe(container.querySelector("textarea"));
});

test("a helper's question over its parent's box names the helper, and a view keeps who answered with the answer", async () => {
  const subagent = call("a", {
    description: "Survey repo",
    state: "running",
    runs: { engine: "codex" },
  });
  await show([asked, subagent], {
    active: working,
    requests: [
      {
        owner: { kind: "helper", parent: { kind: "matter" }, helper: "c".repeat(32) },
        helper: { call: "a", name: "Survey repo" },
        kind: "question",
        question: {
          id: "q",
          askedAt: 1,
          fields: [{ key: "target", kind: "text", title: "Which target?", required: true }],
        },
      },
    ],
  });
  expect(container.querySelector('[aria-label="Waiting for your answer"]')?.textContent).toContain(
    "Survey repo",
  );
  const answer: Entry = {
    kind: "asked",
    id: "answer",
    at: 2,
    askedAt: 1,
    turn: "t",
    parent: "a",
    engine: "codex",
    answeredBy: "claude",
    reply: { kind: "answered", answers: [{ question: "Which target?", chose: [], said: "Linux" }] },
  };
  await show([asked, subagent, publicEntry(answer)]);
  expect(container.querySelector('[aria-label="Waiting for your answer"]')).toBeNull();
  await press(log(), "Open Survey repo");
  expect(view("Survey repo")?.textContent).toContain("Which target?");
  expect(view("Survey repo")?.textContent).toContain("Answered by Claude: Linux");
  expect(view("Survey repo")?.textContent).toContain("Codex · Survey repo asked");
});

test("a helper whose engine asks about the helper's own call, as Codex's MCP servers do, waits for the person too", async () => {
  const entries = [
    asked,
    { ...call("a", { description: "Survey the repo", state: "running" }), agent: claude },
    { ...call("b", { description: "Read the lockfile", state: "running" }), agent: claude },
  ];
  await show(entries, { active: working, requests: [approval("q1", "b", "Use node_repl")] });
  await toggle();
  for (const where of [log(), strip()]) {
    expect(sign(where, "Read the lockfile")).toBe("Pending approval");
    expect(sign(where, "Survey the repo")).not.toBe("Pending approval");
  }
  // Its card over the box names the helper that asks.
  expect(
    container.querySelector('[aria-label="Waiting for your answer"]')?.textContent ?? "",
  ).toContain("Read the lockfile");
});

test("a helper's own helper opens from its row in the helper's view, as a helper, with the way back", async () => {
  await show(
    [
      asked,
      {
        ...call("a", {
          helper: "e".repeat(32),
          description: "Run the tests",
          state: "running",
          runs: { engine: "opencode" },
        }),
        agent: claude,
      },
    ],
    { owner: { kind: "helper", parent: { kind: "matter" }, helper: "d".repeat(32) } },
  );
  await press(log(), "Open Run the tests");
  const helper = container.querySelector('section[aria-label="Helper: Run the tests"]');
  expect(helper).not.toBeNull();
  expect(view("Run the tests")).toBeNull();
  expect(button(helper, "Back to Claude").textContent).toBe("Back to Claude");
});

test("a helper's row a fork copied reads as it ended and opens nothing: its conversation stays its parent's", async () => {
  await show([
    asked,
    call("a", {
      description: "Copied helper",
      state: "stopped",
      runs: { engine: "codex", access: "Read only" },
    }),
  ]);
  const row = container.querySelector<HTMLButtonElement>('button[aria-label="Open Copied helper"]');
  expect(row?.disabled).toBe(true);
  expect(row?.closest("[data-entry]")?.textContent).toContain("Stopped");
});

test("an ask two levels down names who started its asker over the tree's box, and waits over the helper's own view too, its list saying so", async () => {
  const first = "d".repeat(32);
  const second = "e".repeat(32);
  // Matter serves the first helper's conversation: the helper it started.
  (window as { matterAgent?: unknown }).matterAgent = agentBridge({
    conversation: {
      ...noConversation,
      snapshot: async (to) =>
        to.kind === "helper" && to.helper === first
          ? {
              ok: true,
              address: to,
              snapshot: {
                seq: 1,
                feed: "f",
                last: 0,
                older: {},
                state: {
                  engine: "codex",
                  connection: "ready",
                  running: true,
                  settled: false,
                  options: [],
                  waiting: [],
                },
                entries: [
                  asked,
                  {
                    ...call("b", {
                      helper: second,
                      description: "Write note file",
                      state: "running",
                      runs: { engine: "pi" },
                    }),
                    agent: claude,
                  },
                ],
              },
              asks: { approvals: [], questions: [] },
            }
          : { ok: false, problem: { message: "Not here" } },
      request: async () => ({ ok: true }),
      news: () => () => {},
    },
  });
  // The grandchild's approval, as the tree's conversation holds it: under the
  // row of the helper it sits under there.
  const write: ConversationRequest = {
    owner: { kind: "helper", parent: { kind: "matter" }, helper: second },
    helper: { call: "a", name: "Write note file" },
    kind: "approval",
    approval: {
      id: "w",
      askedAt: 1,
      title: "write",
      toolKind: "edit",
      input: JSON.stringify({ path: "/tmp/look8/note.txt", content: "note" }),
      diffs: [{ path: "/tmp/look8/note.txt", before: null, after: "note" }],
      options: [
        { id: "y", name: "Allow", kind: "allow_once" },
        { id: "n", name: "Decline", kind: "reject_once" },
      ],
    },
  };
  try {
    await show(
      [
        asked,
        {
          ...call("a", {
            helper: first,
            description: "Delegate a note",
            state: "running",
            runs: { engine: "codex" },
          }),
          agent: claude,
        },
      ],
      { requests: [write] },
    );
    // Over the tree's box: who asks, and who started it, which the list shows.
    expect(panel()?.textContent).toContain("Write note file, started by Delegate a note");
    await toggle();
    expect(sign(strip(), "Delegate a note")).toBe("Pending approval");
    await press(log(), "Open Delegate a note");
    const outer = container.querySelector('section[aria-label="Helper: Delegate a note"]');
    await vi.waitFor(() => button(outer, "Open Write note file"));
    // Over the helper's own box: the same ask, named by its row there.
    const over = outer?.querySelector('section[aria-label="Waiting for your answer"]');
    expect(over?.textContent).toContain("Write note file");
    expect(over?.textContent).not.toContain("started by");
    expect(over?.textContent).toContain("note.txt");
    // Its own list says the helper it started waits, in its head and on its row.
    const list = outer?.querySelector('section[aria-label="Subagents"]');
    expect(list?.textContent).toContain("Write note file asks you");
    await act(async () => list?.querySelector<HTMLButtonElement>("button[aria-expanded]")?.click());
    expect(sign(list, "Write note file")).toBe("Pending approval");
  } finally {
    forgetConversations();
  }
});

test("a helper's row on another computer opens there, or says in its place why it can't: no reach to it, or the page's own reason", async () => {
  const TREE = "c".repeat(32);
  const STUDIO = "00000000-0000-4000-8000-0000000000aa";
  const DEVICE = "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f";
  const far = () =>
    call("sa1", {
      helper: { helper: TREE, on: { id: STUDIO, name: "studio", device: DEVICE } },
      description: "Fix the build",
      runs: { engine: "codex" },
      state: "running",
    });
  const said = () =>
    container.querySelector('section[aria-label="Helper: Fix the build"] [role="status"]')
      ?.textContent;
  // A page that draws for one computer alone.
  await show([asked, far()]);
  await act(async () => button(log(), "Open Fix the build, on studio").click());
  expect(said()).toBe("This page doesn't reach studio, so what is there can't open here.");
  const asks: unknown[] = [];
  const host = {
    onComputer: (computer: string, name: string) => {
      asks.push([computer, name]);
      return {
        cannot: `${name} runs another version of Matter: once both run the same one, this opens here.`,
      };
    },
  };
  // The page's own reason, as it says it.
  await act(async () => root.render(null));
  await show([asked, far()], { host });
  await act(async () => button(log(), "Open Fix the build, on studio").click());
  expect(asks).toEqual([[STUDIO, "studio"]]);
  expect(said()).toBe(
    "studio runs another version of Matter: once both run the same one, this opens here.",
  );
});
