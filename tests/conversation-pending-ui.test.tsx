// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { MATTER_SERVER } from "../src/sdk/matter-names.ts";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { type PendingAsk, PendingPanel } from "../src/ui/conversation/RequestCards.tsx";
import type { ConversationApproval } from "../src/ui/conversation/types.ts";
import { conversationHost } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
let acts: unknown[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  acts = [];
  Object.defineProperty(window, "matterAgent", {
    configurable: true,
    value: {
      act: async (_owner: unknown, act: unknown) => {
        acts.push(act);
        return { ok: true };
      },
    },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete (window as { matterAgent?: unknown }).matterAgent;
  vi.useRealTimers();
});

const command = (id: string, askedAt: number, input: string): PendingAsk => ({
  request: {
    owner: { kind: "matter" },
    kind: "approval",
    approval: {
      id,
      askedAt,
      title: input,
      toolKind: "execute",
      input,
      options: [
        { id: "once", name: "Allow once", kind: "allow_once" },
        { id: "session", name: "Allow for this conversation", kind: "allow_always" },
        { id: "no", name: "Decline", kind: "reject_once" },
      ],
    },
  },
});
const TOOL = "terminal_propose";
const propose: ConversationApproval = {
  id: "p",
  askedAt: 1,
  title: TOOL,
  mcp: { server: MATTER_SERVER, tool: TOOL },
  options: [
    { id: "once", name: "Allow", kind: "allow_once" },
    { id: "no", name: "Decline", kind: "reject_once" },
  ],
};

async function show(
  asks: readonly PendingAsk[],
  page: ConversationHost = conversationHost({}),
  folder?: string,
  answeredByAgents: readonly Extract<AgentEntry, { kind: "asked" }>[] = [],
  onOpenLink: (url: string) => void = () => {},
) {
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={page}>
        <PendingPanel
          onOpenLink={onOpenLink}
          asks={asks}
          calls={new Map()}
          folder={folder}
          answeredByAgents={answeredByAgents}
        />
      </ConversationHostContext.Provider>,
    ),
  );
}
const panel = () => container.querySelector('section[aria-label="Waiting for your answer"]');

test("a request's source link in the panel opens where the conversation opens its links", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const opened: string[] = [];
  await show(
    [
      {
        request: {
          owner: { kind: "matter" },
          kind: "confirmation",
          request: {
            id: "token",
            title: "Add a token?",
            rows: [],
            confirmLabel: "Add",
            requester: { id: "code", title: "Code", installation: "code-1" },
            askedAt: 1,
            input: {
              label: "Token",
              secret: true,
              source: { label: "Create a token", url: "https://example.com/new" },
            },
          },
        },
      },
    ],
    conversationHost({}),
    undefined,
    [],
    (url) => void opened.push(url),
  );
  const link = container.querySelector<HTMLAnchorElement>("a.confirm-input-source");
  if (!link) throw new Error("No source link");
  await act(async () => link.click());
  expect(opened).toEqual(["https://example.com/new"]);
  vi.useRealTimers();
});
const button = (text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === text,
  );
const press = async (text: string) => {
  const found = button(text);
  if (!found) throw new Error(`No button ${text}`);
  await act(async () => found.click());
};
const armed = () => act(async () => vi.advanceTimersByTime(700));

test("four waiting show as one, the oldest first, and the next once it is answered", async () => {
  // As `pendingAsks` orders them, oldest first.
  const four = [
    command("a", 1, "rm -rf build"),
    command("b", 2, "pnpm test"),
    command("c", 3, "git push"),
    command("d", 4, "pnpm publish"),
  ];
  await show(four);
  expect(container.querySelectorAll('section[aria-label="Waiting for your answer"]')).toHaveLength(
    1,
  );
  expect(panel()?.textContent).toContain("Run a command");
  expect(panel()?.textContent).toContain("rm -rf build");
  expect(panel()?.textContent).not.toContain("pnpm test");
  expect(panel()?.textContent).toContain("1 of 4");
  // One filled button and one quiet one, at the row's end; the rest in its menu.
  expect(button("Allow")).toBeDefined();
  expect(button("Decline")).toBeDefined();
  expect(button("Allow for this conversation")).toBeUndefined();
  await armed();
  await press("Allow");
  expect(acts).toEqual([{ op: "answer", approval: "a", option: "once" }]);
  await show(four.slice(1));
  expect(panel()?.textContent).toContain("pnpm test");
  expect(panel()?.textContent).toContain("1 of 3");
  // The next waits a moment as it shows, so a press meant for the last can't answer it.
  await press("Allow");
  expect(acts).toHaveLength(1);
  await armed();
  await press("Decline");
  expect(acts.at(-1)).toEqual({ op: "answer", approval: "b", option: "no" });
  await show(four.slice(3));
  expect(panel()?.textContent).not.toContain("1 of");
  await show([]);
  expect(panel()).toBeNull();
});

