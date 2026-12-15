// @vitest-environment jsdom

import { AgentConversation } from "@matter/ui";
import { GluonHostContext, QuarkScopeContext } from "@matter/ui/host";
import { act } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentControlsBridge } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import type { GluonShowing } from "../src/ui/gluons/showing.ts";
import {
  gluonHost,
  noBranching,
  noConversation,
  noCopyBack,
  noSchedules,
  noTakeBack,
} from "./bridge-fixture.ts";
import { hostedRoot } from "./hosted-root.tsx";
import { layoutStubs } from "./message-box-fixture.ts";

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
  delete window.matterAgent;
});

const ready: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
};
const screen: GluonRef = {
  quark: { id: "screens", installation: "inst-s", title: "Screens" },
  kind: "screen",
  id: "s-1",
  title: "Chat — Active",
};
const showing: GluonShowing = { state: "live", title: "Chat — Active", needsYou: false };

/** A conversation whose latest answer holds one item, drawn as an open card. */
async function drawAnswer() {
  const entries = [
    {
      kind: "tool",
      id: "c1",
      at: 2,
      turn: "t1",
      title: "Show screens",
      status: "completed",
      gluons: [screen],
    },
    { kind: "turn", id: "t1", at: 3, outcome: "completed" },
  ] as AgentEntry[];
  const bridge: AgentControlsBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    schedules: noSchedules,
    ...noBranching,
    attach: async (source) => ({ ok: false, name: source.name, message: "Not here" }),
    openAttachment: async () => ({ ok: true }),
    act: async () => ({ ok: true }),
    conversation: {
      ...noConversation,
      snapshot: async (conversation) => ({
        ok: true,
        address: { ...conversation, record: "life" } as never,
        snapshot: { seq: 0, state: ready, entries, feed: "f", last: 0, older: {} },
        asks: { approvals: [], questions: [] },
      }),
    },
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
  const host = {
    ...gluonHost(),
    watch(_gluon: GluonRef, listener: (showing: GluonShowing) => void) {
      listener(showing);
      return () => {};
    },
  };
  await act(async () =>
    root.render(
      <GluonHostContext.Provider value={host}>
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation agent={{ key: "cards", name: "Guide" }} onOpenLink={() => {}} />
        </QuarkScopeContext.Provider>
      </GluonHostContext.Provider>,
    ),
  );
}

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name,
  ) ?? null;
const item = () => container.querySelector<HTMLElement>(".matter-gluon-item");
/** Presses a button as the keyboard does: focused first, then pressed. */
const pressByKeys = (name: string) =>
  act(async () => {
    const target = button(name);
    if (!target) throw new Error(`No button ${name}`);
    target.focus();
    target.click();
  });
const pressEscape = () =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

test("an open card's Large and Beside, pressed by the keyboard, give the focus back to the item when they close", async () => {
  await drawAnswer();
  expect(item()?.hasAttribute("data-open")).toBe(true);

  // Large, then Escape: the card is back, and the focus is on its item.
  await pressByKeys("Open Chat — Active large");
  expect(item()?.hasAttribute("data-open")).toBe(false);
  await pressEscape();
  await act(async () => {});
  expect(item()?.hasAttribute("data-open")).toBe(true);
  expect(document.activeElement).toBe(item());

  // Large, then its Close.
  await pressByKeys("Open Chat — Active large");
  await pressByKeys("Close Chat — Active");
  await act(async () => {});
  expect(document.activeElement).toBe(item());

  // Beside, then its Close.
  await pressByKeys("Open Chat — Active beside");
  expect(container.querySelector("aside")).not.toBeNull();
  await pressByKeys("Close Chat — Active");
  await act(async () => {});
  expect(container.querySelector("aside")).toBeNull();
  expect(document.activeElement).toBe(item());
});
