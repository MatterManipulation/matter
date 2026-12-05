// @vitest-environment jsdom

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { listenForShortcuts } from "../src/renderer/shortcuts/listener.ts";
import { bindAll, matterCommands } from "../src/renderer/shortcuts/registry.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { ToolCalls } from "../src/sdk/agents.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { findOwner, runFind } from "../src/ui/conversation/find-owner.ts";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import {
  conversationPlace,
  forgetKeptPlaces,
  PLACE_WRITE_MS,
} from "../src/ui/conversation/place.ts";
import {
  type ConversationPlace,
  ConversationTranscript,
} from "../src/ui/conversation/Transcript.tsx";
import type { ConversationRequest } from "../src/ui/conversation/types.ts";
import { conversationHost } from "./bridge-fixture.ts";
import { findGeometry } from "./find-highlight-fixture.ts";
import { finishSteps, RUNNING_STEP_LINE, twentySteps } from "./fixtures/running-steps.ts";
import { layoutStubs } from "./message-box-fixture.ts";
import { HERE } from "./window-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
let releaseKeys: () => void;
beforeEach(() => {
  releaseKeys = listenForShortcuts(
    () => ({ candidates: bindAll(matterCommands(), []), mac: false }),
    (_command, target) => {
      const owner = findOwner(target);
      if (owner) runFind(owner);
    },
  );
  layoutStubs();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  releaseKeys();
  forgetConversations();
  forgetKeptPlaces();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const render = (element: ReactElement) => act(async () => root.render(element));
const click = (element: HTMLElement) => act(async () => element.click());
const buttons = () =>
  [...container.querySelectorAll("button")].filter((item) => !item.closest("[hidden]"));
const named = (name: string | RegExp) =>
  buttons().find((item) => {
    const label = item.getAttribute("aria-label") ?? item.textContent?.trim() ?? "";
    return typeof name === "string" ? label === name : name.test(label);
  });
const button = (name: string | RegExp) => {
  const found = named(name);
  if (!found) throw new Error(`No button ${name}`);
  return found;
};
const alice = { id: "a", name: "Alice" };
const entries: AgentEntry[] = [
  {
    kind: "message",
    id: "question",
    at: 1000,
    text: "Please check the change",
    from: { kind: "person" },
    delivery: { state: "accepted", turn: "t" },
  },
  { kind: "start", id: "start", at: 1100, turn: "t" },
  {
    kind: "thought",
    id: "thought",
    at: 1200,
    turn: "t",
    agent: alice,
    text: "Consider the hidden evidence",
  },
  {
    kind: "tool",
    id: "call",
    at: 1300,
    turn: "t",
    agent: alice,
    title: "npm test",
    toolKind: "execute",
    status: "completed",
    input: "npm test",
    output: "\u001b[32m48 tests pass\u001b[0m\n",
  },
  { kind: "reply", id: "answer", at: 2000, turn: "t", agent: alice, text: "The change is ready." },
  { kind: "turn", id: "t", at: 2100, outcome: "completed" },
];
function transcript(
  options: {
    entries?: AgentEntry[];
    where?: ConversationPlace;
    setting?: ToolCalls;
    owner?: ConversationAddress;
    live?: boolean;
    requests?: ConversationRequest[];
    host?: Partial<ConversationHost>;
  } = {},
) {
  return (
    <ConversationHostContext.Provider
      value={{ ...conversationHost(options.host), toolCalls: options.setting ?? "showAll" }}
    >
      <ConversationTranscript
        entries={options.entries ?? entries}
        requests={options.requests}
        name="Alice"
        onOpenLink={() => {}}
        onOpenAttachment={() => {}}
        where={options.where}
        {...(options.owner ? { owner: options.owner } : {})}
        {...(options.live
          ? { active: { agent: { id: "a", name: "Alice" }, turn: "t", waiting: false } }
          : {})}
      />
    </ConversationHostContext.Provider>
  );
}
async function find(query: string) {
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("No conversation");
  await act(async () =>
    log.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true })),
  );
  const field = container.querySelector<HTMLInputElement>(
    'input[aria-label="Find in conversation"]',
  );
  if (!field) throw new Error("No find field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, query);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field;
}

