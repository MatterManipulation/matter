import { readFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { askInFront, forgetAsksInFront } from "../src/ui/conversation/ask-in-front.ts";
// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { approvalOf as opencodeApproval } from "../src/agent/drivers/opencode-requests.ts";
import { publicEntry } from "../src/agent/public-agent.ts";
import { type Entry, Transcript } from "../src/home/transcript.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { clockText } from "../src/sdk/clock.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { findOwner, runFind } from "../src/ui/conversation/find-owner.ts";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { readSideShare } from "../src/ui/conversation/SideDivider.tsx";
import type { ConversationActivity } from "../src/ui/conversation/Transcript.tsx";
import type { ConversationRequest } from "../src/ui/conversation/types.ts";
import { WindowFrameContext } from "../src/ui/frame.tsx";
import { agentBridge, conversationHost, noConversation } from "./bridge-fixture.ts";
import { searchFor } from "./find-highlight-fixture.ts";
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

test("once every subagent has finished the strip stays as its one folded line, a failure named, and opens the finished; the transcript keeps them", async () => {
  await show([
    asked,
    call("done", { description: "Count tests", state: "done", endedAt: 2_000 }),
    call("failed", { description: "Read missing file", state: "failed", endedAt: 3_000 }),
  ]);
  expect(strip()?.textContent).toBe("Read missing file failed");
  expect(head().getAttribute("aria-expanded")).toBe("false");
  expect(strip()?.querySelector('section[aria-label="Subagent list"]')).toBeNull();
  await toggle();
  await toggle();
  expect(strip()?.textContent).toBe("Subagents · 1 finished · 1 failed");
  await toggle();
  const list = strip()?.querySelector('section[aria-label="Subagent list"]');
  expect(
    [...(list?.querySelectorAll('button[aria-label^="Open "]') ?? [])].map((row) =>
      row.getAttribute("aria-label"),
    ),
  ).toEqual(["Open Read missing file", "Open Count tests"]);
  // A failed row says so in words, not only by its dot.
  expect(rowOf(list, "Read missing file").textContent).toContain("Failed");
  expect(button(log(), "Open Count tests")).toBeDefined();
  expect(rowOf(log(), "Read missing file").textContent).toContain("Failed");
});

test("a conversation that never had a subagent shows no strip", async () => {
  await show([asked, step("own", undefined, "Read lockfile", "completed")]);
  expect(strip()).toBeUndefined();
});

test.each([
  {
    name: "a finished report",
    state: "done" as const,
    output: "## Found **three** *missing* [tests](https://example.com).\nThe rest of the report.",
    expected: "Found three missing tests.",
  },
  {
    name: "a report whose first line leads into a table",
    state: "done" as const,
    output: "Done:\n\n| Letter | Count |\n| --- | --- |\n| a | 44 |",
    expected: "Done",
    absent: "Done:",
  },
  {
    name: "a finished child's reply",
    state: "done" as const,
    records: [
      {
        kind: "reply" as const,
        id: "report",
        at: 4,
        turn: "t",
        parent: "helper",
        text: "**All checks passed.**\nThe rest of the report.",
        final: true as const,
      },
    ],
    expected: "All checks passed.",
  },
  {
    name: "a failed call",
    state: "failed" as const,
    output: JSON.stringify({
      ok: false,
      code: "ENGINE_SIGNED_OUT",
      message: "Sign in to Codex in Settings.",
    }),
    expected: "Sign in to Codex in Settings.",
  },
  {
    name: "a failed report after the start acknowledgment",
    state: "failed" as const,
    output: "Subagent 123 on Codex started.",
    records: [
      {
        kind: "message" as const,
        id: "failure",
        at: 4,
        from: { kind: "matter" as const },
        text: "The subagent failed",
        report: "helper",
        data: JSON.stringify({
          ok: false,
          code: "SUBAGENT_CHOICE_REFUSED",
          message: "Choose a model Codex offers.",
        }),
        delivery: { state: "accepted" as const, turn: "t" },
      },
    ],
    expected: "Choose a model Codex offers.",
  },
  {
    name: "a running helper's activity",
    state: "running" as const,
    summary: "Reading the fixtures",
    expected: "Reading the fixtures",
  },
  {
    name: "a running helper's latest step",
    state: "running" as const,
    records: [
      step("old", "helper", "Read the guide", "completed"),
      step("latest", "helper", "Count the fixtures", "in_progress"),
    ],
    expected: "Count the fixtures",
  },
])("$name reads under its title in the parent and the list", async (example) => {
  await show([
    asked,
    {
      ...call("helper", {
        description: "Survey repo",
        state: example.state,
        ...("summary" in example ? { summary: example.summary } : {}),
      }),
      ...("output" in example ? { output: example.output } : {}),
    },
    ...(example.records ?? []),
  ]);
  const assertPreview = (where: Element | null | undefined) => {
    const row = button(where, "Open Survey repo");
    expect(row.textContent).toContain(`Survey repo${example.expected}`);
    expect(row.textContent).not.toContain("The rest of the report");
    expect(row.textContent).not.toContain("**");
    if ("absent" in example) expect(row.textContent).not.toContain(example.absent);
    expect(row.textContent).not.toContain("Subagent 123 on Codex started.");
  };
  assertPreview(log());
  await toggle();
  assertPreview(strip());
});

test("the list puts running first, folds finished, then shows six and twelve more", async () => {
  const finished = Array.from({ length: 20 }, (_, i) => ({
    ...call(`done${i}`, {
      description: `Finished task ${i}`,
      state: i === 19 ? ("failed" as const) : ("done" as const),
      endedAt: 100_000 + i * 1000,
    }),
    at: 1_000,
  }));
  await show([
    asked,
    ...finished,
    call("live", { description: "Still reading", state: "running" }),
  ]);
  // A failure the line named is among the ended, which open with the list.
  await toggle();
  const list = () => strip()?.querySelector('section[aria-label="Subagent list"]');
  // The one at work alone is the head, over the list.
  expect(button(strip(), "Still reading")).toBeDefined();
  expect(list()?.querySelector('button[aria-label="Open Still reading"]')).toBeNull();
  expect(button(strip(), "Ended subagents").getAttribute("aria-expanded")).toBe("true");
  // The foot counts the ended apart, folded too.
  await press(strip(), "Ended subagents");
  expect(strip()?.textContent).toContain("19 finished · 1 failed");
  // With the ended folded, the list holds nothing, and isn't drawn.
  expect(list()).toBeNull();
  await press(strip(), "Ended subagents");
  const rows = () => [...(list()?.querySelectorAll('button[aria-label^="Open "]') ?? [])];
  expect(rows().map((row) => row.getAttribute("aria-label"))).toEqual(
    [19, 18, 17, 16, 15, 14].map((i) => `Open Finished task ${i}`),
  );
  await press(list(), "Show 12 more");
  expect(rows()).toHaveLength(18);
  await press(list(), "Show 2 more");
  expect(rows()).toHaveLength(20);
});

test("the strip stays folded while one works until the person opens it, a row each, and their fold holds", async () => {
  const entries: AgentEntry[] = [
    asked,
    call("a", { description: "Survey repo", state: "running" }),
    step("s", "a", "Read lockfile", "in_progress"),
  ];
  await show(entries);
  expect(head().getAttribute("aria-expanded")).toBe("false");
  expect(strip()?.querySelector('section[aria-label="Subagent list"]')).toBeNull();
  await toggle();
  expect(rowOf(strip(), "Survey repo").textContent).toContain("Survey repoRead lockfile");
  expect(strip()?.textContent).not.toContain("Survey repo: Read lockfile");
  // A second helper starting leaves the person's fold as it is.
  await show([...entries, call("b", { description: "Count tests", state: "running" })]);
  expect(head().textContent).toBe("2 at work");
  expect(head().getAttribute("aria-expanded")).toBe("true");
  await toggle();
  await show(entries);
  expect(head().getAttribute("aria-expanded")).toBe("false");
});

test("a row's line is the conversation's working line: Starting before a step, the step in hand, a command as one line, Thinking between steps", async () => {
  const script = 'for f in /tmp/look8/*; do\n  wc -l < "$f"\ndone';
  await show([
    asked,
    call("a", { description: "Survey repo", state: "running" }),
    call("b", { description: "Count lines", state: "running" }),
    { ...step("sb", "b", script, "in_progress"), toolKind: "execute", input: script },
    call("c", { description: "Read notes", state: "running" }),
    step("sc", "c", "Read notes.md", "completed"),
  ]);
  await toggle();
  const line = (name: string) => button(strip(), `Open ${name}`).textContent;
  expect(line("Survey repo")).toContain("Survey repoStarting");
  expect(line("Count lines")).toContain("Count linesRunning for f in /tmp/look8/*; do …");
  expect(line("Read notes")).toContain("Read notesThinking");
});

test("a row's line keeps a step still in hand when a newer one has ended beside it", async () => {
  await show([
    asked,
    call("a", { description: "Parallel helper", state: "running" }),
    { ...step("s1", "a", "pnpm build", "in_progress"), toolKind: "execute", input: "pnpm build" },
    step("s2", "a", "Read notes.md", "completed"),
  ]);
  await toggle();
  expect(rowOf(strip(), "Parallel helper").textContent).toContain(
    "Parallel helperRunning pnpm build",
  );
});

test("in the open strip the one that waits for the person comes first, said by its sign, each row one line with its time", async () => {
  await show(
    [
      asked,
      call("a", { description: "Survey repo", state: "running" }),
      call("b", { description: "Count tests", state: "running" }),
    ],
    { requests: [approval("q", "bb", "git status")] },
  );
  await show(
    [
      asked,
      call("a", { description: "Survey repo", state: "running" }),
      call("b", { description: "Count tests", state: "running" }),
      step("bb", "b", "Run git status", "pending"),
    ],
    { requests: [approval("q", "bb", "git status")] },
  );
  await toggle();
  const list = strip()?.querySelector('section[aria-label="Subagent list"]');
  const rows = [...(list?.querySelectorAll('button[aria-label^="Open "]') ?? [])];
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
    "Open Count tests",
    "Open Survey repo",
  ]);
  expect(rowOf(list, "Count tests").textContent).not.toContain("Pending approval");
  expect(rowOf(list, "Count tests").textContent).toMatch(/^Count tests.*\d+m \d+s$/);
  expect(sign(list, "Count tests")).toBe("Pending approval");
});