test("its menu holds what else the engine offers, and declining with a reason", async () => {
  await show([command("a", 1, "pnpm test")]);
  await armed();
  await press("More choices");
  const items = [...container.querySelectorAll('[role="menuitem"]')].map(
    (each) => each.textContent,
  );
  expect(items).toEqual(["Allow for this conversation", "Decline and say why…"]);
  await press("Allow for this conversation");
  expect(acts).toEqual([{ op: "answer", approval: "a", option: "session" }]);
});

test("a lone extra choice is a quiet button, and Back returns focus to it", async () => {
  const ask = command("single", 1, "date");
  if (ask.request.kind !== "approval") throw new Error("Not an approval");
  ask.request.approval.options = ask.request.approval.options.filter(
    (option) => option.kind !== "allow_always",
  );
  await show([ask]);
  await armed();
  expect(button("More choices")).toBeUndefined();
  expect(container.querySelector('[role="menu"]')).toBeNull();
  await press("Decline and say why…");
  expect(document.activeElement?.getAttribute("placeholder")).toContain("Why");
  await press("Back");
  expect(document.activeElement).toBe(button("Decline and say why…"));
  expect(acts).toEqual([]);
});

test("an edit shows its relative target and opens a coloured diff with its full path, without patch headers", async () => {
  const patch =
    "Index: /work/nested/planets.md\n===\n--- /work/nested/planets.md\n+++ /work/nested/planets.md\n@@ -0,0 +1,2 @@\n+Mercury\n+Venus\n";
  await show(
    [
      {
        request: {
          owner: { kind: "matter" },
          kind: "approval",
          approval: {
            ...propose,
            mcp: undefined,
            toolKind: "edit",
            input: patch,
          },
        },
      },
    ],
    conversationHost({}),
    "/work",
  );
  expect(panel()?.textContent).toContain("nested/planets.md");
  expect(panel()?.textContent).not.toContain("/work/");
  expect(panel()?.textContent).not.toContain("Mercury");
  await press("Details");
  expect(panel()?.textContent).toContain("/work/nested/planets.md");
  expect(panel()?.textContent).toContain("Mercury");
  expect(panel()?.textContent).toContain("Venus");
  for (const header of ["Index:", "===", "---", "+++", "@@"])
    expect(panel()?.textContent).not.toContain(header);
});

test("a tool's raw input stays behind Details while the panel says what it asks", async () => {
  await show([
    {
      request: {
        owner: { kind: "matter" },
        kind: "approval",
        approval: {
          ...propose,
          title: "mcp__weather__forecast",
          mcp: { server: "weather", tool: "forecast" },
          input: '{ "city": "Ghent" }',
        },
      },
    },
  ]);
  expect(panel()?.textContent).toContain("Use weather");
  expect(panel()?.textContent).not.toContain('"city"');
  await press("Details");
  expect(panel()?.textContent).toContain('{ "city": "Ghent" }');
  await press("Details");
  expect(panel()?.textContent).not.toContain('"city"');
});

test("one new file from diffs, locations and a relative patch is one approval target", async () => {
  const path = "/work/planets.md";
  const approval: ConversationApproval = {
    ...propose,
    mcp: undefined,
    call: "write",
    toolKind: "edit",
    diffs: [{ path, before: null, after: "Mercury\n" }],
    input: "--- planets.md\n+++ planets.md\n@@ -0,0 +1,1 @@\n+Mercury\n",
  };
  await act(async () =>
    root.render(
      <PendingPanel
        onOpenLink={() => {}}
        folder="/work"
        asks={[{ request: { owner: { kind: "matter" }, kind: "approval", approval } }]}
        calls={
          new Map([
            [
              "write",
              {
                kind: "tool",
                id: "write",
                at: 1,
                turn: "t",
                title: "Write planets.md",
                status: "pending",
                toolKind: "edit",
                locations: [{ path }],
              },
            ],
          ])
        }
      />,
    ),
  );
  expect(panel()?.textContent).toContain("Edit a file");
  expect(panel()?.textContent).not.toContain("Edit 2 files");
  expect(panel()?.textContent?.match(/planets\.md/g)).toHaveLength(1);
});