test("a turn reopens with its work and output as the person left them", async () => {
  const where: ConversationPlace = { folds: new Map() };
  await render(transcript({ where }));
  expect(named("npm test")).toBeUndefined();
  await click(button(/Worked for/));
  await click(button("npm test"));
  expect(container.textContent).toContain("48 tests pass");
  expect(container.textContent).not.toContain("\u001b");
  await render(<div />);
  await render(transcript({ where }));
  expect(button(/Worked for/).getAttribute("aria-expanded")).toBe("true");
  expect(button("npm test").getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("48 tests pass");
});

test("adjacent thoughts share one quiet row, which opens to their words in order", async () => {
  const long: AgentEntry = {
    kind: "thought",
    id: "thought",
    at: 1200,
    turn: "t",
    agent: alice,
    text: "**Checking the tests.**\n\nThe second paragraph says why.",
  };
  const later: AgentEntry = { ...long, id: "thought-2", at: 1300, text: "Then the docs." };
  await render(
    transcript({
      entries: entries.flatMap((entry): AgentEntry[] =>
        entry.kind === "thought" ? [long, later] : [entry],
      ),
    }),
  );
  await click(button(/Worked for/));
  const rows = buttons().filter((each) => each.textContent === "Thinking");
  expect(rows).toHaveLength(1);
  const [row] = rows;
  if (!row) throw new Error("No Thinking row");
  expect(row.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).not.toContain("Checking the tests.");
  await click(row);
  const text = container.textContent ?? "";
  expect(text).toContain("The second paragraph says why.");
  expect(text.indexOf("Checking the tests.")).toBeLessThan(text.indexOf("Then the docs."));
});

test("thinking and edits keep their chronological places when a live turn folds", async () => {
  const work: AgentEntry[] = [
    { kind: "start", id: "start", turn: "t", at: 1000 },
    { kind: "thought", id: "before", turn: "t", at: 1100, text: "Before the edit", agent: alice },
    {
      kind: "tool",
      id: "write",
      turn: "t",
      at: 1200,
      title: "Write planets.md",
      toolKind: "edit",
      status: "completed",
      input: "Planets",
      agent: alice,
    },
    { kind: "thought", id: "after", turn: "t", at: 1300, text: "After the edit", agent: alice },
  ];
  const order = () =>
    buttons()
      .map((each) => each.textContent)
      .filter((text) => text === "Thinking" || text === "Write planets.md");
  await render(transcript({ entries: work, live: true }));
  await click(button(/Changed 1 file and thought 2 times/));
  expect(order()).toEqual(["Thinking", "Write planets.md", "Thinking"]);
  await render(
    transcript({
      entries: [
        ...work,
        { kind: "reply", id: "answer", turn: "t", at: 1400, text: "Done.", agent: alice },
        { kind: "turn", id: "t", at: 1500, outcome: "completed" },
      ],
    }),
  );
  await click(button(/Worked for/));
  expect(order()).toEqual(["Thinking", "Write planets.md", "Thinking"]);
});

test.each(["hidden evidence", "48 tests pass"])(
  "Find opens the folded work containing %s and returns focus on Escape",
  async (query) => {
    await render(transcript());
    const trigger = button(/Worked for/);
    trigger.focus();
    const field = await find(query);
    expect(container.querySelector('search [role="status"]')?.textContent).toBe("1 of 1");
    expect(button(/Worked for/).getAttribute("aria-expanded")).toBe("true");
    if (query === "48 tests pass")
      expect(button("npm test").getAttribute("aria-expanded")).toBe("true");
    await act(async () =>
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(container.querySelector("search")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  },
);

test("Find follows words as they stream in, the person's match staying current", async () => {
  const said = (text: string) =>
    [
      entries[0],
      entries[1],
      { kind: "reply", id: "answer", at: 2000, turn: "t", agent: alice, text },
    ] as AgentEntry[];
  await render(transcript({ entries: said("Checked: the suite passes."), live: true }));
  const status = () => container.querySelector('search [role="status"]')?.textContent;
  const field = await find("passes");
  expect(status()).toBe("1 of 1");
  await render(
    transcript({ entries: said("Checked: the suite passes. The build passes too."), live: true }),
  );
  expect(status()).toBe("1 of 2");
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(status()).toBe("2 of 2");
  await render(
    transcript({
      entries: said("Checked: the suite passes. The build passes too. Lint passes."),
      live: true,
    }),
  );
  expect(status()).toBe("2 of 3");
});

test("Find keeps the person's match as a command's output grows in the same line", async () => {
  const output = (text: string) =>
    [
      entries[0],
      entries[1],
      {
        ...(entries[3] as Extract<AgentEntry, { kind: "tool" }>),
        status: "in_progress",
        output: text,
      },
    ] as AgentEntry[];
  const where: ConversationPlace = { folds: new Map([["step:call", true]]) };
  await render(transcript({ entries: output("passes then passes"), live: true, where }));
  const status = () => container.querySelector('search [role="status"]')?.textContent;
  const field = await find("passes");
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(status()).toBe("2 of 2");
  await render(transcript({ entries: output("passes then passes plus more"), live: true, where }));
  expect(status()).toBe("2 of 2");
});

test("Find keeps the person's match as an earlier command's output grows", async () => {
  const running = entries[3] as Extract<AgentEntry, { kind: "tool" }>;
  const two = (first: string) =>
    [
      entries[0],
      entries[1],
      {
        ...running,
        id: "build",
        title: "npm run build",
        input: "npm run build",
        status: "in_progress",
        output: first,
      },
      { ...running, status: "in_progress", output: "passes then passes" },
    ] as AgentEntry[];
  const where: ConversationPlace = {
    folds: new Map([
      ["step:build", true],
      ["step:call", true],
    ]),
  };
  await render(transcript({ entries: two("prefix"), live: true, where }));
  const status = () => container.querySelector('search [role="status"]')?.textContent;
  const field = await find("passes");
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(status()).toBe("2 of 2");
  await render(transcript({ entries: two("prefix ".repeat(100)), live: true, where }));
  expect(status()).toBe("2 of 2");
});

test("Find keeps the person's match as a command redraws the text before it", async () => {
  const running = entries[3] as Extract<AgentEntry, { kind: "tool" }>;
  const two = (first: string, second: string) =>
    [
      entries[0],
      entries[1],
      {
        ...running,
        id: "build",
        title: "npm run build",
        input: "npm run build",
        status: "in_progress",
        output: first,
      },
      { ...running, status: "in_progress", output: second },
    ] as AgentEntry[];
  const where: ConversationPlace = {
    folds: new Map([
      ["step:build", true],
      ["step:call", true],
    ]),
  };
  const before = "prefix ".repeat(10);
  await render(transcript({ entries: two(before, "passes then passes"), live: true, where }));
  const status = () => container.querySelector('search [role="status"]')?.textContent;
  const field = await find("passes");
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(status()).toBe("2 of 2");
  // The earlier output shrinks as the selected one's line is drawn again longer.
  await render(
    transcript({
      entries: two(before.slice(12), "passes then passes\rnew prefix! passes then passes"),
      live: true,
      where,
    }),
  );
  expect(status()).toBe("2 of 2");
});

test("Ctrl+F on the page finds in the conversation of the window the person is in, and nowhere else", async () => {
  const press = (target: EventTarget) =>
    act(async () =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }),
      ),
    );
  const bars = () =>
    [...container.querySelectorAll("search")].map((bar) =>
      bar.closest('[role="dialog"]')?.getAttribute("aria-label"),
    );
  // A conversation alone on a page, focus on the page after a click on its words.
  await render(transcript());
  (document.activeElement as HTMLElement | null)?.blur();
  await press(document.body);
  expect(container.querySelector("search")).not.toBeNull();
  // Two windows: the page's key goes to the one the person is in; a field of
  // another window keeps its own.
  await render(
    <div>
      <div role="dialog" aria-label="Reading">
        {transcript()}
      </div>
      <div role="dialog" aria-label="Current" aria-current="true">
        {transcript()}
      </div>
      <div role="dialog" aria-label="Settings">
        <input aria-label="Name" />
      </div>
    </div>,
  );
  await press(document.body);
  expect(bars()).toEqual(["Current"]);
  const name = container.querySelector<HTMLInputElement>('input[aria-label="Name"]');
  if (!name) throw new Error("No field");
  name.focus();
  await press(name);
  expect(bars()).toEqual(["Current"]);
});

