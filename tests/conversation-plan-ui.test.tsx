// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentControlsBridge, AgentPersonAct } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import {
  conversationHost,
  noBranching,
  noConversation,
  noCopyBack,
  noSchedules,
  noTakeBack,
} from "./bridge-fixture.ts";
import { layoutStubs, messageBox } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
let acts: AgentPersonAct[];
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
  acts = [];
  const bridge: AgentControlsBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    schedules: noSchedules,
    ...noBranching,
    attach: async () => ({ ok: false, name: "", message: "Not here" }),
    openAttachment: async () => ({ ok: true }),
    act: async (_owner, action) => {
      acts.push(action);
      return { ok: true };
    },
    conversation: noConversation,
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete (window as { matterAgent?: unknown }).matterAgent;
});

const ignore = () => {};
const agent = { id: "planner", name: "Planner" };
const asked: AgentEntry = {
  kind: "message",
  id: "m",
  at: 1,
  from: { kind: "person" },
  text: "Plan the bump",
  delivery: { state: "accepted", turn: "t" },
};
const plan = (id: string, state: "open" | "implemented" | "refined", text: string): AgentEntry => ({
  kind: "proposal",
  id,
  at: 2,
  turn: "t",
  text,
  state,
  agent,
});

/** How agents work as Matter's page says, which a read-only agent's Implement names. */
const working = conversationHost({
  access: () => ({ value: "decides", name: "Decides when to ask" }),
});

async function show(
  entries: AgentEntry[],
  readOnly = false,
  recall?: () => void,
  owner: ConversationAddress = {
    kind: "quark",
    installation: "q1",
    key: agent.id,
    record: "life-1",
  },
) {
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={working}>
        <AgentConversationView
          label="Conversation"
          transcript={{
            entries,
            name: "Planner",
            onOpenLink: ignore,
            onOpenAttachment: ignore,
            owner,
            readOnly,
          }}
          composer={{
            conversation: "c",
            draft: EMPTY_DRAFT,
            onDraftChange: ignore,
            onSend: async () => {},
            running: false,
            onStop: async () => {},
            availability: { kind: "ready" },
            entries,
            ...(recall ? { recall } : {}),
          }}
        />
      </ConversationHostContext.Provider>,
    ),
  );
}

const button = (name: string) =>
  [...container.querySelectorAll("button")].find((each) => each.textContent?.trim() === name);
const click = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}`);
    found.click();
  });

test("a proposed plan reads as a card whose Implement goes to its agent, and the box says a reply changes it", async () => {
  await show([asked, plan("p1", "open", "1. Bump esbuild")]);
  const card = container.querySelector('[aria-label="Proposed plan"]');
  expect(card?.textContent).toContain("Bump esbuild");
  expect((await messageBox(container)).placeholder).toBe("Reply to change the plan");
  await click("Implement");
  expect(acts).toEqual([{ op: "implement", proposal: "p1" }]);
  expect(button("Starting…")?.disabled).toBe(true);
});

test.each([
  [
    "a side question's plan offers no Implement: it stays read-only",
    { kind: "side", side: "c".repeat(32) },
  ],
  [
    "a helper's plan offers no Implement: it is its answer to its agent",
    { kind: "helper", parent: { kind: "matter" }, helper: "d".repeat(32) },
  ],
] as const)("%s", async (_name, owner) => {
  await show([asked, plan("p1", "open", "1. Bump esbuild")], true, undefined, owner);
  expect(container.querySelector('[aria-label="Proposed plan"]')?.textContent).toContain(
    "Bump esbuild",
  );
  expect(button("Implement")).toBeUndefined();
});

test("a read-only agent's Implement names how it will work, as Settings says, and goes with that only on the second Implement", async () => {
  await show([asked, plan("p1", "open", "1. Bump esbuild")], true);
  await click("Implement");
  const card = container.querySelector('[aria-label="Proposed plan"]');
  expect(card?.textContent).toContain("Decides when to ask");
  expect(acts).toEqual([]);
  await click("Cancel");
  expect(acts).toEqual([]);
  await click("Implement");
  await click("Implement");
  expect(acts).toEqual([{ op: "implement", proposal: "p1", access: "decides" }]);
});

test("an implemented plan has no Implement, and one a newer plan replaced folds to a line that opens", async () => {
  await show([asked, plan("p1", "refined", "1. Pin it"), plan("p2", "implemented", "1. Bump")]);
  expect(button("Implement")).toBeUndefined();
  expect(container.textContent).toContain("Implemented");
  expect(container.textContent).not.toContain("Pin it");
  await click("Earlier plan");
  expect(container.textContent).toContain("Pin it");
});

test("an implemented plan stays where it was proposed, above the work's answer, as the turn folds", async () => {
  await show([
    asked,
    plan("p1", "implemented", "1. Bump esbuild"),
    {
      kind: "tool",
      id: "c1",
      at: 3,
      turn: "t",
      title: "Edit package.json",
      toolKind: "edit",
      status: "completed",
      agent,
    },
    { kind: "reply", id: "r1", at: 4, turn: "t", text: "Bumped and tested.", agent },
    { kind: "turn", id: "t", at: 5, outcome: "completed", agent },
  ]);
  const card = container.querySelector('[aria-label="Proposed plan"]');
  const answer = [...container.querySelectorAll("p")].find(
    (each) => each.textContent === "Bumped and tested.",
  );
  if (!card || !answer) throw new Error("No plan or no answer");
  expect(card.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("while a plan waits, the box says a reply changes it, over its hint that Up brings back what was sent", async () => {
  await show([asked, plan("p1", "open", "1. Bump esbuild")], false, ignore);
  expect((await messageBox(container)).placeholder).toBe("Reply to change the plan");
});