test.each(["/work", undefined])(
  "the target line tells apart two files with the same name (%s)",
  async (folder) => {
    await show(
      [
        {
          request: {
            owner: { kind: "matter" },
            kind: "approval",
            approval: {
              ...propose,
              mcp: undefined,
              toolKind: "edit",
              diffs: [
                { path: "/work/earth/planets.md", before: null, after: "Earth" },
                { path: "/work/mars/planets.md", before: null, after: "Mars" },
              ],
            },
          },
        },
      ],
      conversationHost({}),
      folder,
    );
    expect(panel()?.textContent).toContain("Edit 2 files");
    expect(panel()?.textContent).toContain(
      folder
        ? "earth/planets.md, mars/planets.md"
        : "/work/earth/planets.md, /work/mars/planets.md",
    );
  },
);

const target: PendingAsk = {
  request: {
    owner: { kind: "quark", installation: "code", key: "thread", record: "life" },
    kind: "question",
    question: {
      id: "q1",
      askedAt: 1,
      fields: [
        {
          key: "q0",
          title: "Which target?",
          required: true,
          kind: "choice",
          options: [
            { value: "Linux", title: "Linux" },
            { value: "macOS", title: "macOS" },
          ],
          own: true,
        },
      ],
    },
  },
};
const answeredFirst = (answeredBy: string | undefined) =>
  ({
    kind: "asked",
    id: "q1",
    at: 2,
    turn: null,
    reply: { kind: "answered", answers: [{ question: "Which target?", chose: ["Linux"] }] },
    ...(answeredBy ? { answeredBy } : {}),
  }) satisfies AgentEntry;

test("the person answering when an agent answers first is told who did, and what they typed stays, unsent, until they close it, whichever arrives first", async () => {
  await show([target]);
  await armed();
  const typed = container.querySelector<HTMLInputElement>("input[type=text], textarea");
  if (!typed) throw new Error("No field for the person's own words");
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(typed), "value")?.set;
    set?.call(typed, "FreeBSD, please");
    typed.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // The card can go before the answer's record arrives (another order than
  // Matter's own, which shows the answer first): nothing is drawn meanwhile,
  // and the person's words are kept.
  await show([]);
  expect(panel()).toBeNull();
  // The record names who answered: the card is back, held, with their words.
  await show([], undefined, undefined, [answeredFirst(`the "Code" quark's agent "Fix login"`)]);
  expect(panel()?.querySelector('[role="status"]')?.textContent).toContain(
    `The "Code" quark's agent "Fix login" answered first: Linux. Yours wasn't sent.`,
  );
  expect(container.querySelector<HTMLInputElement>("input[type=text], textarea")?.value).toBe(
    "FreeBSD, please",
  );
  // Held: it offers nothing to send, and nothing reaches the agent.
  expect(button("Send")).toBeUndefined();
  expect(button("Decline")).toBeUndefined();
  expect(acts).toEqual([]);
  await press("Close");
  expect(panel()).toBeNull();
});

test("in Matter's own order, the answer's record before the card goes, the card is held in place with the person's words", async () => {
  await show([target]);
  await armed();
  const typed = container.querySelector<HTMLInputElement>("input[type=text], textarea");
  if (!typed) throw new Error("No field for the person's own words");
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(typed), "value")?.set;
    set?.call(typed, "FreeBSD, please");
    typed.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const answered = [answeredFirst(`the "Code" quark's agent "Fix login"`)];
  await show([target], undefined, undefined, answered);
  await show([], undefined, undefined, answered);
  expect(panel()?.querySelector('[role="status"]')?.textContent).toContain("answered first");
  expect(container.querySelector<HTMLInputElement>("input[type=text], textarea")?.value).toBe(
    "FreeBSD, please",
  );
});

test("a question the person answered themselves just goes", async () => {
  await show([target]);
  await show([], undefined, undefined, []);
  expect(panel()).toBeNull();
  // Their own answer's record names no agent: nothing to say.
  await show([target]);
  await show([], undefined, undefined, [{ ...answeredFirst(undefined), id: "other" }]);
  expect(panel()).toBeNull();
});