const message = (id: string, text: string): Extract<AgentEntry, { kind: "message" }> => ({
  kind: "message",
  id,
  at: 1,
  text,
  from: { kind: "matter" },
  delivery: { state: "accepted" },
});
const foldedMessages: {
  name: string;
  entries: AgentEntry[];
  query: string;
  expand: RegExp;
  host?: Partial<ConversationHost>;
}[] = [
  {
    name: "Matter's message",
    entries: [message("matter", "The workspace changed\n\nHidden system detail")],
    query: "Hidden system detail",
    expand: /^The workspace changed$/,
  },
  {
    name: "a quark's message",
    entries: [
      {
        ...message("quark", "A note arrived\n\nHidden quark detail"),
        quark: { id: "notes", title: "Notes" },
      },
    ],
    query: "Hidden quark detail",
    expand: /^A note arrived$/,
  },
  {
    name: "another agent's message",
    entries: [
      {
        ...message("agent", "Review complete\n\nHidden reviewer detail"),
        from: { kind: "agent", id: "reviewer", name: "Reviewer" },
      },
    ],
    query: "Hidden reviewer detail",
    expand: /^Reviewer/,
  },
  {
    name: "a completed checklist",
    entries: [
      ...entries.slice(0, 1),
      {
        kind: "plan",
        id: "checklist",
        at: 2,
        turn: "t",
        steps: [{ content: "Hidden checklist detail", status: "completed" }],
      },
      ...entries.slice(4),
    ],
    query: "Hidden checklist detail",
    expand: /Plan: 1 step done/,
  },
  {
    name: "an earlier proposal",
    entries: [
      ...entries.slice(0, 1),
      {
        kind: "proposal",
        id: "earlier-plan",
        at: 2,
        turn: "t",
        text: "Hidden proposal detail",
        state: "refined",
      },
      ...entries.slice(4),
    ],
    query: "Hidden proposal detail",
    expand: /^Earlier plan$/,
  },
  {
    name: "a task's card",
    entries: [
      {
        ...message("task-result", "Task done"),
        task: {
          id: "task",
          owner: { id: "notes", title: "Notes" },
          tool: "matter_notes_add",
          status: "done",
          card: {
            quark: { id: "notes", title: "Notes" },
            title: "Saved note",
            view: "result",
            revision: "v1",
            caller: { kind: "outside", session: "timeline-fixture" },
            call: "call-note",
            data: { input: {}, result: "Hidden task detail" },
          },
        },
      },
      // A newer task, so this one's card starts folded as an older one's does.
      {
        ...message("later-result", "Task done"),
        task: {
          id: "later",
          owner: { id: "notes", title: "Notes" },
          tool: "matter_notes_add",
          status: "done",
        },
      },
    ],
    query: "Hidden task detail",
    expand: /^Saved note$/,
    host: {
      card: (card) => <p>{card.data && "result" in card.data ? String(card.data.result) : ""}</p>,
    },
  },
];
const visibleText = (words: string) => {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (node.textContent?.includes(words) && !node.parentElement?.closest("[hidden]")) return true;
  return false;
};