/** The pointer moved onto an element, as a mouse does. */
const pointAt = (element: Element) =>
  act(async () => {
    element.dispatchEvent(
      new MouseEvent("pointerover", { bubbles: true, relatedTarget: document.body }),
    );
    element.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
  });

test("under the pointer a row in the strip shows its card: its name whole, what it runs on (a mode waiting for its turn's end as the box says it, its worktree's branch), its state and time", async () => {
  await show([
    asked,
    {
      ...call("a", {
        helper: "d".repeat(32),
        description: "Measure what each engine loads of Matter's tools on every platform",
        state: "running",
        runs: {
          engine: "pi",
          model: "qwen3.8-27b",
          effort: "Medium",
          access: "Works on its own",
          next: "Plan",
          copy: "code/row-icons",
        },
      }),
      agent: claude,
    },
  ]);
  await toggle();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const row = button(
    strip(),
    "Open Measure what each engine loads of Matter's tools on every platform",
  );
  await pointAt(row);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  await act(async () => vi.advanceTimersByTime(250));
  const card = document.querySelector('[role="tooltip"]');
  expect(card?.textContent).toMatch(
    /^Measure what each engine loads of Matter's tools on every platformqwen3\.8-27b · Medium · Works on its own · Plan from its next turn · code\/row-iconsRunning\d+m \d+s$/,
  );
  // The card is what a screen reader hears after the row's name.
  expect(row.getAttribute("aria-describedby")).toBe(card?.id);
});

test("a subagent is counted before the engine reports that it started", async () => {
  await show([
    asked,
    {
      kind: "tool",
      id: "early",
      at: 1,
      turn: "t",
      title: "Read lockfile",
      toolKind: "think",
      status: "in_progress",
    },
  ]);
  await toggle();
  await press(strip(), "Open Read lockfile");
  expect(view("Read lockfile")).not.toBeNull();
});

test("subagents started together are a row each, with state and recorded duration, and no header counting them", async () => {
  await show([
    asked,
    call("a", { description: "Survey repo", state: "running", runs: { engine: "claude" } }),
    { ...call("b", { description: "Read lockfile", state: "done", endedAt: 62_000 }), at: 1_000 },
  ]);
  expect(log()?.textContent).not.toContain("2 subagents");
  expect(
    button(log(), "Open Survey repo").querySelector('[role="img"][aria-label="Running"]'),
  ).not.toBeNull();
  expect(rowOf(log(), "Read lockfile").textContent).toContain("1m 1s");
  expect(button(log(), "Stop Survey repo")).toBeDefined();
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

test("a subagent's view names its model as the picker does", async () => {
  const entries = [
    asked,
    call("a", {
      description: "Survey repo",
      state: "done",
      runs: { engine: "opencode", model: "opencode/deepseek-v4.1-flash-free" },
      endedAt: 20_000,
    }),
  ];
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider
        value={conversationHost({
          engineOptions: async () => ({
            options: [
              {
                id: "model",
                name: "Model",
                value: "default",
                values: [
                  { value: "opencode/deepseek-v4.1-flash-free", name: "DeepSeek V4.1 Flash Free" },
                ],
              },
            ],
          }),
        })}
      >
        <AgentConversationView
          label="Conversation"
          transcript={{
            entries,
            name: "OpenCode",
            owner: { kind: "matter" },
            onOpenLink: ignore,
            onOpenAttachment: ignore,
          }}
          composer={{
            conversation: "c",
            draft: EMPTY_DRAFT,
            onDraftChange: ignore,
            onSend: async () => {},
            running: false,
            onStop: async () => {},
            availability: { kind: "ready" },
          }}
        />
      </ConversationHostContext.Provider>,
    ),
  );
  await press(log(), "Open Survey repo");
  const bar = view("Survey repo")?.querySelector('[aria-label="Subagent controls"]');
  expect(bar?.textContent).toContain("DeepSeek V4.1 Flash Free");
  expect(bar?.textContent).not.toContain("opencode/");
});

test.each(["button", "Escape", "Escape after a press on its words", "mouse"])(
  "%s goes back to the parent's exact scroll position",
  async (how) => {
    await show([
      asked,
      call("a", { description: "Survey repo", state: "done" }),
      call("b", { description: "Read lockfile", state: "done" }),
    ]);
    const parent = log();
    if (!parent) throw new Error("No conversation");
    Object.defineProperties(parent, {
      scrollHeight: { configurable: true, value: 2400 },
      clientHeight: { configurable: true, value: 400 },
    });
    await act(async () => {
      parent.scrollTop = 325;
      parent.dispatchEvent(new WheelEvent("wheel", { deltaY: -50, bubbles: true }));
      parent.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    await press(log(), "Open Survey repo");
    const open = view("Survey repo");
    await act(async () => {
      if (how === "button") button(open, "Back to Lead").click();
      else if (how === "Escape")
        button(open, "Back to Lead").dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      else if (how === "Escape after a press on its words") {
        // Where a press on words leaves the focus: their nearest element that takes it.
        (document.activeElement as HTMLElement | null)?.blur();
        open?.querySelector("h2")?.closest<HTMLElement>("[tabindex]")?.focus();
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      } else
        open?.dispatchEvent(
          new MouseEvent("auxclick", { button: 3, bubbles: true, cancelable: true }),
        );
    });
    expect(log()).toBe(parent);
    expect(parent.scrollTop).toBe(325);
    expect(button(log(), "Open Survey repo")).toBeDefined();
  },
);

test("inside a subagent the list over its box is its own: its siblings stay in its parent's", async () => {
  await show([
    asked,
    call("a", { description: "Survey repo", state: "running" }),
    call("b", { description: "Read lockfile", state: "running" }),
  ]);
  await press(log(), "Open Survey repo");
  expect(strip()?.querySelector('section[aria-label="Subagent list"]')).toBeNull();
  expect(strip()?.textContent).not.toContain("Read lockfile");
  expect(button(strip(), "Back to Lead").textContent).toBe("Back to Lead");
  await press(view("Survey repo"), "Back to Lead");
  await toggle();
  expect(button(strip(), "Open Read lockfile")).toBeDefined();
});

test("a subagent's own subagent is the one row of the list in its view", async () => {
  await show([
    asked,
    call("a", { description: "Survey repo", state: "running" }),
    call("b", { description: "Read lockfile", state: "running" }),
    call("c", { description: "Count files", state: "running" }, "a"),
  ]);
  await press(log(), "Open Survey repo");
  await toggle();
  expect(button(strip(), "Open Count files")).toBeDefined();
  expect(strip()?.textContent).not.toContain("Read lockfile");
  expect(strip()?.textContent).not.toContain("Survey repo");
});

test("a subagent's list folds on its own: Back finds its parent's list as it was", async () => {
  await show([
    asked,
    call("a", { description: "Survey repo", state: "running" }),
    call("c", { description: "Count files", state: "running" }, "a"),
  ]);
  expect(head().textContent).toContain("2 at work");
  await toggle();
  await press(log(), "Open Survey repo");
  expect(head().textContent).toContain("Running · Count files");
  expect(head().getAttribute("aria-expanded")).toBe("false");
  await press(view("Survey repo"), "Back to Lead");
  expect(head().textContent).toBe("2 at work");
  expect(head().getAttribute("aria-expanded")).toBe("true");
});

test("the side panel's edge is dragged, moved by the arrows and reset by a double-click, and its width is kept", async () => {
  // jsdom has no pointer capture or layout; the frame is said to be 1000 wide.
  HTMLElement.prototype.setPointerCapture ??= () => {};
  localStorage.clear();
  const side = { aside: () => <aside aria-label="Side question">The side question</aside> };
  await show([asked], side);
  const frame = () => container.querySelector<HTMLElement>(".conversation-beside");
  // The edge as a person or screen reader meets it: a separator, by its name and value.
  const edge = () =>
    [...container.querySelectorAll<HTMLElement>('[aria-label="Resize the side panel"]')].find(
      (each) => each.matches("hr, [role=separator]"),
    );
  const share = () => edge()?.getAttribute("aria-valuenow");
  expect(share()).toBe("40");
  vi.spyOn(frame() as HTMLElement, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 0, y: 0, width: 1000, height: 600 }),
  );
  const pointer = (type: string, clientX: number) =>
    act(async () => {
      edge()?.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX }));
    });
  await pointer("pointerdown", 600);
  await pointer("pointermove", 500);
  await pointer("pointerup", 500);
  expect(share()).toBe("50");
  await pointer("pointerdown", 500);
  await pointer("pointermove", 950);
  await pointer("pointerup", 950);
  expect(share()).toBe("20");
  await act(async () => {
    edge()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  });
  expect(share()).toBe("22");
  expect(readSideShare()).toBeCloseTo(0.22);
  await show([asked]);
  expect(edge()).toBeUndefined();
  await show([asked], side);
  await act(async () => {
    edge()?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(share()).toBe("40");
  expect(readSideShare()).toBe(0.4);
});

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