test("when an agent answers first and the person typed nothing, the card goes at once in either arrival order", async () => {
  const answered = [answeredFirst(`the "Code" quark's agent "Fix login"`)];
  // Matter's own order: answer record arrives before the question leaves.
  await show([target]);
  await armed();
  await show([target], undefined, undefined, answered);
  await show([], undefined, undefined, answered);
  expect(panel()).toBeNull();

  // Reverse order: question leaves before the answer record arrives.
  await show([target]);
  await armed();
  await show([]);
  expect(panel()).toBeNull();
  await show([], undefined, undefined, answered);
  expect(panel()).toBeNull();
});

test("when the person typed and cleared back to empty before an agent answered first, the card goes at once", async () => {
  const answered = [answeredFirst(`the "Code" quark's agent "Fix login"`)];
  await show([target]);
  await armed();
  const typed = container.querySelector<HTMLInputElement>("input[type=text], textarea");
  if (!typed) throw new Error("No field for the person's own words");
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(typed), "value")?.set;
  await act(async () => {
    set?.call(typed, "Draft");
    typed.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    set?.call(typed, "");
    typed.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await show([target], undefined, undefined, answered);
  await show([], undefined, undefined, answered);
  expect(panel()).toBeNull();
});

test("an untouched question answered behind a held draft card does not dismiss the held card", async () => {
  const second: PendingAsk = {
    request: {
      owner: target.request.owner,
      kind: "question",
      question: {
        id: "q2",
        askedAt: 2,
        fields: [
          {
            key: "q0",
            title: "Which shell?",
            required: true,
            kind: "choice",
            options: [
              { value: "bash", title: "bash" },
              { value: "zsh", title: "zsh" },
            ],
            own: true,
          },
        ],
      },
    },
  };
  const answerA = answeredFirst(`the "Code" quark's agent "Fix login"`);
  const answerB: AgentEntry = {
    kind: "asked",
    id: "q2",
    at: 3,
    turn: null,
    reply: { kind: "answered", answers: [{ question: "Which shell?", chose: ["zsh"] }] },
    answeredBy: `the "Code" quark's agent "Fix login"`,
  };
  await show([target, second]);
  await armed();
  const typed = container.querySelector<HTMLInputElement>("input[type=text], textarea");
  if (!typed) throw new Error("No field for the person's own words");
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(typed), "value")?.set;
    set?.call(typed, "FreeBSD, please");
    typed.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // Agent answers A: A's held card stays visible with the person's draft.
  await show([second], undefined, undefined, [answerA]);
  expect(panel()?.querySelector('[role="status"]')?.textContent).toContain("answered first: Linux");
  expect(container.querySelector<HTMLInputElement>("input[type=text], textarea")?.value).toBe(
    "FreeBSD, please",
  );
  // Agent then answers untouched B behind it: A's held card stays until the person closes it.
  await show([], undefined, undefined, [answerA, answerB]);
  expect(panel()?.querySelector('[role="status"]')?.textContent).toContain("answered first: Linux");
  expect(container.querySelector<HTMLInputElement>("input[type=text], textarea")?.value).toBe(
    "FreeBSD, please",
  );
  await press("Close");
  expect(panel()).toBeNull();
});

test("a quark's call reads as its own line once it comes, its tool quiet beside it, its input still behind Details", async () => {
  const page = conversationHost({
    quarks: {
      icon: () => undefined,
      senderIcon: () => undefined,
      tool: (name) =>
        name === "matter_projects_edit"
          ? { title: "Edit a project", quark: "Projects", icon: undefined }
          : undefined,
    },
  });
  const edit: ConversationApproval = {
    ...propose,
    title: "matter_projects_edit",
    mcp: { server: MATTER_SERVER, tool: "matter_projects_edit" },
    input: '{"project":"dfa4bd98b51b7053","section":"Testing"}',
  };
  const ask = (approval: ConversationApproval): PendingAsk => ({
    request: { owner: { kind: "matter" }, kind: "approval", approval },
  });
  await show([ask(edit)], page);
  const head = () => panel()?.querySelector("header")?.textContent;
  expect(head()).toBe("Use Projects");
  expect(panel()?.textContent).toContain("Edit a project");
  const allow = button("Allow");
  await show([ask({ ...edit, described: "Move Matter test to Testing" })], page);
  expect(head()).toBe("Move Matter test to TestingProjects · Edit a project");
  expect(panel()?.textContent).not.toContain("Use Projects");
  // The same request: its buttons are the ones it had, armed as they were.
  expect(button("Allow")).toBe(allow);
  expect(panel()?.textContent).not.toContain("dfa4bd98b51b7053");
  await press("Details");
  expect(panel()?.textContent).toContain('"project":"dfa4bd98b51b7053"');
});
