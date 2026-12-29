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
import { conversationHost } from "./bridge-fixture.ts";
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
    host?: Partial<ConversationHost>;
  } = {},
) {
  return (
    <ConversationHostContext.Provider
      value={{ ...conversationHost(options.host), toolCalls: options.setting ?? "showAll" }}
    >
      <ConversationTranscript
        entries={options.entries ?? entries}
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

test("End goes to the latest from up the conversation, and stays with a pane clicked beside it", async () => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(180);
  const beside = document.createElement("p");
  beside.textContent = "A pane beside the conversation";
  document.body.append(beside);
  try {
    await render(
      <ConversationTranscript
        entries={entries}
        name="Alice"
        onOpenLink={() => {}}
        onOpenAttachment={() => {}}
      />,
    );
    const log = container.querySelector<HTMLElement>('[role="log"]');
    if (!log) throw new Error("No conversation");
    const readUp = () =>
      act(async () => {
        log.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
        log.scrollTop = 66;
        log.dispatchEvent(new Event("scroll"));
      });
    const end = async () => {
      const key = new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true });
      await act(async () => document.body.dispatchEvent(key));
      return key.defaultPrevented;
    };
    await readUp();
    document.getSelection()?.collapse(beside.firstChild, 2);
    expect(await end()).toBe(false);
    document.getSelection()?.collapse(log, 0);
    expect(await end()).toBe(true);
  } finally {
    document.getSelection()?.removeAllRanges();
    beside.remove();
  }
});

const textNode = (words: string) => {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (
      node.textContent?.includes(words) &&
      !node.parentElement?.closest('[hidden], [aria-live="polite"]')
    )
      return node;
  throw new Error(`No visible text ${words}`);
};
const precedes = (first: Node, second: Node) =>
  Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

test("a finished turn with a done plan draws the plan's line before its final answer, opens it in place, and leaves live or unfinished plans last", async () => {
  const doneSteps = [
    { content: "Import the certificate", status: "completed" as const },
    { content: "Run the release build", status: "completed" as const },
  ];
  const openSteps = [
    { content: "Import the certificate", status: "completed" as const },
    { content: "Run the release build", status: "in_progress" as const },
  ];
  const turnWith = (
    id: string,
    steps: typeof doneSteps | typeof openSteps,
    ended: boolean,
  ): AgentEntry[] => [
    entries[0] as AgentEntry,
    { kind: "start", id: "start", at: 1100, turn: "t" },
    { kind: "plan", id, at: 1150, turn: "t", agent: alice, steps },
    entries[3] as AgentEntry,
    {
      kind: "reply",
      id: "answer",
      at: 2000,
      turn: "t",
      agent: alice,
      text: "The release build passed.",
    },
    ...(ended ? [{ kind: "turn" as const, id: "t", at: 2100, outcome: "completed" as const }] : []),
  ];

  // Finished turn with a done plan: folded line sits before the final answer, and opens in place.
  await render(transcript({ entries: turnWith("plan-done", doneSteps, true) }));
  const line = button(/Plan: 2 steps done/);
  expect(precedes(line, textNode("The release build passed."))).toBe(true);
  await click(line);
  const openedPlan = container.querySelector('section[aria-label="Plan"]');
  if (!openedPlan) throw new Error("No open plan");
  expect(precedes(openedPlan, textNode("The release build passed."))).toBe(true);

  // Live turn with a done plan: stays last, after the answer.
  await render(transcript({ entries: turnWith("plan-live-done", doneSteps, false), live: true }));
  expect(precedes(textNode("The release build passed."), button(/Plan: 2 steps done/))).toBe(true);

  // Live turn with an unfinished (open) plan: stays last, after the answer.
  await render(transcript({ entries: turnWith("plan-live-open", openSteps, false), live: true }));
  const livePlan = container.querySelector('section[aria-label="Plan"]');
  if (!livePlan) throw new Error("No live plan");
  expect(precedes(textNode("The release build passed."), livePlan)).toBe(true);

  // Finished turn whose plan is still open (not done): stays last, after the answer.
  await render(transcript({ entries: turnWith("plan-open", openSteps, true) }));
  const unfinishedPlan = container.querySelector('section[aria-label="Plan"]');
  if (!unfinishedPlan) throw new Error("No unfinished plan");
  expect(precedes(textNode("The release build passed."), unfinishedPlan)).toBe(true);
});

