// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { findRows } from "../src/ui/conversation/find.ts";
import { rowsOf } from "../src/ui/conversation/flow.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import { ConversationTranscript } from "../src/ui/conversation/Transcript.tsx";
import { conversationHost } from "./bridge-fixture.ts";
import { findGeometry, searchFor } from "./find-highlight-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
const tool = (
  id: string,
  toolKind: NonNullable<Extract<AgentEntry, { kind: "tool" }>["toolKind"]>,
): Extract<AgentEntry, { kind: "tool" }> => ({
  kind: "tool",
  id,
  at: 1,
  turn: "t",
  title: `${toolKind} fixture`,
  toolKind,
  status: "completed",
  input: `literal_${toolKind}_**stars**`,
  output: `\u001b[32moutput_${toolKind}\u001b[0m`,
});
const fixtures: Record<string, AgentEntry[]> = {
  user: [
    {
      kind: "message",
      id: "user",
      at: 0,
      text: "Person **message**",
      from: { kind: "person" },
      delivery: { state: "accepted", turn: "t" },
      context: [
        { kind: "file", path: "/tmp/path-chip" },
        { kind: "text", title: "Quote", text: "Quoted passage\nHidden quote", source: "absent" },
      ],
      attachments: [{ id: "file", name: "attachment.txt" }],
    },
  ],
  answer: [
    {
      kind: "reply",
      id: "reply",
      at: 1,
      turn: "t",
      text: "# Heading\n\nEscaped \\*asterisk\\* &amp; **emphasis** [linked words](https://hidden.example)\n\n```ts\nconst code = `literal **marks**`;\n```\n\n| Column | Value |\n| --- | --- |\n| cell | table |\n\n> [!WARNING]\n> Callout content",
    },
  ],
  tools: [
    { kind: "start", id: "tools-start", at: 0, turn: "t" },
    tool("read", "read"),
    tool("edit", "edit"),
    tool("delete", "delete"),
    tool("execute", "execute"),
    tool("search", "search"),
    tool("fetch", "fetch"),
    tool("other", "other"),
    tool("move", "move"),
    tool("think", "think"),
    { kind: "thought", id: "thought", at: 1, turn: "t", text: "Hidden **thinking**" },
    {
      ...tool("diff", "edit"),
      diffs: [{ path: "/tmp/changed.ts", before: "old_diff_word", after: "new_diff_word" }],
      locations: [
        { path: "/tmp/first", line: 4 },
        { path: "/tmp/second", line: 7 },
      ],
    },
    { kind: "reply", id: "tools-answer", at: 2, turn: "t", text: "Final tool answer" },
    { kind: "turn", id: "t", at: 3, outcome: "completed" },
  ],
  plan: [
    { kind: "reply", id: "plan-reply", at: 0, turn: "t", text: "Reply beside the checklist" },
    {
      kind: "plan",
      id: "plan",
      at: 1,
      turn: "t",
      steps: [{ content: "Checklist content", status: "completed" }],
    },
    {
      kind: "proposal",
      id: "proposal",
      at: 2,
      turn: "t",
      state: "implemented",
      text: "Proposed **work**",
    },
  ],
  subagent: [
    {
      ...tool("sub", "other"),
      subagent: { description: "Survey the repository", state: "done", summary: "Unique summary" },
    },
  ],
  answerCard: [
    {
      kind: "answer",
      id: "answer-card",
      at: 1,
      turn: "t",
      decision: "allow_once",
      note: "Answer note",
    },
  ],
  note: [
    {
      kind: "message",
      id: "note",
      at: 1,
      text: "A folded **note**\n\nFull content",
      data: "raw **data**",
      from: { kind: "matter" },
      delivery: { state: "accepted", turn: "t" },
    },
  ],
  asked: [
    {
      kind: "asked",
      id: "asked",
      at: 1,
      turn: "t",
      reply: {
        kind: "answered",
        answers: [
          { question: "Which quark?", chose: ["Shipped This Week", "Review Queue"] },
          { question: "Anything else?", chose: [], said: "Keep it small" },
        ],
      },
    },
    {
      kind: "asked",
      id: "declined",
      at: 2,
      turn: "t",
      reply: { kind: "declined", questions: ["Which colour?"] },
    },
  ],
  page: [
    {
      kind: "page",
      id: "page",
      at: 1,
      turn: "t",
      title: "Page title",
      html: "<p>Guest frame</p>",
      height: 100,
    },
  ],
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const queries = {
  user: ["message", "path", "attachment"],
  answer: ["a", "emphasis", "literal", "cell"],
  tools: ["output", "literal", "diff_word", "thinking"],
  plan: ["Checklist", "Proposed"],
  subagent: ["repository"],
  answerCard: ["note"],
  note: ["note", "data"],
  asked: ["quark", "Shipped", "small", "declined"],
  page: ["Page"],
} satisfies Record<keyof typeof fixtures, string[]>;
for (const [name, entries] of Object.entries(fixtures))
  test(`Find highlights and reveals every selection in the ${name} fixture`, async () => {
    layoutStubs();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <ConversationTranscript
            entries={entries}
            name="Agent"
            onOpenLink={() => {}}
            onOpenAttachment={() => {}}
          />,
        ),
      );
      const log = container.querySelector<HTMLElement>('[role="log"]');
      if (!log) throw new Error("No transcript");
      const current = findGeometry(log);
      for (const query of queries[name as keyof typeof queries]) {
        log.scrollTop = 0;
        await searchFor(container, query);
        const matches = findRows(rowsOf(entries), query);
        expect(matches.length).toBeGreaterThan(0);
        for (let index = 0; index < matches.length; index++) {
          expect(container.querySelector('search [role="status"]')?.textContent).toBe(
            `${index + 1} of ${matches.length}`,
          );
          expect(current().toString().toLowerCase()).toBe(query.toLowerCase());
          expect(log.scrollTop).toBe(840);
          if (index + 1 < matches.length) {
            log.scrollTop = 0;
            const next = container.querySelector<HTMLButtonElement>(
              'button[aria-label="Next match"]',
            );
            if (!next) throw new Error("No Next match");
            await act(async () => next.click());
          }
        }
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

test("Find reads the parent's subagent row as drawn, its title and its line, and child work only in its own conversation", async () => {
  layoutStubs();
  const entries: AgentEntry[] = [
    {
      ...tool("child", "other"),
      input: undefined,
      output: undefined,
      subagent: { description: "Inspect needle", state: "done" },
    },
    {
      kind: "reply",
      id: "child-report",
      at: 2,
      turn: "t",
      parent: "child",
      text: "Child needle summary\n\nChild details needle",
    },
    { kind: "reply", id: "main-report", at: 3, turn: "t", text: "Main needle reply" },
  ];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <AgentConversationView
          label="Conversation"
          transcript={{ entries, name: "Agent", onOpenLink: () => {}, onOpenAttachment: () => {} }}
          composer={{
            conversation: "find",
            draft: EMPTY_DRAFT,
            onDraftChange: () => {},
            onSend: async () => {},
            availability: { kind: "ready" },
          }}
        />,
      ),
    );
    const log = container.querySelector<HTMLElement>('[role="log"]');
    if (!log) throw new Error("No transcript");
    const current = findGeometry(log, (range) =>
      range.startContainer.textContent?.includes("Main") ? 1500 : 900,
    );
    await searchFor(container, "needle");
    expect(current().startContainer.textContent).toBe("Inspect needle");
    expect(log.scrollTop).toBe(840);
    const next = container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]');
    if (!next) throw new Error("No Next match");
    await act(async () => next.click());
    expect(current().startContainer.textContent).toBe("Child needle summary");
    await act(async () => next.click());
    expect(current().startContainer.textContent).toBe("Main needle reply");
    expect(container.querySelector('search [role="status"]')?.textContent).toBe("3 of 3");
    await searchFor(container, "Child details needle");
    expect(container.querySelector('search [role="status"]')?.textContent).toBe("No matches");
    const open = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open Inspect needle"]',
    );
    if (!open) throw new Error("No subagent row");
    await act(async () => open.click());
    const child = container.querySelector<HTMLElement>(
      'section[aria-label="Subagent: Inspect needle"]',
    );
    const childLog = child?.querySelector<HTMLElement>('[role="log"]');
    if (!child || !childLog) throw new Error("No subagent conversation");
    const childCurrent = findGeometry(childLog);
    await searchFor(child, "Child details needle");
    expect(childCurrent().toString()).toBe("Child details needle");
    expect(child.querySelector('search [role="status"]')?.textContent).toBe("1 of 1");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("Find finds a quark's step by the title it is drawn under, and its group by the quark", async () => {
  layoutStubs();
  const called = (id: string, at: number): AgentEntry => ({
    ...tool(id, "other"),
    at,
    input: undefined,
    output: undefined,
    mcp: { server: "matter", tool: "matter_accounts_send" },
  });
  const entries: AgentEntry[] = [
    { kind: "start", id: "start", at: 0, turn: "t" },
    called("one", 1),
    { kind: "reply", id: "between", at: 2, turn: "t", text: "Between them" },
    called("two", 3),
    called("three", 4),
  ];
  const host = conversationHost({
    quarks: {
      icon: () => undefined,
      senderIcon: () => undefined,
      tool: (name) =>
        name === "matter_accounts_send"
          ? { title: "Send invoice", quark: "Accounts", icon: undefined }
          : undefined,
    },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ConversationHostContext.Provider value={host}>
          <ConversationTranscript
            entries={entries}
            name="Agent"
            onOpenLink={() => {}}
            onOpenAttachment={() => {}}
          />
        </ConversationHostContext.Provider>,
      ),
    );
    const status = () => container.querySelector('search [role="status"]')?.textContent;
    expect(container.textContent).toContain("Send invoice");
    // The row alone and the group of two, its title once on the group and once on each call.
    await searchFor(container, "invoice");
    expect(status()).toBe("1 of 4");
    // The tool's own name is drawn nowhere.
    await searchFor(container, "accounts send");
    expect(status()).toBe("No matches");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("Find finds a finished turn's subagents by their title and line, with its fold closed", async () => {
  layoutStubs();
  const entries: AgentEntry[] = [
    { kind: "start", id: "start", at: 0, turn: "t" },
    tool("read", "read"),
    {
      ...tool("helper", "other"),
      input: undefined,
      output: "Darwin arm64 at noon\n\nThe rest of the report",
      subagent: { description: "Report the machine", state: "done" },
    },
    { kind: "reply", id: "answer", at: 2, turn: "t", text: "Both are back." },
    { kind: "turn", id: "t", at: 3, outcome: "completed" },
  ];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ConversationTranscript
          entries={entries}
          name="Agent"
          onOpenLink={() => {}}
          onOpenAttachment={() => {}}
        />,
      ),
    );
    const log = container.querySelector<HTMLElement>('[role="log"]');
    if (!log) throw new Error("No transcript");
    const current = findGeometry(log);
    const status = () => container.querySelector('search [role="status"]')?.textContent;
    for (const query of ["the machine", "Darwin arm64"]) {
      await searchFor(container, query);
      expect(status()).toBe("1 of 1");
      expect(current().toString()).toBe(query);
      expect(
        current().startContainer.parentElement?.closest("[data-entry]")?.getAttribute("data-entry"),
      ).toBe("helper");
    }
    // What its row doesn't draw is its own view's to find.
    await searchFor(container, "The rest of the report");
    expect(status()).toBe("No matches");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("Find shows a row's whole line while its match is past where a 360 px pane cuts it, and cuts it again after", async () => {
  layoutStubs();
  const style = document.createElement("style");
  style.textContent = await readFile("src/renderer/styles/conversation.css", "utf8");
  document.head.append(style);
  const report = `Darwin arm64 at noon, ${"and much more besides ".repeat(8)}tailword at its very end`;
  const entries: AgentEntry[] = [
    { kind: "start", id: "start", at: 0, turn: "t" },
    {
      ...tool("helper", "other"),
      input: undefined,
      output: `${report}\n\nThe rest`,
      subagent: { description: "Report the machine", state: "done" },
    },
    { kind: "reply", id: "answer", at: 2, turn: "t", text: "Both are back, tailword too." },
    { kind: "turn", id: "t", at: 3, outcome: "completed" },
  ];
  const container = document.createElement("div");
  container.style.width = "360px";
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ConversationTranscript
          entries={entries}
          name="Agent"
          onOpenLink={() => {}}
          onOpenAttachment={() => {}}
        />,
      ),
    );
    const log = container.querySelector<HTMLElement>('[role="log"]');
    if (!log) throw new Error("No transcript");
    const current = findGeometry(log);
    const line = () =>
      [...container.querySelectorAll<HTMLElement>("span")].find(
        (each) => each.children.length === 0 && each.textContent === report,
      );
    // At rest the row's line is one line, cut where the pane ends.
    expect(line() && getComputedStyle(line() as HTMLElement).whiteSpace).toBe("nowrap");
    await searchFor(container, "tailword");
    expect(container.querySelector('search [role="status"]')?.textContent).toBe("1 of 2");
    expect(current().startContainer.textContent).toBe(report);
    // The match is the current one: the line reads whole, wrapping at the pane's width.
    expect(getComputedStyle(line() as HTMLElement).whiteSpace).toBe("normal");
    const next = container.querySelector<HTMLButtonElement>('button[aria-label="Next match"]');
    if (!next) throw new Error("No Next match");
    await act(async () => next.click());
    expect(current().startContainer.textContent).toBe("Both are back, tailword too.");
    expect(getComputedStyle(line() as HTMLElement).whiteSpace).toBe("nowrap");
    const close = container.querySelector<HTMLButtonElement>('button[aria-label="Close find"]');
    if (!close) throw new Error("No Close find");
    await act(async () => next.click());
    expect(getComputedStyle(line() as HTMLElement).whiteSpace).toBe("normal");
    await act(async () => close.click());
    expect(getComputedStyle(line() as HTMLElement).whiteSpace).toBe("nowrap");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    style.remove();
  }
});

test("a match under the message box comes into view above it", async () => {
  layoutStubs();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ConversationTranscript
          entries={[
            { kind: "start", id: "start", at: 0, turn: "t" },
            { kind: "reply", id: "answer", at: 2, turn: "t", text: "The word under the box." },
            { kind: "turn", id: "t", at: 3, outcome: "completed" },
          ]}
          name="Agent"
          onOpenLink={() => {}}
          onOpenAttachment={() => {}}
        />,
      ),
    );
    const log = container.querySelector<HTMLElement>('[role="log"]');
    if (!log) throw new Error("No transcript");
    findGeometry(log);
    // 110 px down a view of 180: in sight, but for the box's 80 over its foot.
    log.scrollTop = 790;
    await searchFor(container, "word");
    expect(log.scrollTop).toBe(790);
    Object.defineProperty(log.querySelector(".conversation-dock-space"), "offsetHeight", {
      configurable: true,
      value: 80,
    });
    await searchFor(container, "under");
    // A third of the way down what the box leaves in sight.
    expect(log.scrollTop).toBeCloseTo(790 + 110 - 100 / 3, 0);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