test("a card with no call to sit under is a row of its own, named as a task's line, in view once its turn folds; a task's line draws only a card the conversation drew nowhere", async () => {
  const card = (call: string, result: string) => ({
    quark: { id: "notes", title: "Notes" },
    title: "Saved note",
    view: "result",
    revision: "v1",
    caller: { kind: "matter-agent" as const, address: "matter-agent" },
    call,
    data: { input: {}, result },
  });
  const notes = { id: "notes", title: "Notes" };
  const report = (id: string, call: string, result: string): AgentEntry => ({
    ...message(id, "Task done"),
    task: { id, owner: notes, tool: "matter_notes_add", status: "done", card: card(call, result) },
  });
  await render(
    transcript({
      entries: [
        entries[0] as AgentEntry,
        { kind: "start", id: "start", at: 1100, turn: "t" },
        {
          kind: "tool",
          id: "s:call_1",
          at: 1200,
          turn: "t",
          agent: alice,
          title: "matter_notes_add",
          status: "completed",
          mcp: { server: "matter", tool: "matter_notes_add" },
        },
        {
          kind: "card",
          id: "card:c1",
          at: 1300,
          turn: "t",
          agent: alice,
          owner: notes,
          tool: "matter_notes_add",
          card: card("c1", "Drawn in its row"),
        },
        {
          kind: "tool",
          id: "s:call_2",
          at: 1400,
          turn: "t",
          agent: alice,
          title: "matter_notes_add",
          status: "failed",
          mcp: { server: "matter", tool: "matter_notes_add" },
          ended: "The person declined the note.",
        },
        { kind: "reply", id: "answer", at: 2000, turn: "t", agent: alice, text: "Saved." },
        { kind: "turn", id: "t", at: 2100, outcome: "completed" },
        report("t-1", "c1", "Drawn twice"),
        report("t-2", "c9", "Drawn by its line"),
      ],
      setting: "hideAll",
      host: {
        card: (shown) => (
          <p>{shown.data && "result" in shown.data ? String(shown.data.result) : ""}</p>
        ),
        quarks: {
          icon: () => undefined,
          senderIcon: () => undefined,
          tool: (name) =>
            name === "matter_notes_add"
              ? { title: "Add a note", quark: "inst-notes", icon: undefined }
              : undefined,
        },
      },
    }),
  );
  // In view under the folded turn, open: named as a task's line names its tool.
  expect(visibleText("Notes · Add a note")).toBe(true);
  expect(visibleText("Drawn in its row")).toBe(true);
  // A running card's call that failed says why in its card's place.
  expect(visibleText("The person declined the note.")).toBe(true);
  // The task whose card the conversation drew draws it nowhere else; the other's line does.
  expect(named(/^Saved note$/)).toBeDefined();
  expect(buttons().filter((each) => each.textContent?.trim() === "Saved note")).toHaveLength(1);
  // The newest task's card starts open.
  expect(visibleText("Drawn by its line")).toBe(true);
  expect(visibleText("Drawn twice")).toBe(false);
});

test("Find counts a folded note's words once, and its numbers hold as notes open and grow", async () => {
  const notes = (first: string) => [message("first", first), message("second", "passes later")];
  await render(transcript({ entries: notes("passes summary\n\npasses detail") }));
  const status = () => container.querySelector('search [role="status"]')?.textContent;
  const next = () =>
    act(async () =>
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
  // The first note's line repeats its words: they count once, in full, and Find opens it.
  const field = await find("passes");
  expect(status()).toBe("1 of 3");
  expect(named(/^Matter/)?.getAttribute("aria-expanded")).toBe("true");
  await next();
  expect(status()).toBe("2 of 3");
  await next();
  expect(status()).toBe("3 of 3");
  // Words added to an earlier note leave the person's match where it is.
  await render(transcript({ entries: notes("passes summary\n\npasses detail, passes again") }));
  expect(status()).toBe("4 of 4");
});

test("a folded note's line reads a link as its words, which Find counts once", async () => {
  await render(
    transcript({
      entries: [
        message("links", "[release notes](https://example.com/releases) are out\n\nMore below"),
      ],
    }),
  );
  expect(button(/^release notes are out$/)).toBeDefined();
  expect(visibleText("https://example.com")).toBe(false);
  await find("release notes");
  expect(container.querySelector('search [role="status"]')?.textContent).toBe("1 of 1");
});

test("a conversation reopens at a message of the person's still waiting, where they left it", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(180);
  const waiting: AgentEntry = {
    ...message("waiting", "Check the release notes too"),
    delivery: { state: "queued", position: [1] },
  };
  const where: ConversationPlace = { folds: new Map(), scroll: { row: "waiting", above: 33 } };
  await render(transcript({ entries: [...entries, waiting], where }));
  expect(container.querySelector<HTMLElement>('[role="log"]')?.scrollTop).toBe(33);
  expect(named("Scroll to end")).toBeDefined();
});

test.each(foldedMessages)(
  "$name reopens as left, and Find reveals its hidden text",
  async (item) => {
    const where: ConversationPlace = { folds: new Map() };
    const show = () => transcript({ entries: item.entries, where, host: item.host });
    await render(show());
    expect(visibleText(item.query)).toBe(false);
    await click(button(item.expand));
    expect(visibleText(item.query)).toBe(true);
    await render(<div />);
    await render(show());
    expect(visibleText(item.query)).toBe(true);
    await render(<div />);
    where.folds.clear();
    await render(show());
    expect(visibleText(item.query)).toBe(false);
    await find(item.query);
    expect(container.querySelector('search [role="status"]')?.textContent).toBe("1 of 1");
    expect(visibleText(item.query)).toBe(true);
    await render(<div />);
    await render(show());
    expect(visibleText(item.query)).toBe(true);
  },
);