test("the agent's prose carries its own prose class while live and after, apart from the person's message, thoughts and proposed plans", async () => {
  const withProposal: AgentEntry[] = [
    entries[0] as AgentEntry,
    { kind: "start", id: "start", at: 1100, turn: "t" },
    entries[2] as AgentEntry,
    {
      kind: "proposal",
      id: "prop-1",
      at: 1500,
      turn: "t",
      agent: alice,
      text: "Proposed plan steps.",
      state: "open",
    },
    entries[4] as AgentEntry,
  ];
  const proseOf = (words: string) => textNode(words).parentElement?.closest(".conversation-prose");

  // Live turn: the agent's reply is prose; the person's bubble, thought and proposal are not.
  await render(transcript({ entries: withProposal, live: true }));
  expect(proseOf("The change is ready.")).not.toBeNull();
  expect(proseOf("Please check the change")).toBeNull();
  expect(proseOf("Proposed plan steps.")).toBeNull();
  await click(button("Thinking"));
  expect(proseOf("Consider the hidden evidence")).toBeNull();

  // Finished turn: the agent's reply keeps the same prose class.
  await render(
    transcript({
      entries: [...withProposal, { kind: "turn", id: "t", at: 2100, outcome: "completed" }],
    }),
  );
  expect(proseOf("The change is ready.")).not.toBeNull();
  expect(proseOf("Please check the change")).toBeNull();
  expect(proseOf("Proposed plan steps.")).toBeNull();
});

test("a turn's work keeps its place when the turn ends with a done plan: only the closing words move under the plan's line", async () => {
  const steps = [{ content: "Run the release build", status: "completed" as const }];
  const turn = (ended: boolean): AgentEntry[] => [
    entries[0] as AgentEntry,
    { kind: "start", id: "start", at: 1100, turn: "t" },
    { kind: "reply", id: "first", at: 1120, turn: "t", agent: alice, text: "I'll run the build." },
    { kind: "plan", id: "plan", at: 1150, turn: "t", agent: alice, steps },
    // A picture it made keeps its call in view, out of the fold, after the turn ends.
    {
      ...(entries[3] as Extract<AgentEntry, { kind: "tool" }>),
      images: [{ id: "chart", type: "image/png", made: true }],
    },
    { kind: "reply", id: "answer", at: 2000, turn: "t", agent: alice, text: "The build passed." },
    ...(ended ? [{ kind: "turn" as const, id: "t", at: 2100, outcome: "completed" as const }] : []),
  ];
  const drawnEntries = () =>
    new Map(
      [...container.querySelectorAll<HTMLElement>(".conversation-agent [data-entry]")].map(
        (element) => [element.dataset.entry, element] as const,
      ),
    );

  await render(transcript({ entries: turn(false), live: true }));
  const before = drawnEntries();
  await render(transcript({ entries: turn(true) }));
  const after = drawnEntries();

  const line = button(/Plan: 1 step done/);
  const answer = textNode("The build passed.");
  expect(precedes(line, answer)).toBe(true);
  // What was drawn above the closing words is the same element after the end.
  const kept = [...after].filter(
    ([entry, element]) => before.has(entry) && precedes(element, line),
  );
  expect(kept.length).toBeGreaterThan(0);
  for (const [entry, element] of kept) expect(element).toBe(before.get(entry));
});