test("a helper given more work counts its time from where its record says its work's time counts", async () => {
  const now = Date.now();
  await show([
    asked,
    call("a", { description: "Survey repo", state: "done", startedAt: now - 5_000, endedAt: now }),
  ]);
  expect(
    rowOf(log(), "Survey repo").querySelector(".conversation-subagent-state")?.textContent,
  ).toBe("5s");
});

test("a message one agent of a tree wrote another reads as a message bubble naming the sender, never an engine", async () => {
  const sent = publicEntry({
    kind: "matter",
    id: "m1",
    at: 1,
    text: "Peer says hi.",
    writer: { kind: "helper", description: "Peer" },
    engine: "claude",
    delivery: { state: "accepted", turn: "t" },
  } as Entry);
  await show([sent], { name: "Delegate" });
  const message = container.querySelector('section[aria-label="Message from Peer"]');
  expect(message?.textContent).toContain("Peer");
  expect(message?.textContent).toContain("Peer says hi.");
  expect(message?.textContent).not.toContain("Claude");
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

test("a subagent failure is marked in the list and says why in its conversation", async () => {
  await show([
    asked,
    call("a", {
      description: "Survey repo",
      state: "failed",
      summary: "The repository could not be read.",
    }),
  ]);
  expect(rowOf(log(), "Survey repo").textContent).toContain("Failed");
  await press(log(), "Open Survey repo");
  expect(log()?.textContent).toContain("The repository could not be read.");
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

test("the agent's thinking keeps its place before its reply, and its live status stays under the reply", async () => {
  vi.useFakeTimers({ now: 61_000 });
  const entries: AgentEntry[] = [
    asked,
    { kind: "start", id: "s", at: 1_000, turn: "t" },
    {
      kind: "thought",
      id: "th",
      at: 2,
      turn: "t",
      text: "Reading the lockfile\nChecking esbuild",
      agent: claude,
    },
    { kind: "reply", id: "r", at: 3, turn: "t", text: "Looking.", agent: claude },
  ];
  await show(entries, { active: working });
  expect(strip()).toBeUndefined();
  const answer = () => log()?.querySelector('section[aria-label="Claude"]');
  const text = () => answer()?.textContent ?? "";
  expect(text()).not.toContain("Checking esbuild");
  expect(button(answer(), "Thinking").getAttribute("aria-expanded")).toBe("false");
  await press(answer(), "Thinking");
  expect(text()).toContain("Checking esbuild");
  expect(text()).toContain("Working for 1m");
  // Thinking came before the reply; the working sign stays under the live words.
  expect(text().indexOf("Checking esbuild")).toBeLessThan(text().indexOf("Looking."));
  expect(text().indexOf("Working for")).toBeLessThan(text().indexOf("Looking."));
  expect(answer()?.querySelector('[role="status"][aria-label="Working"]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(2_000));
  expect(text()).toContain("Working for 1m 2s");
  await show([...entries, { kind: "turn", id: "t", at: 4, outcome: "completed" }]);
  expect(text()).not.toContain("Checking esbuild");
  expect(answer()?.querySelector('[role="status"][aria-label="Working"]')).toBeNull();
});

test("beside a running subagent's row, the agent's status shows only what the row doesn't say", async () => {
  const started: AgentEntry = { kind: "start", id: "s", at: Date.now(), turn: "t" };
  const running = {
    ...call("a", { description: "Survey the repo", state: "running" }),
    agent: claude,
  };
  const status = () =>
    log()
      ?.querySelector('section[aria-label="Claude"]')
      ?.querySelector('[role="status"][aria-label="Working"]');
  await show([asked, started, running], { active: working });
  expect(status()).toBeNull();
  await show(
    [
      asked,
      started,
      running,
      {
        kind: "thought",
        id: "th",
        at: Date.now(),
        turn: "t",
        text: "Weighing the two",
        agent: claude,
      },
    ],
    { active: working },
  );
  expect(status()).not.toBeNull();
  expect(log()?.textContent).not.toContain("Weighing the two");
  await press(log(), "Thinking");
  expect(log()?.textContent).toContain("Weighing the two");
  // Its subagent done, the agent goes on: the line says it works.
  await show(
    [
      asked,
      started,
      { ...call("a", { description: "Survey the repo", state: "done" }), agent: claude },
    ],
    { active: working },
  );
  expect(status()).not.toBeNull();
  // What waits on the person is the card over the box: the log doesn't say it again.
  await show([asked, started, running], {
    active: working,
    requests: [approval("ap", "own", "Run it")],
  });
  expect(log()?.textContent).not.toContain("Pending approval");
  expect(log()?.querySelectorAll('section[aria-label="Claude"]')).toHaveLength(1);
});

test("the agent's status shows at once, before it has said anything", async () => {
  await show([asked], { active: working });
  const answer = log()?.querySelector('section[aria-label="Claude"]');
  expect(answer?.querySelector('[role="status"][aria-label="Working"]')).not.toBeNull();
});

test("a working sign and its turn's line leave Matter's clock while the person asks for reduced motion, and take it again after", async () => {
  const listening = new Set<(tick: number) => void>();
  const changes = new Set<() => void>();
  const reduced = {
    matches: false,
    addEventListener: (_: string, listener: () => void) => changes.add(listener),
    removeEventListener: (_: string, listener: () => void) => changes.delete(listener),
  };
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => reduced });
  const asks = async (reduce: boolean) => {
    reduced.matches = reduce;
    await act(async () => {
      for (const change of [...changes]) change();
    });
  };
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider
        value={conversationHost({
          tick: (listener) => {
            listening.add(listener);
            return () => listening.delete(listener);
          },
        })}
      >
        <AgentConversationView
          label="Conversation"
          transcript={{
            entries: [asked],
            active: working,
            name: "Claude",
            owner: { kind: "matter" },
            onOpenLink: ignore,
            onOpenAttachment: ignore,
          }}
          composer={{
            conversation: "c",
            draft: EMPTY_DRAFT,
            onDraftChange: ignore,
            onSend: async () => {},
            running: true,
            onStop: async () => {},
            availability: { kind: "ready" },
          }}
        />
      </ConversationHostContext.Provider>,
    ),
  );
  // The working sign and the turn's line, whose words a light passes along.
  expect(listening.size).toBe(2);
  await asks(true);
  expect(listening.size).toBe(0);
  await asks(false);
  expect(listening.size).toBe(2);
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

test("a failed cross-engine run reads its recorded failure instead of its earlier start acknowledgment", async () => {
  const failed = {
    ...call("cross", { description: "Check model", state: "failed" }),
    output: "Subagent 123 on Codex started.",
  };
  await show([
    asked,
    failed,
    {
      kind: "message",
      id: "failure-report",
      at: 5,
      from: { kind: "matter" },
      text: "Codex subagent failed",
      report: "cross",
      data: JSON.stringify({
        ok: false,
        code: "SUBAGENT_CHOICE_REFUSED",
        message: "Codex has no model unavailable-model",
      }),
      delivery: { state: "accepted", turn: "t" },
    },
  ]);
  await press(log(), "Open Check model");
  expect(log()?.textContent).toContain("Codex has no model unavailable-model");
  expect(log()?.textContent).not.toContain("Subagent 123 on Codex started.");
});

test("the open list, Finished fold and paging survive opening a subagent and Back", async () => {
  const finished = Array.from({ length: 20 }, (_, i) => ({
    ...call(`done${i}`, { description: `Task ${i}`, state: "done", endedAt: 10_000 + i * 1000 }),
    at: 1000,
  }));
  await show([
    asked,
    ...finished,
    call("live", { description: "Still reading", state: "running" }),
  ]);
  await toggle();
  await press(strip(), "Ended subagents");
  await press(strip(), "Show 12 more");
  await press(strip(), "Open Task 2");
  expect(view("Task 2")).not.toBeNull();
  await press(view("Task 2"), "Back to Lead");
  expect(button(strip(), "Open Still reading")).toBeDefined();
  expect(head().getAttribute("aria-expanded")).toBe("true");
  expect(button(strip(), "Ended subagents").getAttribute("aria-expanded")).toBe("true");
  expect(button(strip(), "Show 2 more")).toBeDefined();
});

test("the ended row says Failed or Stopped with its duration, or the duration alone for Done", async () => {
  await show([
    asked,
    { ...call("done", { description: "Count tests", state: "done", endedAt: 74_000 }), at: 1000 },
    {
      ...call("failed", { description: "Read missing file", state: "failed", endedAt: 2000 }),
      at: 1000,
    },
    {
      ...call("stopped", { description: "Wait for tests", state: "stopped", endedAt: 41_000 }),
      at: 1000,
    },
  ]);
  expect(rowOf(log(), "Count tests").textContent).toBe("Count tests1m 13s");
  expect(rowOf(log(), "Read missing file").textContent).toBe("Read missing fileFailed · 1s");
  expect(rowOf(log(), "Wait for tests").textContent).toBe("Wait for testsStopped · 40s");
});

test("where its agent was told how its work ended, a subagent's row says so then, in its words and clock time, with no Stop, opens it, and is found", async () => {
  const told = (
    id: string,
    at: number,
    ended: NonNullable<Extract<AgentEntry, { kind: "message" }>["ended"]>,
  ): AgentEntry => ({
    kind: "message",
    id,
    at,
    from: { kind: "matter" },
    text: 'Codex subagent "Survey repo" answered',
    delivery: { state: "accepted" },
    report: "a",
    ended,
  });
  const at = (minute: number) => new Date(2026, 10, 23, 14, minute).getTime();
  await show([
    asked,
    call("a", { description: "Survey repo", state: "running", runs: { engine: "codex" } }),
    told("e1", at(2), { state: "done", line: "All green." }),
    told("e2", at(3), { state: "failed", line: "Out of tokens" }),
    told("e3", at(4), { state: "stopped" }),
    told("e4", at(5), { state: "asks" }),
  ]);
  const clock = (minute: number) => clockText(at(minute), { format: "system" });
  const rows = [
    ["Finished", 2, "All green."],
    ["Failed", 3, "Out of tokens"],
    ["Stopped", 4, ""],
    ["Awaiting input", 5, ""],
  ] as const;
  for (const [word, minute, line] of rows) {
    const row = button(log(), `Open Survey repo, ${word} at ${clock(minute)}`);
    expect(row.closest("[data-entry]")?.textContent).toBe(
      `Survey repo${line}${word} · ${clock(minute)}`,
    );
    expect(row.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(word);
  }
  // Only the row where it was started stops it, as it still works.
  expect(
    [...(log()?.querySelectorAll("button") ?? [])].filter((each) =>
      each.getAttribute("aria-label")?.startsWith("Stop "),
    ),
  ).toHaveLength(1);
  await press(log(), `Open Survey repo, Finished at ${clock(2)}`);
  expect(view("Survey repo")).not.toBeNull();
  await press(view("Survey repo"), "Back to Lead");
  await searchFor(container, "Out of tokens");
  expect(container.querySelector('search [role="status"]')?.textContent).toBe("1 of 1");
});

test("a helper on another engine stopped before it answered shows no reply, not the answer its start gave", async () => {
  await show([
    asked,
    {
      ...call("stopped", { description: "Wait for tests", state: "stopped", endedAt: 41_000 }),
      at: 1000,
      output:
        "Subagent 9a6b33a2 on OpenCode started. Its final reply comes as a message from Matter.",
    },
  ]);
  expect(rowOf(log(), "Wait for tests").textContent).toBe("Wait for testsStopped · 40s");
  await press(log(), "Open Wait for tests");
  expect(log()?.textContent).not.toContain("on OpenCode started");
});

test("a subagent that fails at its call says its own failure sentence without raw output or an invented reason", async () => {
  const message = "Codex isn't set up in Matter";
  await show([
    asked,
    {
      ...call("unavailable", { description: "Check setup", state: "failed", summary: "Starting" }),
      status: "failed",
      output: JSON.stringify({
        ok: false,
        code: "SUBAGENT_ENGINE_UNAVAILABLE",
        message,
        guidance: "Choose an installed engine.",
      }),
    },
  ]);
  await press(log(), "Open Check setup");
  expect(log()?.textContent).toContain(`Didn't finish: ${message}`);
  expect(log()?.textContent?.split(message)).toHaveLength(2);
  expect(log()?.textContent).not.toContain('"ok":false');
  expect(log()?.textContent).not.toContain("SUBAGENT_ENGINE_UNAVAILABLE");
  expect(log()?.textContent).not.toContain("Choose an installed engine.");
  expect(log()?.textContent).not.toContain("the engine stopped");
  expect(log()?.textContent).not.toContain("Didn't finish: Starting");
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

test("Find in a short helper has no Scroll to end, but one above the end does", async () => {
  await show([asked, call("a", { description: "Survey repo", state: "done" })]);
  await press(log(), "Open Survey repo");
  const transcript = log();
  const owner = findOwner(document.body);
  if (!transcript || !owner) throw new Error("No helper conversation");
  let height = 200;
  Object.defineProperties(transcript, {
    scrollHeight: { configurable: true, get: () => height },
    clientHeight: { configurable: true, value: 400 },
  });
  await act(async () => runFind(owner));
  expect(
    view("Survey repo")?.querySelector('input[aria-label="Find in conversation"]'),
  ).not.toBeNull();
  expect(
    [...(view("Survey repo")?.querySelectorAll("button") ?? [])].some((b) =>
      b.textContent?.includes("Scroll to end"),
    ),
  ).toBe(false);
  height = 1200;
  await show([
    asked,
    call("a", { description: "Survey repo", state: "done" }),
    { kind: "reply", id: "long", at: 3, turn: "t", parent: "a", text: "More work" },
  ]);
  expect(button(view("Survey repo"), "Scroll to end")).toBeDefined();
});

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

test("saved answers resolve each helper's current recorded title after reopening", async () => {
  const a = call("a", { description: "Summary A", state: "done", runs: { engine: "codex" } });
  const b = call("b", { description: "Summary B", state: "done", runs: { engine: "codex" } });
  const answer = (id: string, parent: string, language: string): AgentEntry => ({
    kind: "asked",
    id,
    parent,
    at: 2,
    turn: "t",
    answeredBy: "Claude",
    reply: { kind: "answered", answers: [{ question: "Language?", chose: [language] }] },
  });
  const records = [asked, a, b, answer("qa", "a", "English"), answer("qb", "b", "German")];
  await show(records);
  await press(log(), "Open Summary A");
  expect(view("Summary A")?.textContent).toContain("Codex · Summary A asked");
  expect(view("Summary A")?.textContent).toContain("Answered by Claude: English");
  expect(view("Summary A")?.textContent).not.toContain("German");
  await press(view("Summary A"), "Back to Lead");
  await press(log(), "Open Summary B");
  expect(view("Summary B")?.textContent).toContain("Codex · Summary B asked");
  expect(view("Summary B")?.textContent).toContain("Answered by Claude: German");
  if (!b.subagent) throw new Error("Missing helper");
  const renamed = { ...b, subagent: { ...b.subagent, description: "Translate summary B" } };
  await show(records.map((entry) => (entry.id === "b" ? renamed : entry)));
  expect(view("Translate summary B")?.textContent).toContain("Codex · Translate summary B asked");
  expect(view("Translate summary B")?.textContent).not.toContain("Codex · Summary B asked");
});

/* ── A subagent stays in the chat where it was started, out of the turn's fold ── */

const began: AgentEntry = { kind: "start", id: "start", at: 1_000, turn: "t" };
const said = (id: string, text: string): AgentEntry => ({
  kind: "reply",
  id,
  at: 5_000,
  turn: "t",
  text,
});
const read: AgentEntry = {
  ...step("read", undefined, "Read package.json", "completed"),
  toolKind: "read",
};
const ended: AgentEntry = { kind: "turn", id: "t", at: 12_000, outcome: "completed" };
const fold = () =>
  [...(log()?.querySelectorAll("button") ?? [])].find((each) =>
    each.textContent?.startsWith("Worked for"),
  );
const reported = (id: string, description: string, report: string): AgentEntry => ({
  ...call(id, { description, state: "done", endedAt: 9_000 }),
  at: 2_000,
  output: report,
});

test("a finished turn's subagents are a row each in the chat with its fold closed, and opened", async () => {
  await show([
    asked,
    began,
    read,
    said("passing", "Starting one of each."),
    reported("claude", "Claude subagent test", "Darwin arm64\nThe rest of the report."),
    {
      ...call("codex", { description: "Codex subagent test", state: "failed", endedAt: 4_000 }),
      at: 2_000,
      status: "failed",
      output: JSON.stringify({
        ok: false,
        code: "ENGINE_SIGNED_OUT",
        message: "Sign in to Codex in Settings.",
      }),
    },
    said("answer", "Both are back."),
    ended,
  ]);
  expect(fold()?.getAttribute("aria-expanded")).toBe("false");
  expect(fold()?.textContent).not.toContain("subagent");
  expect(rowOf(log(), "Claude subagent test").textContent).toBe(
    "Claude subagent testDarwin arm647s",
  );
  // A failed one says its failure's sentence where its report would be.
  expect(rowOf(log(), "Codex subagent test").textContent).toBe(
    "Codex subagent testSign in to Codex in Settings.Failed · 2s",
  );
  // Opening the fold shows its steps; the rows stay where they were, once each.
  await press(log(), fold()?.textContent ?? "Worked for");
  expect(fold()?.getAttribute("aria-expanded")).toBe("true");
  expect(log()?.textContent).toContain("Starting one of each.");
  expect(log()?.querySelectorAll('button[aria-label="Open Claude subagent test"]')).toHaveLength(1);
});

test("a subagent still at work after its turn ended shows as working, beside one that finished", async () => {
  await show([
    asked,
    began,
    read,
    reported("done", "Count tests", "Found 12."),
    call("live", { description: "Watch the build", state: "running" }),
    step("tail", "live", "Tail the log", "in_progress"),
    said("answer", "One is back; the other still watches."),
    ended,
  ]);
  const live = button(log(), "Open Watch the build");
  expect(live.querySelector('[role="img"][aria-label="Running"]')).not.toBeNull();
  expect(live.textContent).toContain("Tail the log");
  // Its time so far in words, as a finished one's and the turn's own line read.
  expect(
    live.closest("[data-entry]")?.querySelector(".conversation-subagent-state")?.textContent,
  ).toMatch(/1m \d+s$/);
  expect(button(log(), "Stop Watch the build")).toBeDefined();
  expect(rowOf(log(), "Count tests").textContent).toContain("Found 12.");
});

test("a restart keeps a turn's subagents in the chat, the one it cut off stopped", async () => {
  const file = memoryFile();
  const records: Entry[] = [
    { kind: "user", id: "m", at: 1, text: "Survey it", delivery: { state: "accepted", turn: "t" } },
    { kind: "start", id: "start", at: 1_000, turn: "t", engine: "claude" },
    {
      kind: "tool",
      id: "read",
      at: 1_500,
      turn: "t",
      title: "Read package.json",
      toolKind: "read",
      status: "completed",
      engine: "claude",
    },
    {
      kind: "tool",
      id: "done",
      at: 2_000,
      turn: "t",
      title: "Task",
      status: "completed",
      engine: "claude",
      output: "Found 12.",
      subagent: { description: "Count tests", state: "done", endedAt: 9_000 },
    },
    {
      kind: "tool",
      id: "live",
      at: 2_000,
      turn: "t",
      title: "Task",
      status: "in_progress",
      engine: "claude",
      subagent: { description: "Watch the build", state: "running" },
    },
    { kind: "agent", id: "answer", at: 5_000, turn: "t", text: "Both started.", engine: "claude" },
  ];
  const saved = await Effect.runPromise(Transcript.open(file.value));
  for (const entry of records) await Effect.runPromise(saved.put(entry));
  // Matter quit with one at work: it opens again with the turn cut off.
  const cold = await Effect.runPromise(Transcript.open(file.value));
  await show(cold.list().map(publicEntry));
  expect(fold()?.getAttribute("aria-expanded")).toBe("false");
  expect(rowOf(log(), "Count tests").textContent).toContain("Found 12.");
  expect(
    button(log(), "Open Watch the build").querySelector('[role="img"][aria-label="Stopped"]'),
  ).not.toBeNull();
  // Opened again, it reads the same.
  await act(async () => root.unmount());
  root = createRoot(container);
  await show(cold.list().map(publicEntry));
  expect(button(log(), "Open Count tests")).toBeDefined();
  expect(button(log(), "Open Watch the build")).toBeDefined();
});

test("a helper waiting for the person says so by its sign alike on its row in the chat and in the list over the box, in words in its own view, and stops once answered", async () => {
  const entries = [
    asked,
    { ...call("a", { description: "Survey the repo", state: "running" }), agent: claude },
    { ...call("b", { description: "Read the lockfile", state: "running" }), agent: claude },
    step("s1", "a", "Run the tests", "pending"),
    step("s2", "b", "Count the fixtures", "in_progress"),
  ];
  await show(entries, { active: working, requests: [approval("q1", "s1", "pnpm test")] });
  const line = (where: Element | null | undefined, name: string) =>
    button(where, `Open ${name}`).querySelector(".conversation-subagent-say")?.textContent;
  const standing = () =>
    view("Survey the repo")?.querySelector('[aria-label="Subagent controls"]')?.textContent;
  expect(head().textContent).toContain("Survey the repo asks you");
  await toggle();
  for (const where of [log(), strip()]) {
    expect(sign(where, "Survey the repo")).toBe("Pending approval");
    expect(line(where, "Survey the repo")).toBe("Run the tests");
    expect(line(where, "Read the lockfile")).toBe("Count the fixtures");
  }
  await press(log(), "Open Survey the repo");
  expect(standing()).toContain("Pending approval");
  expect(standing()).not.toContain("Working");
  // Answered, each says again what the helper does.
  await show(entries, { active: working });
  expect(standing()).toContain("Working");
  expect(standing()).not.toContain("Pending approval");
  await press(view("Survey the repo"), "Back to Lead");
  expect(strip()?.textContent).toContain("2 at work");
  for (const where of [log(), strip()]) {
    expect(line(where, "Survey the repo")).toBe("Run the tests");
    expect(sign(where, "Survey the repo")).toBe("Running");
  }
});

test("a native subagent's Stop is in its bottom bar, and its card stands whole", async () => {
  const style = document.createElement("style");
  style.textContent = await readFile("src/renderer/styles/conversation.css", "utf8");
  document.head.append(style);
  try {
    await show(
      [
        asked,
        call("a", { description: "Survey repo", state: "running" }),
        step("s1", "a", "Run tests", "pending"),
      ],
      { requests: [approval("ap", "s1", "pnpm test")] },
    );
    await press(log(), "Open Survey repo");
    const helper = view("Survey repo");
    expect(
      button(helper?.querySelector('[aria-label="Subagent controls"]'), "Stop Survey repo"),
    ).toBeDefined();
    expect(helper?.querySelector("header")?.textContent).toBe("Survey repo");
    // The bar replaces the box: the card still stands whole.
    const card = panel();
    if (!card) throw new Error("No card");
    expect(getComputedStyle(card).marginBottom).toBe("0px");
    expect(getComputedStyle(card).borderBottomStyle).toBe("solid");
  } finally {
    style.remove();
  }
});

test("Find finds a waiting helper by the words its row shows: what it does, its wait being its sign's", async () => {
  await show(
    [
      asked,
      call("a", { description: "Survey repo", state: "running" }),
      step("s1", "a", "Run tests", "pending"),
    ],
    { requests: [approval("ap", "s1", "pnpm test")] },
  );
  const status = () => container.querySelector('search [role="status"]')?.textContent;
  await searchFor(container, "Run tests");
  expect(status()).toBe("1 of 1");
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

test("a helper's view says what it runs on: its model, its effort and the access it started with", async () => {
  await show([
    asked,
    {
      ...call("a", {
        helper: "d".repeat(32),
        description: "Count the tests",
        state: "running",
        runs: { engine: "pi", model: "qwen3.8-27b", effort: "Medium", access: "Read only" },
      }),
      agent: claude,
    },
  ]);
  await press(log(), "Open Count the tests");
  // Without a live message box bar, what it runs on sits at the end of its starter's row.
  const helper = container.querySelector('section[aria-label="Helper: Count the tests"]');
  expect(helper?.querySelector("header")?.textContent).toBe("Count the tests");
  expect(button(strip(), "Back to Lead").textContent).toContain("qwen3.8-27b · Medium · Read only");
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

test("a helper's own helper opens under one head with its name alone and its starter row returns to its starter", async () => {
  const first = "d".repeat(32);
  // Matter serves the first helper's conversation: one helper of its own.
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
                  engine: "opencode",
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
                      helper: "e".repeat(32),
                      description: "Count",
                      state: "running",
                      runs: { engine: "claude", model: "haiku", access: "Asks before each change" },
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
  try {
    await show([
      asked,
      {
        ...call("a", {
          helper: first,
          description: "Delegate",
          state: "running",
          runs: { engine: "opencode" },
        }),
        agent: claude,
      },
    ]);
    await press(log(), "Open Delegate");
    const outer = container.querySelector('section[aria-label="Helper: Delegate"]');
    await vi.waitFor(() => button(outer, "Open Count"));
    await press(outer, "Open Count");
    const inner = container.querySelector('section[aria-label="Helper: Count"]');
    const heads = [
      ...container.querySelectorAll<HTMLElement>(".conversation-subagent-head"),
    ].filter((head) => !head.hidden);
    expect(heads).toHaveLength(1);
    expect(heads[0]?.closest("section")).toBe(inner);
    expect(heads[0]?.textContent).toBe("Count");
    expect(button(inner, "Back to Delegate").textContent).toContain("Asks before each change");
    await press(inner, "Back to Delegate");
    expect(container.querySelector('section[aria-label="Helper: Count"]')).toBeNull();
    await press(outer, "Back to Lead");
    expect(container.querySelector('section[aria-label="Helper: Delegate"]')).toBeNull();
  } finally {
    forgetConversations();
  }
});

// OpenCode's write reports an absolute location and a relative patch header.
// A helper uses the same folder as its conversation, including in its own view.
test.each([
  { folder: "/work", full: "/work/helper-check.txt", nested: false },
  { folder: "/work", full: "/work/helper-check.txt", nested: true },
  { folder: "C:\\Work", full: "C:\\Work\\helper-check.txt", nested: false },
  { folder: "C:\\Work", full: "C:\\Work\\helper-check.txt", nested: true },
])(
  "OpenCode's one-file write stays one target when its helper opens ($folder, nested $nested)",
  async ({ folder, full, nested }) => {
    const patch =
      "Index: helper-check.txt\n===\n--- helper-check.txt\n+++ helper-check.txt\n@@ -0,0 +1,1 @@\n+QA\n\\ No newline at end of file\n";
    const {
      server: _server,
      options,
      ...request
    } = opencodeApproval(
      {
        sessionID: "ses_helper",
        id: "per_write",
        action: "edit",
        resources: [full, "helper-check.txt"],
        metadata: { files: [{ patch }] },
      },
      "s",
      [],
      folder,
    );
    await show(
      [
        asked,
        ...(nested ? [call("outer", { description: "Outer helper", state: "running" })] : []),
        call(
          "helper",
          { description: "One file on Qwen", state: "running" },
          nested ? "outer" : undefined,
        ),
        {
          ...step("s", "helper", "Write helper-check.txt", "pending"),
          toolKind: "edit",
          locations: [{ path: full }],
        },
      ],
      {
        folder,
        requests: [
          {
            owner: { kind: "matter" },
            kind: "approval",
            approval: {
              ...request,
              askedAt: 1,
              options: options.map(({ mode: _mode, ...option }) => option),
            },
          },
        ],
      },
    );
    const panel = (where: Element | null | undefined) =>
      where?.querySelector('section[aria-label="Waiting for your answer"]');
    expect(panel(container)?.textContent).toContain("Edit a file");
    if (nested) {
      await press(log(), "Open Outer helper");
      await press(view("Outer helper"), "Open One file on Qwen");
    } else await press(log(), "Open One file on Qwen");
    const open = panel(view("One file on Qwen"));
    expect(open?.textContent).toContain("Edit a file");
    expect(open?.textContent).not.toContain("Edit 2 files");
    expect(open?.textContent).not.toContain(full);
    expect(open?.textContent?.match(/helper-check\.txt/g)).toHaveLength(1);
  },
);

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

test("while its turn waits only on a helper's card, the card names the helper, the line names it, and the turn's line says it waits on its work", async () => {
  const lister = "f".repeat(32);
  await show(
    [
      asked,
      { ...call("a", { helper: lister, description: "Lister", state: "running" }), agent: claude },
    ],
    {
      active: working,
      requests: [
        {
          owner: { kind: "helper", parent: { kind: "matter" }, helper: lister },
          helper: { call: "a", name: "Lister" },
          kind: "approval",
          approval: {
            id: "q",
            askedAt: 1,
            title: "find . -maxdepth 1",
            options: [{ id: "y", name: "Allow", kind: "allow_once" }],
          },
        },
      ],
    },
  );
  expect(panel()?.textContent).toContain("Lister");
  expect(container.textContent).not.toMatch(/pending approval/i);
  expect(head().textContent).toContain("Lister asks you");
  expect(log()?.querySelector('section[aria-label="Claude"]')?.textContent).toContain("Waiting");
  expect(sign(log(), "Lister")).toBe("Pending approval");
});

test("the card picked on Matter's waiting card is the one in front: its step says nothing more, the older one waiting behind says it waits", async () => {
  onTestFinished(forgetAsksInFront);
  // Asked one after the other: the older is the panel's without a pick.
  const askedAt = (id: string, on: string, title: string, at: number): ConversationRequest => ({
    owner: { kind: "matter" },
    kind: "approval",
    approval: {
      id,
      askedAt: at,
      call: on,
      title,
      options: [{ id: "y", name: "Allow once", kind: "allow_once" }],
    },
  });
  const older = askedAt("q1", "own1", "rm -rf build", 1);
  const newer = askedAt("q2", "own2", "git push", 2);
  askInFront(conversationHost({}).connection.computer, {
    owner: { kind: "matter" },
    kind: "approval",
    id: "q2",
  });
  await show(
    [
      asked,
      { ...step("own1", undefined, "Clear the build", "pending"), agent: claude },
      { ...step("own2", undefined, "Push to main", "pending"), agent: claude },
    ],
    { active: working, requests: [older, newer] },
  );
  expect(panel()?.textContent).toContain("git push");
  expect(button(log(), "Push to main").textContent).toBe("Push to main");
  expect(button(log(), "Clear the build").textContent).toBe("Clear the buildPending approval");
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

/** The subagents the open list shows, by their rows' names. */
const listed = () =>
  [
    ...(strip()
      ?.querySelector('section[aria-label="Subagent list"]')
      ?.querySelectorAll('button[aria-label^="Open "]') ?? []),
  ].map((row) => row.getAttribute("aria-label"));

const endedFour = [
  asked,
  call("done1", { description: "Count tests", state: "done", endedAt: 4_000 }),
  call("stopped", { description: "Survey repo", state: "stopped", endedAt: 3_000 }),
  call("failed", { description: "Read missing file", state: "failed", endedAt: 2_000 }),
  call("done2", { description: "Count lines", state: "done", endedAt: 1_000 }),
];

test("pressing a count in the head lists that state alone and marks the count pressed; pressing it again lists all", async () => {
  await show(endedFour);
  // The failure seen, the strip is the line that counts.
  await toggle();
  await toggle();
  expect(strip()?.textContent).toContain("Subagents · 2 finished · 1 stopped · 1 failed");
  const failed = () => button(strip(), "1 failed");
  expect(failed().getAttribute("aria-pressed")).toBe("false");
  await press(strip(), "1 failed");
  expect(failed().getAttribute("aria-pressed")).toBe("true");
  expect(button(strip(), "Subagents").getAttribute("aria-expanded")).toBe("true");
  expect(listed()).toEqual(["Open Read missing file"]);
  await press(strip(), "2 finished");
  expect(failed().getAttribute("aria-pressed")).toBe("false");
  expect(button(strip(), "2 finished").getAttribute("aria-pressed")).toBe("true");
  expect(listed()).toEqual(["Open Count tests", "Open Count lines"]);
  await press(strip(), "2 finished");
  expect(button(strip(), "2 finished").getAttribute("aria-pressed")).toBe("false");
  expect(listed()).toEqual([
    "Open Count tests",
    "Open Survey repo",
    "Open Read missing file",
    "Open Count lines",
  ]);
});

test("a stopped subagent is counted as stopped, not as finished", async () => {
  await show([
    asked,
    call("done", { description: "Count tests", state: "done", endedAt: 2_000 }),
    call("stopped", { description: "Survey repo", state: "stopped", endedAt: 3_000 }),
  ]);
  expect(strip()?.textContent).toContain("Subagents · 1 finished · 1 stopped");
  await press(strip(), "1 stopped");
  expect(listed()).toEqual(["Open Survey repo"]);
});

test("a count of none isn't shown in the head", async () => {
  await show([
    asked,
    call("failed", { description: "Read missing file", state: "failed", endedAt: 2_000 }),
  ]);
  await toggle();
  expect(button(strip(), "Subagents").textContent).toBe("Subagents");
  expect(strip()?.textContent).toContain("Subagents · 1 failed");
  expect(strip()?.textContent).not.toContain("finished");
  expect(strip()?.textContent).not.toContain("stopped");
});

test("the filter turns itself off once its last one leaves that state, and stays off", async () => {
  const a = (state: Subagent["state"]) =>
    call("a", {
      description: "Survey repo",
      state,
      ...(state === "stopped" ? { endedAt: 3_000 } : {}),
    });
  const old = call("old", { description: "Read notes", state: "done", endedAt: 1_000 });
  await show([asked, a("stopped"), old]);
  await press(strip(), "1 stopped");
  expect(button(strip(), "1 stopped").getAttribute("aria-pressed")).toBe("true");
  expect(listed()).toEqual(["Open Survey repo"]);
  // It works again: no count says stopped, it heads the list alone, and the list holds the rest.
  await show([asked, a("running"), old]);
  expect(button(strip(), "Open Survey repo")).toBeDefined();
  expect(listed()).toEqual(["Open Read notes"]);
  // One stopping again doesn't bring the old filter back.
  await show([asked, a("stopped"), old]);
  expect(button(strip(), "1 stopped").getAttribute("aria-pressed")).toBe("false");
  expect(button(strip(), "1 finished").getAttribute("aria-pressed")).toBe("false");
});

test("a filter survives opening a subagent and Back", async () => {
  await show(endedFour);
  await toggle();
  await press(strip(), "1 stopped");
  await press(strip(), "Open Survey repo");
  await press(view("Survey repo"), "Back to Lead");
  expect(button(strip(), "1 stopped").getAttribute("aria-pressed")).toBe("true");
  expect(listed()).toEqual(["Open Survey repo"]);
});

test("a filter of many pages pages what it shows", async () => {
  await show([
    asked,
    ...Array.from({ length: 9 }, (_, i) =>
      call(`f${i}`, { description: `Failed task ${i}`, state: "failed", endedAt: 10_000 + i }),
    ),
    ...Array.from({ length: 3 }, (_, i) =>
      call(`d${i}`, { description: `Done task ${i}`, state: "done", endedAt: 20_000 + i }),
    ),
  ]);
  await toggle();
  await press(strip(), "9 failed");
  expect(listed()).toEqual([8, 7, 6, 5, 4, 3].map((i) => `Open Failed task ${i}`));
  await press(strip(), "Show 3 more");
  expect(listed()).toHaveLength(9);
  expect(listed().every((name) => name?.startsWith("Open Failed task"))).toBe(true);
});

test("the keyboard reaches a count as a button of its own and presses it", async () => {
  await show(endedFour);
  await toggle();
  const count = button(strip(), "1 stopped");
  // Its own button, not words inside the head's: a button within a button can't take focus.
  expect(count.parentElement?.closest("button")).toBeNull();
  expect(count.tabIndex).toBe(0);
  count.focus();
  expect(document.activeElement).toBe(count);
  // A focused button's Enter and Space are its click, the browser's own.
  await act(async () => count.click());
  expect(count.getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(count);
});

const list = () => strip()?.querySelector('section[aria-label="Subagent list"]');
const workingAndEnded = [
  ...endedFour,
  call("live", { description: "Still reading", state: "running" }),
];

test.each([{ compact: false }, { compact: true }])(
  "while one works, the open list's foot counts the ended ones apart, each count a filter that leaves the foot to press again ($compact)",
  async (more) => {
    await show(workingAndEnded, more);
    await toggle();
    // The one at work alone heads the list, uncounted.
    expect(strip()?.textContent).not.toContain("at work");
    expect(button(strip(), "Open Still reading")).toBeDefined();
    expect(strip()?.textContent).toContain("2 finished · 1 stopped · 1 failed");
    // The failure the line named is in view.
    expect(listed()).toContain("Open Read missing file");
    await press(strip(), "Ended subagents");
    expect(listed()).toEqual([]);
    await press(strip(), "1 failed");
    expect(button(strip(), "1 failed").getAttribute("aria-pressed")).toBe("true");
    // Only the failed of the ended, under the one at work.
    expect(listed()).toEqual(["Open Read missing file"]);
    await press(strip(), "1 stopped");
    expect(button(strip(), "1 failed").getAttribute("aria-pressed")).toBe("false");
    expect(listed()).toEqual(["Open Survey repo"]);
    await press(strip(), "1 stopped");
    expect(listed()).toEqual([
      "Open Count tests",
      "Open Survey repo",
      "Open Read missing file",
      "Open Count lines",
    ]);
  },
);

test("the list's times of those at work count on, seconds too, on a compact page and a computer's, as the conversation's own rows do; an ended one's has no seconds past a minute", async () => {
  vi.useFakeTimers({ now: Date.now(), toFake: ["Date", "setInterval", "clearInterval"] });
  const before = (seconds: number) => Date.now() - seconds * 1000;
  const entries = [
    asked,
    { ...call("a", { description: "Long", state: "running" }), at: before(44 * 60 + 5) },
    { ...call("b", { description: "Short", state: "running" }), at: before(12) },
    {
      ...call("c", { description: "Broken", state: "failed", endedAt: before(60) }),
      at: before(60 + 125),
    },
  ];
  const time = (name: string, where: Element | null | undefined = list()) =>
    rowOf(where, name).querySelector(".conversation-subagent-state")?.textContent;
  await show(entries, { compact: true });
  await toggle();
  expect(time("Long")).toBe("44m 5s");
  expect(time("Short")).toBe("12s");
  expect(time("Broken")).toBe("Failed · 2m");
  expect(time("Long", log())).toBe("44m 5s");
  // It counts on, which draws no row again.
  await act(async () => vi.advanceTimersByTime(61_000));
  expect(time("Long")).toBe("45m 6s");
  await show(entries);
  expect(time("Long")).toBe("45m 6s");
});

test("on a compact page a card whose subagents all ended lists them under its counts, with six, then more", async () => {
  await show(endedFour, { compact: true });
  await toggle();
  await toggle();
  const row = () => strip()?.querySelector(".conversation-now-row")?.textContent;
  expect(row()).toBe("Subagents · 2 finished · 1 stopped · 1 failed");
  await toggle();
  expect(row()).toBe("Subagents2 finished · 1 stopped · 1 failed");
  expect(listed()).toHaveLength(4);
  expect(strip()?.textContent).not.toContain("ended");
});

test("a row in the list at work, or waiting for the person, is told from an ended one", async () => {
  await show(workingAndEnded, { compact: true });
  await toggle();
  const now = [...(strip()?.querySelectorAll("[data-now]") ?? [])];
  expect(now.map((row) => row.getAttribute("data-entry"))).toEqual(["live"]);
  expect(list()?.querySelectorAll("[data-now]")).toHaveLength(0);
});

test("an ended filter chosen while one works holds once none does, its count then said by the head", async () => {
  await show(workingAndEnded);
  await toggle();
  await press(strip(), "1 failed");
  await show([
    ...endedFour,
    call("live", { description: "Still reading", state: "done", endedAt: 5_000 }),
  ]);
  expect(strip()?.textContent).toContain("Subagents · 3 finished · 1 stopped · 1 failed");
  expect(button(strip(), "1 failed").getAttribute("aria-pressed")).toBe("true");
  expect(listed()).toEqual(["Open Read missing file"]);
});

test("a subagent's brief renders as a message bubble with Lead and time, and a nested subagent's brief names the starting subagent", async () => {
  const brief = "Map every folder.\nKeep the source and test folders separate.";
  const nestedBrief = "Count all tests.\nGroup them by directory.";
  await show([
    asked,
    {
      ...call("a", {
        description: "Survey repo",
        state: "done",
        runs: { engine: "codex", model: "gpt-6", effort: "High" },
        endedAt: 20_000,
      }),
      input: JSON.stringify({ prompt: brief }),
      at: 1_000,
    },
    {
      ...call(
        "b",
        {
          description: "Count files",
          state: "done",
          runs: { engine: "codex", model: "gpt-6" },
          endedAt: 15_000,
        },
        "a",
      ),
      input: JSON.stringify({ prompt: nestedBrief }),
      at: 2_000,
    },
  ]);
  await press(log(), "Open Survey repo");
  const open = view("Survey repo");
  expect(open?.querySelector("header")?.textContent).toBe("Survey repo");
  const fromLead = open?.querySelector('section[aria-label="Message from Lead"]');
  expect(fromLead).not.toBeNull();
  expect(fromLead?.textContent).toContain("Lead");
  expect(fromLead?.querySelector("time")).not.toBeNull();
  expect(fromLead?.textContent).toContain("Map every folder.");
  expect(fromLead?.textContent).toContain("Keep the source and test folders separate.");
  // Model line sits in the bottom bar beside the controls.
  const bar = open?.querySelector('[aria-label="Subagent controls"]');
  expect(bar?.textContent).toContain("gpt-6");
  expect(bar?.textContent).toContain("High");
  // Starter row sits first in the Subagents bar and goes back.
  const starter = button(strip(), "Back to Lead");
  expect(starter.textContent).toBe("Back to Lead");
  expect(starter.getAttribute("aria-label")).toBe("Back to Lead");

  // Nested subagent: brief names the starting subagent and its starter row goes back to it.
  await press(strip(), "Subagents");
  await press(strip(), "Open Count files");
  const child = view("Count files");
  expect(child?.querySelector("header")?.textContent).toBe("Count files");
  const fromSubagent = child?.querySelector('section[aria-label="Message from Survey repo"]');
  expect(fromSubagent).not.toBeNull();
  expect(fromSubagent?.textContent).toContain("Survey repo");
  expect(fromSubagent?.textContent).toContain("Group them by directory.");
  const childStarter = button(strip(), "Back to Survey repo");
  expect(childStarter.textContent).toBe("Back to Survey repo");
  expect(childStarter.getAttribute("aria-label")).toBe("Back to Survey repo");
  await act(async () => childStarter.click());
  expect(view("Count files")).toBeNull();
  expect(view("Survey repo")).not.toBeNull();

  await press(strip(), "Back to Lead");
  expect(view("Survey repo")).toBeNull();
});

test("a helper's brief and later messages from its starter render as message bubbles with Lead or the starting subagent's name, under a head with its name alone, and its starter row takes the focus and goes back", async () => {
  const helperId = "a".repeat(32);
  const entries: AgentEntry[] = [
    publicEntry({
      kind: "matter",
      id: "brief",
      at: 1_000,
      text: "Check the build.\nReport every failure.",
      writer: { kind: "matter" },
      delivery: { state: "accepted", turn: "t1" },
    } as Entry),
    publicEntry({
      kind: "matter",
      id: "followup",
      at: 2_000,
      text: "Also check the lockfile.",
      writer: { kind: "quark", quark: "Code", name: "Fix login" },
      delivery: { state: "accepted", turn: "t2" },
    } as Entry),
    publicEntry({
      kind: "matter",
      id: "peer",
      at: 3_000,
      text: "Share your summary.",
      writer: { kind: "helper", description: "Delegate" },
      delivery: { state: "accepted", turn: "t3" },
    } as Entry),
  ];
  (window as { matterAgent?: unknown }).matterAgent = agentBridge({
    conversation: {
      ...noConversation,
      snapshot: async (to) =>
        to.kind === "helper" && to.helper === helperId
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
                  running: false,
                  settled: true,
                  options: [
                    {
                      id: "model",
                      name: "Model",
                      value: "gpt-6",
                      values: [{ value: "gpt-6", name: "GPT-6" }],
                    },
                  ],
                  waiting: [],
                },
                entries,
              },
              asks: { approvals: [], questions: [] },
            }
          : { ok: false, problem: { message: "Not here" } },
      request: async () => ({ ok: true }),
      news: () => () => {},
    },
  });
  try {
    await show([
      asked,
      {
        ...call("a", {
          helper: helperId,
          description: "Check build",
          state: "running",
          runs: { engine: "codex", model: "gpt-6", effort: "High", access: "Read only" },
        }),
        agent: claude,
      },
    ]);
    await press(log(), "Open Check build");
    const helper = container.querySelector('section[aria-label="Helper: Check build"]');
    await vi.waitFor(() => {
      expect(helper?.textContent).toContain("Check the build.");
    });
    expect(helper?.querySelector("header")?.textContent).toBe("Check build");
    const leadMessages = [
      ...(helper?.querySelectorAll('section[aria-label="Message from Lead"]') ?? []),
    ];
    expect(leadMessages).toHaveLength(2);
    expect(leadMessages[0]?.textContent).toContain("Report every failure.");
    expect(leadMessages[0]?.querySelector("time")).not.toBeNull();
    expect(leadMessages[1]?.textContent).toContain("Also check the lockfile.");
    const delegateMessage = helper?.querySelector('section[aria-label="Message from Delegate"]');
    expect(delegateMessage?.textContent).toContain("Share your summary.");
    // Model line sits in the message box's AgentPicker, not in the header.
    const picker = button(helper, "Agent and model");
    expect(picker.textContent).toContain("GPT-6");
    // Starter row in Subagents bar takes the focus as the conversation arrives, and goes back.
    const starter = button(strip(), "Back to Lead");
    expect(starter.textContent).toContain("Back to Lead");
    expect(document.activeElement).toBe(starter);
    // What it runs on is said once: by the box, not by the row too.
    expect(starter.textContent).not.toContain("Read only");
    await act(async () => starter.click());
    expect(container.querySelector('section[aria-label="Helper: Check build"]')).toBeNull();
  } finally {
    forgetConversations();
  }
});

test("a helper without a message box shows its model line at the end of the starter's row in the Subagents bar", async () => {
  await show([
    asked,
    {
      ...call("a", {
        helper: "d".repeat(32),
        description: "Count the tests",
        state: "running",
        runs: { engine: "pi", model: "qwen3.8-27b", effort: "Medium", access: "Read only" },
      }),
      agent: claude,
    },
  ]);
  await press(log(), "Open Count the tests");
  const helper = container.querySelector('section[aria-label="Helper: Count the tests"]');
  expect(helper?.querySelector("header")?.textContent).toBe("Count the tests");
  const starter = button(strip(), "Back to Lead");
  expect(starter.textContent).not.toContain("Matter");
  expect(starter.textContent).toContain("qwen3.8-27b · Medium · Read only");
  await act(async () => starter.click());
  expect(container.querySelector('section[aria-label="Helper: Count the tests"]')).toBeNull();
});