test("a long message can be opened, folded again, and opens on a Find match", async () => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(180);
  const message: AgentEntry = {
    kind: "message",
    id: "long",
    at: 1,
    from: { kind: "person" },
    delivery: { state: "accepted" },
    text: `${"A long message\n".repeat(30)}buried sentence`,
  };
  await render(transcript({ entries: [message] }));
  await click(button("Show full message"));
  expect(button("Show less").getAttribute("aria-expanded")).toBe("true");
  await click(button("Show less"));
  expect(button("Show full message").getAttribute("aria-expanded")).toBe("false");
  await find("buried sentence");
  expect(button("Show less").getAttribute("aria-expanded")).toBe("true");
});

test("a short message that Find opened offers nothing to show less of", async () => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(60);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(60);
  const message: AgentEntry = {
    kind: "message",
    id: "short",
    at: 1,
    from: { kind: "person" },
    delivery: { state: "accepted" },
    text: "A short message with a buried word",
  };
  await render(transcript({ entries: [message] }));
  await find("buried word");
  expect(container.querySelector('search [role="status"]')?.textContent).toBe("1 of 1");
  expect(container.querySelector(".conversation-user-more")).toBeNull();
});

test("a message shown whole is measured again when its row gets its width", async () => {
  const measures: Array<() => void> = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private watching = false;
      constructor(changed: () => void) {
        measures.push(() => {
          if (this.watching) changed();
        });
      }
      observe() {
        this.watching = true;
      }
      unobserve() {}
      disconnect() {
        this.watching = false;
      }
    },
  );
  // A row is first laid out narrow, where a short message wraps past the fold.
  const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(180);
  const message: AgentEntry = {
    kind: "message",
    id: "narrow-first",
    at: 1,
    from: { kind: "person" },
    delivery: { state: "accepted" },
    text: "A short message with a buried word",
  };
  await render(transcript({ entries: [message] }));
  await click(button("Show full message"));
  expect(button("Show less")).toBeDefined();
  height.mockReturnValue(180);
  // The bubble's own observer is the last one made: opening it made a new one.
  await act(async () => measures.at(-1)?.());
  expect(container.querySelector(".conversation-user-more")).toBeNull();
});