test("the closing words stay the same element when the turn ends with a done plan, so a selection in them holds", async () => {
  const steps = [{ content: "Run the release build", status: "completed" as const }];
  const turn = (ended: boolean): AgentEntry[] => [
    entries[0] as AgentEntry,
    { kind: "start", id: "start", at: 1100, turn: "t" },
    { kind: "plan", id: "plan", at: 1150, turn: "t", agent: alice, steps },
    // A picture it made keeps its call in view, out of the fold, after the turn ends.
    {
      ...(entries[3] as Extract<AgentEntry, { kind: "tool" }>),
      images: [{ id: "chart", type: "image/png", made: true }],
    },
    { kind: "reply", id: "answer", at: 2000, turn: "t", agent: alice, text: "The build passed." },
    ...(ended ? [{ kind: "turn" as const, id: "t", at: 2100, outcome: "completed" as const }] : []),
  ];
  const closing = () => {
    const found = container.querySelector<HTMLElement>('.conversation-agent [data-entry="answer"]');
    if (!found) throw new Error("No closing words");
    return found;
  };

  await render(transcript({ entries: turn(false), live: true }));
  const words = closing();
  const removed: Node[] = [];
  const watch = new MutationObserver((records) => {
    for (const record of records) removed.push(...record.removedNodes);
  });
  watch.observe(container, { childList: true, subtree: true });
  await render(transcript({ entries: turn(true) }));
  watch.disconnect();

  expect(precedes(button(/Plan: 1 step done/), textNode("The build passed."))).toBe(true);
  expect(closing()).toBe(words);
  // Never taken out of the page in between, as moving it would.
  expect(removed.filter((node) => node === words || node.contains(words))).toEqual([]);
});

const manyTurns = (count: number): AgentEntry[] =>
  Array.from({ length: count }, (_, i) => [
    {
      kind: "message" as const,
      id: `q${i}`,
      at: i * 1000,
      text: `Question ${i}`,
      from: { kind: "person" as const },
      delivery: { state: "accepted" as const, turn: `t${i}` },
    },
    { kind: "start" as const, id: `s${i}`, at: i * 1000 + 1, turn: `t${i}` },
    {
      kind: "reply" as const,
      id: `r${i}`,
      at: i * 1000 + 2,
      turn: `t${i}`,
      agent: alice,
      text: `Answer ${i}`,
    },
    { kind: "turn" as const, id: `t${i}`, at: i * 1000 + 3, outcome: "completed" as const },
  ]).flat();

test("a new message arriving mid-fill keeps the first kept tail row mounted", async () => {
  vi.useFakeTimers();
  const list = manyTurns(100);
  const where: ConversationPlace = { folds: new Map(), scroll: { row: "q0", above: 0 } };
  await render(transcript({ entries: list, where }));
  const firstTail = container.querySelector<HTMLElement>('[data-row="q80"]');
  expect(firstTail).not.toBeNull();

  await render(
    transcript({
      entries: [
        ...list,
        {
          kind: "message",
          id: "q100",
          at: 100_000,
          text: "Question 100",
          from: { kind: "person" },
          delivery: { state: "accepted", turn: "t100" },
        },
        { kind: "start", id: "s100", at: 100_001, turn: "t100" },
        { kind: "reply", id: "r100", at: 100_002, turn: "t100", agent: alice, text: "Answer 100" },
        { kind: "turn", id: "t100", at: 100_003, outcome: "completed" },
      ],
      where,
    }),
  );
  expect(container.querySelector<HTMLElement>('[data-row="q80"]')).toBe(firstTail);
});

test("an unfilled gap holds its height with an aria-hidden spacer that shrinks and disappears as slices fill", async () => {
  vi.useFakeTimers();
  // As Chromium says it; the test's own page takes any font.
  const supports = (name: string) => name === "overflow-anchor";
  vi.stubGlobal("CSS", { escape: CSS.escape, supports });
  const list = manyTurns(100);
  const where: ConversationPlace = { folds: new Map(), scroll: { row: "q0", above: 0 } };
  await render(transcript({ entries: list, where }));
  const content = container.querySelector<HTMLElement>(".conversation-content");
  if (!content) throw new Error("No content");
  const spacer = () =>
    [...content.children].find(
      (child): child is HTMLElement =>
        child.getAttribute("aria-hidden") === "true" && !child.hasAttribute("data-row"),
    );

  const first = spacer();
  expect(first).toBeDefined();
  const height0 = Number.parseFloat(first?.style.height ?? "0");
  expect(height0).toBeGreaterThan(10_000);
  expect(first?.textContent).toBe("");

  await act(async () => vi.advanceTimersByTime(20));
  const height1 = Number.parseFloat(spacer()?.style.height ?? "0");
  expect(height1).toBeGreaterThan(0);
  expect(height1).toBeLessThan(height0);

  for (let i = 0; i < 30; i++) await act(async () => vi.advanceTimersByTime(20));
  expect(spacer()).toBeUndefined();
  expect(content.querySelectorAll(":scope > [data-row]").length).toBe(200);
});
