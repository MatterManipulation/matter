// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { type PendingAsk, PendingPanel } from "../src/ui/conversation/RequestCards.tsx";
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
async function show(
  asks: readonly PendingAsk[],
  page: ConversationHost = conversationHost({}),
  answeredByAgents: readonly Extract<AgentEntry, { kind: "asked" }>[] = [],
) {
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={page}>
        <PendingPanel
          onOpenLink={() => {}}
          asks={asks}
          calls={new Map()}
          answeredByAgents={answeredByAgents}
        />
      </ConversationHostContext.Provider>,
    ),
  );
}
const panel = () => container.querySelector('section[aria-label="Waiting for your answer"]');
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
  await show([], undefined, [answeredFirst(`the "Code" quark's agent "Fix login"`)]);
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