test("a finished answer offers Copy and Quote in its footer", async () => {
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  const quotes: string[] = [];
  await render(
    <ConversationTranscript
      entries={entries}
      name="Alice"
      onOpenLink={() => {}}
      onOpenAttachment={() => {}}
      onQuote={(text) => quotes.push(text)}
    />,
  );
  const copy = button("Copy Alice's answer");
  copy.focus();
  await click(copy);
  expect(copied).toEqual(["The change is ready."]);
  await click(button(/^Quote Alice's answer/));
  expect(quotes).toEqual(["The change is ready."]);
});

test("a command the person opened keeps its row, details and focus as it finishes", async () => {
  const running: AgentEntry = {
    ...(entries[3] as Extract<AgentEntry, { kind: "tool" }>),
    status: "in_progress",
    output: "1 test passed so far\n",
  };
  const working = [entries[0], entries[1], running] as AgentEntry[];
  await render(transcript({ entries: working, live: true }));
  const row = button("Running npm test");
  await click(row);
  row.focus();
  expect(container.textContent).toContain("1 test passed so far");
  await render(
    transcript({ entries: [entries[0], entries[1], entries[3]] as AgentEntry[], live: true }),
  );
  expect(button("npm test")).toBe(row);
  expect(document.activeElement).toBe(row);
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("48 tests pass");
  // The next call starts beside it: the two read as one run, and it stays its row.
  const next: AgentEntry = {
    ...running,
    id: "lint",
    at: 1400,
    title: "npm run lint",
    input: "npm run lint",
  };
  await render(
    transcript({ entries: [entries[0], entries[1], entries[3], next] as AgentEntry[], live: true }),
  );
  expect(button("Running npm run lint")).toBeDefined();
  expect(button("npm test")).toBe(row);
  expect(document.activeElement).toBe(row);
  // The person opens the second as it runs; it ends beside a command alike,
  // which would make the two one "Ran 2 commands" row, and stays theirs.
  const lint = button("Running npm run lint");
  await click(lint);
  lint.focus();
  const ran = { ...next, status: "completed" as const, output: "No problems\n" } as AgentEntry;
  await render(
    transcript({ entries: [entries[0], entries[1], entries[3], ran] as AgentEntry[], live: true }),
  );
  expect(button("npm run lint")).toBe(lint);
  expect(document.activeElement).toBe(lint);
  expect(lint.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("No problems");
  // Closed, it joins the commands alike.
  await click(lint);
  await click(row);
  await render(
    transcript({ entries: [entries[0], entries[1], entries[3], ran] as AgentEntry[], live: true }),
  );
  expect(named(/Ran 2 commands/)).toBeDefined();
});

test("a turn that only answered says it works while it runs, and has no line once it answered", async () => {
  const replyOnly = [entries[0], entries[1], entries[4]] as AgentEntry[];
  await render(transcript({ entries: replyOnly, live: true }));
  expect(container.textContent).toContain("Working for");
  await render(transcript({ entries: [...replyOnly, entries[5]] as AgentEntry[] }));
  expect(container.textContent).toContain("The change is ready.");
  expect(container.textContent).not.toContain("Worked for");
});

test("Zen shows answers only: a failure its completed turn got past folds out of sight, one in a stopped turn stays to open", async () => {
  const failed: AgentEntry = {
    kind: "tool",
    id: "failed",
    at: 1400,
    turn: "t",
    agent: alice,
    title: "Check failed",
    status: "failed",
    toolKind: "execute",
    output: "Missing dependency",
  };
  const withFailure = [...entries.slice(0, 4), failed, ...entries.slice(4)];
  await render(transcript({ entries: withFailure, setting: "zen" }));
  expect(named("npm test")).toBeUndefined();
  expect(named("Check failed")).toBeUndefined();
  const stopped = withFailure.map((entry) =>
    entry.kind === "turn" ? { ...entry, outcome: "cancelled" as const } : entry,
  ) as AgentEntry[];
  await render(transcript({ entries: stopped, setting: "zen" }));
  await click(button(/Check failed/));
  expect(container.textContent).toContain("Missing dependency");
});

test("Run is on finished shell blocks in an agent's own answer while Matter's page can run one, in the conversation's folder, and says why it didn't", async () => {
  const code = "printf 'hello world'";
  const fence = "\u0060\u0060\u0060";
  const answer: AgentEntry = {
    kind: "reply",
    id: "code",
    at: 1,
    turn: null,
    // A shell block, one in another language, and a shell block still being written.
    text: `${fence}sh\n${code}\n${fence}\n\n${fence}ts\nconst n = 1;\n${fence}\n\n${fence}sh\nls`,
  };
  const owner = { kind: "matter" } as const;
  const ran: unknown[] = [];
  const runShell: ConversationHost["runShell"] = async (source, where) => {
    ran.push([source, where]);
    throw matterFailureOf({ code: "SHELL_REFUSED", message: "There's no folder at /gone." });
  };
  const runs = () => buttons().filter((item) => item.getAttribute("aria-label") === "Run");
  // Nothing runs shell code: no block offers it.
  await render(transcript({ entries: [answer], owner }));
  expect(runs()).toHaveLength(0);
  // No conversation whose folder it would run in: none either.
  await render(transcript({ entries: [answer], host: { runShell } }));
  expect(runs()).toHaveLength(0);
  // A message is never offered to run: not the person's own, and not one
  // another agent sent, whose words would otherwise carry a button that acts.
  const told = (
    id: string,
    from: Extract<AgentEntry, { kind: "message" }>["from"],
  ): AgentEntry => ({
    kind: "message",
    id,
    at: 1,
    text: `${fence}sh\n${code}\n${fence}`,
    from,
    delivery: { state: "accepted", turn: "t" },
  });
  await render(
    transcript({
      entries: [
        told("mine", { kind: "person" }),
        told("theirs", { kind: "agent", id: "reviewer", name: "Reviewer" }),
      ],
      owner,
      host: { runShell },
    }),
  );
  expect(container.textContent).toContain(code);
  expect(runs()).toHaveLength(0);
  await render(transcript({ entries: [answer], owner, host: { runShell } }));
  expect(runs()).toHaveLength(1);
  await click(button("Run"));
  expect(ran).toEqual([[code, owner]]);
  // Words written with Windows line endings run as the lines they show.
  ran.length = 0;
  await render(
    transcript({
      entries: [{ ...answer, id: "crlf", text: `${fence}sh\r\necho one\r\necho two\r\n${fence}` }],
      owner,
      host: { runShell },
    }),
  );
  await click(button("Run"));
  expect(ran).toEqual([["echo one\necho two", owner]]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "There's no folder at /gone.",
  );
});

test("a block's Wrap is kept with what the person opened in the conversation, and stays its own as more words arrive", async () => {
  const fence = "\u0060\u0060\u0060";
  const words = `${fence}ts\nconst a = 1;\n${fence}\n\nThen:\n\n${fence}ts\nconst b = 2;\n${fence}`;
  const answer = (text: string): AgentEntry => ({
    kind: "reply",
    id: "code",
    at: 1,
    turn: null,
    text,
  });
  const owner = { kind: "matter" } as const;
  const draw = (text: string) =>
    render(transcript({ entries: [answer(text)], owner, where: conversationPlace(HERE, owner) }));
  const wraps = () => buttons().filter((item) => item.getAttribute("aria-label") === "Wrap");
  // What the stylesheet wraps a block by: its own Wrap pressed.
  const pressed = () => wraps().map((item) => item.getAttribute("aria-pressed"));
  await draw(words);
  expect(pressed()).toEqual(["false", "false"]);
  const second = wraps()[1];
  if (!second) throw new Error("No second block");
  await click(second);
  expect(pressed()).toEqual(["false", "true"]);
  // A link's definition arriving makes Markdown read the whole answer as one
  // part: the block is still the same place in the answer's words.
  await draw(`${words}\n\nSee [the docs][ref].\n\n[ref]: https://example.com`);
  expect(pressed()).toEqual(["false", "true"]);
  // Drawn again, as when the window reopens, it reads as the person left it.
  await act(async () => root.unmount());
  root = createRoot(container);
  await draw(words);
  expect(pressed()).toEqual(["false", "true"]);
});

test("Wrap on a block in the person's own message is kept too", async () => {
  const fence = "\u0060\u0060\u0060";
  const said: AgentEntry = {
    kind: "message",
    id: "mine",
    at: 1,
    text: `Run this:\n\n${fence}sh\necho one && echo two\n${fence}`,
    from: { kind: "person" },
    delivery: { state: "accepted", turn: "t" },
  };
  const owner = { kind: "matter" } as const;
  const draw = () =>
    render(transcript({ entries: [said], owner, where: conversationPlace(HERE, owner) }));
  const wrap = () => button("Wrap");
  await draw();
  expect(wrap().getAttribute("aria-pressed")).toBe("false");
  await click(wrap());
  expect(wrap().getAttribute("aria-pressed")).toBe("true");
  await act(async () => root.unmount());
  root = createRoot(container);
  await draw();
  expect(wrap().getAttribute("aria-pressed")).toBe("true");
});

test("saved folds and a scroll anchor reopen after Matter starts again", async () => {
  vi.useFakeTimers();
  const owner = { kind: "matter" } as const;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(180);
  const show = () => (
    <ConversationTranscript
      entries={entries}
      name="Alice"
      where={conversationPlace(HERE, owner)}
      onOpenLink={() => {}}
      onOpenAttachment={() => {}}
    />
  );
  await render(show());
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("No conversation");
  await click(button(/Worked for/));
  // The person reads up, by the wheel.
  await act(async () => {
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
    log.scrollTop = 66;
    log.dispatchEvent(new Event("scroll"));
  });
  await act(async () => vi.advanceTimersByTime(PLACE_WRITE_MS));
  await render(<div />);
  // A new window: only what window storage kept.
  releaseKeys();
  forgetConversations();
  await render(show());
  expect(container.querySelector<HTMLElement>('[role="log"]')?.scrollTop).toBe(66);
  expect(button(/Worked for/).getAttribute("aria-expanded")).toBe("true");
});

test("Find searches all earlier turns while the browser reports a scroll at the end", async () => {
  const many = Array.from({ length: 30 }, (_, index) =>
    entries.map(
      (entry) =>
        ({
          ...entry,
          id: `${index}:${entry.id}`,
          ...("turn" in entry ? { turn: `${index}:t` } : {}),
          ...(entry.kind === "message"
            ? { delivery: { state: "accepted" as const, turn: `${index}:t` } }
            : {}),
        }) as AgentEntry,
    ),
  ).flat();
  await render(transcript({ entries: many }));
  const field = await find("48 tests pass");
  const log = container.querySelector<HTMLElement>('[role="log"]');
  await act(async () => log?.dispatchEvent(new Event("scroll")));
  // Querying again after the scroll finds the whole history, not only the last forty rows.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      "tests pass",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.querySelector('search [role="status"]')?.textContent).toBe("1 of 30");
});

test("Find keeps a 400-turn conversation bounded", async () => {
  const count = 400;
  const many = Array.from({ length: count }, (_, index) => {
    const copy = (entry: AgentEntry, suffix = "") =>
      ({
        ...entry,
        id: `${index}:${entry.id}${suffix}`,
        ...("turn" in entry ? { turn: `${index}:t` } : {}),
        ...(entry.kind === "message"
          ? { delivery: { state: "accepted" as const, turn: `${index}:t` } }
          : {}),
      }) as AgentEntry;
    return [
      ...entries.slice(0, 3).map((entry) => copy(entry)),
      ...Array.from({ length: 6 }, (_, command) => copy(entries[3] as AgentEntry, String(command))),
      ...entries.slice(4).map((entry) => copy(entry)),
    ];
  }).flat();
  await render(transcript({ entries: many }));
  await find("48 tests pass");
  const nodes = document.querySelectorAll("*").length;
  expect(container.querySelector('search [role="status"]')?.textContent).toBe(`1 of ${count * 6}`);
  expect(nodes).toBeLessThan(2000);
});

test.each(["hideAll", "hideSuccessful"] as const)(
  "%s draws no line over a turn whose every step it hides",
  async (setting) => {
    const toolsOnly = entries.filter((entry) => entry.kind !== "thought");
    await render(transcript({ entries: toolsOnly, setting }));
    expect(container.textContent).toContain("The change is ready.");
    expect(container.textContent).not.toContain("Worked for");
  },
);

test("Hide successful keeps a failed tool available", async () => {
  const failed = {
    ...(entries[3] as Extract<AgentEntry, { kind: "tool" }>),
    id: "failed-command",
    status: "failed" as const,
    title: "Check failed",
    output: "Missing dependency",
    input: undefined,
  };
  await render(
    transcript({
      entries: [entries[0], entries[1], failed, entries[4], entries[5]] as AgentEntry[],
      setting: "hideSuccessful",
    }),
  );
  // Its turn got past it: it folds with the rest, and opens there.
  // The line counts failed attempts; the step's own row opens to why.
  const line = button(/Worked for/);
  expect(line.textContent).toContain("1 failed attempt");
  await click(line);
  const step = buttons().find(
    (each) => each !== line && each.textContent?.includes("Check failed"),
  );
  if (!step) throw new Error("No failed step");
  await click(step);
  expect(container.textContent).toContain("Missing dependency");
});

test("Find reveals a Range when its fold mounts and never reveals the previous selection", async () => {
  await render(transcript());
  const log = container.querySelector<HTMLElement>('[role="log"]');
  if (!log) throw new Error("No transcript");
  const current = findGeometry(log, (range) => (range.toString() === "48 tests pass" ? 900 : 1500));
  log.scrollTop = 0;
  await find("48 tests pass");
  expect(current().toString()).toBe("48 tests pass");
  expect(log.scrollTop).toBe(840);
  await find("hidden evidence");
  expect(current().toString()).toBe("hidden evidence");
  expect(log.scrollTop).toBe(1440);
});

test("twenty running steps show one counted line naming the live step, and open in their ended order", async () => {
  await render(transcript({ entries: twentySteps(), live: true }));
  const line = button(RUNNING_STEP_LINE);
  expect(line.getAttribute("aria-expanded")).toBe("false");
  expect(named("Thinking")).toBeUndefined();
  expect(named("Read note-01.md")).toBeUndefined();
  await click(line);
  const order = () =>
    buttons()
      .map((item) => item.textContent?.trim())
      .filter((text) => text === "Thinking" || /^Read note-\d\d\.md$/.test(text ?? ""));
  const opened = order();
  expect(opened).toEqual(
    Array.from({ length: 20 }, (_, index) => [
      `Read note-${String(index + 1).padStart(2, "0")}.md`,
      ...(index === 19 ? [] : ["Thinking"]),
    ]).flat(),
  );
  await render(transcript({ entries: finishSteps() }));
  await click(button(/Worked for/));
  expect(order()).toEqual(opened);
});

test("Find opens a thought inside a running counted line", async () => {
  await render(transcript({ entries: twentySteps(), live: true }));
  await find("Now read note-09.md");
  expect(button(RUNNING_STEP_LINE).getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("Now read note-09.md");
  expect(
    buttons().filter(
      (item) => item.textContent === "Thinking" && item.getAttribute("aria-expanded") === "true",
    ),
  ).toHaveLength(1);
});

test("Hide successful, Hide all and Zen keep their meaning during a long running turn", async () => {
  const work = twentySteps();
  await render(transcript({ entries: work, live: true, setting: "hideSuccessful" }));
  expect(button("Thought 19 times · Read note-20.md").getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).not.toContain("Read 19 files");
  await render(transcript({ entries: work, live: true, setting: "hideAll" }));
  expect(named(/Read note-/)).toBeUndefined();
  expect(buttons().filter((item) => item.textContent === "Thinking")).toHaveLength(1);
  await render(transcript({ entries: work, live: true, setting: "zen" }));
  expect(named(/Read note-|Thought 19/)).toBeUndefined();
  expect(buttons().filter((item) => item.textContent === "Thinking")).toHaveLength(0);
  expect(container.textContent).not.toContain("Working for");
});

test("a step opened before thoughts arrive keeps its details and focus as the run grows", async () => {
  const work = twentySteps();
  await render(transcript({ entries: work.slice(0, 3), live: true }));
  const first = button("Read note-01.md");
  await click(first);
  first.focus();
  await render(transcript({ entries: work.slice(0, 4), live: true }));
  expect(button("Read note-01.md")).toBe(first);
  expect(document.activeElement).toBe(first);
  expect(button("Thinking").getAttribute("aria-expanded")).toBe("false");
  expect(named("Thought")).toBeUndefined();
  await render(transcript({ entries: work.slice(0, 6), live: true }));
  expect(button("Read note-01.md")).toBe(first);
  expect(document.activeElement).toBe(first);
  expect(first.getAttribute("aria-expanded")).toBe("true");
});

test("an agent's words stay between two counted live work lines", async () => {
  const work = twentySteps();
  const at = work.findIndex((entry) => entry.id === "read-10") + 1;
  work.splice(at, 0, {
    kind: "reply",
    id: "said",
    at: 1220,
    turn: "t",
    agent: alice,
    text: "Half the files are counted.",
  });
  await render(transcript({ entries: work, live: true }));
  expect(buttons().filter((item) => /Read \d+ files/.test(item.textContent ?? ""))).toHaveLength(2);
  expect(container.textContent).toContain("Half the files are counted.");
  expect(named("Read note-01.md")).toBeUndefined();
  expect(named("Thinking")).toBeUndefined();
});

test("stopped calls with nothing run keep named rows instead of an empty count", async () => {
  const work = twentySteps()
    .filter((entry) => entry.kind !== "thought")
    .slice(0, 4)
    .map((entry) => (entry.kind === "tool" ? { ...entry, status: "interrupted" as const } : entry));
  work.push({ kind: "turn", id: "t", at: 1500, outcome: "cancelled" });
  await render(transcript({ entries: work }));
  expect(named("Read note-01.md")).toBeDefined();
  expect(named("Read note-02.md")).toBeDefined();
  expect(
    buttons().every((item) => (item.getAttribute("aria-label") || item.textContent)?.trim()),
  ).toBe(true);
});

test("Find reaches a thought after a waiting step splits the running line", async () => {
  const work = twentySteps().map((entry) =>
    entry.kind === "tool" && entry.id === "read-10"
      ? { ...entry, status: "in_progress" as const }
      : entry,
  );
  await render(
    transcript({
      entries: work,
      live: true,
      requests: [
        {
          kind: "approval",
          owner: { kind: "matter" },
          approval: {
            id: "wait",
            call: "read-10",
            askedAt: 1300,
            title: "Read note-10.md",
            options: [],
          },
        },
      ],
    }),
  );
  expect(container.textContent).toContain("Read note-10.md");
  await find("Now read note-15.md");
  expect(container.textContent).toContain("Now read note-15.md");
});

test("Find reaches a thought after a step the person kept open", async () => {
  const work = twentySteps();
  await render(transcript({ entries: work.slice(0, 3), live: true }));
  await click(button("Read note-01.md"));
  await render(transcript({ entries: work, live: true }));
  await find("Now read note-15.md");
  expect(container.textContent).toContain("Now read note-15.md");
});
