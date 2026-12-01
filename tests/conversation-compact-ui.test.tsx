// @vitest-environment jsdom

import { act } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentControlsBridge, AgentPersonAct } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { Usage } from "../src/ui/conversation/Usage.tsx";
import {
  noBranching,
  noConversation,
  noCopyBack,
  noSchedules,
  noTakeBack,
} from "./bridge-fixture.ts";
import { hostedRoot } from "./hosted-root.tsx";
import { drafted, layoutStubs, messageBox } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: ReturnType<typeof hostedRoot>;
/** What the person asked of the agent, and what the box sent, in order. */
let done: (AgentPersonAct | { sent: string })[];
let compacts: boolean;
/** Holds the compaction until released, as a slow one would. */
let compacting: Promise<void>;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = hostedRoot(container);
  layoutStubs();
  done = [];
  compacts = true;
  compacting = Promise.resolve();
  const bridge: AgentControlsBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    schedules: noSchedules,
    ...noBranching,
    attach: async () => ({ ok: false, name: "", message: "Not here" }),
    openAttachment: async () => ({ ok: true }),
    act: async (_owner, action) => {
      done.push(action);
      await compacting;
      return compacts
        ? { ok: true }
        : { ok: false, problem: { message: "The agent isn't connected." } };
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
const HOUR = 60 * 60 * 1000;
const owner = { kind: "quark" as const, installation: "q1", key: "planner", record: "life-1" };
const turnEnded = (ago: number): AgentEntry => ({
  kind: "turn",
  id: "t",
  at: Date.now() - ago,
  outcome: "completed",
});

async function show(entries: AgentEntry[], used: number, draft = "Next step?", running = false) {
  await act(async () =>
    root.render(
      <AgentConversationView
        label="Conversation"
        transcript={{ entries, name: "Planner", onOpenLink: ignore, onOpenAttachment: ignore }}
        compact={{ owner, used }}
        composer={{
          conversation: "c",
          draft: drafted(draft),
          onDraftChange: ignore,
          onSend: async (text) => {
            done.push({ sent: text });
          },
          running,
          onStop: async () => {},
          availability: { kind: "ready" },
        }}
      />,
    ),
  );
}

const button = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === name || each.getAttribute("aria-label") === name,
  );
const click = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}`);
    found.click();
  });

test("a message to a long conversation idle for an hour waits for Compact and send, which compacts first", async () => {
  await show([turnEnded(2 * HOUR)], 250_000);
  await click("Send");
  expect(done).toEqual([]);
  expect(container.querySelector('[role="status"]')?.textContent).toContain("full cost");
  await click("Compact and send");
  expect(done).toEqual([{ op: "compact" }, { sent: "Next step?" }]);
  expect(button("Send anyway")).toBeUndefined();
});

test("a message written while a turn runs goes straight in, though the turn before ended over an hour ago", async () => {
  await show([turnEnded(2 * HOUR)], 250_000, "Next step?", true);
  await click("Send");
  expect(done).toEqual([{ sent: "Next step?" }]);
  expect(button("Send anyway")).toBeUndefined();
});

test("Send anyway sends without compacting, and a compaction that fails says why and sends nothing", async () => {
  compacts = false;
  await show([turnEnded(2 * HOUR)], 250_000);
  await click("Send");
  await click("Compact and send");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("isn't connected");
  expect(done).toEqual([{ op: "compact" }]);
  await click("Send anyway");
  expect(done).toEqual([{ op: "compact" }, { sent: "Next step?" }]);
});

test("/compact goes to the agent without asking to compact before sending", async () => {
  await show([turnEnded(2 * HOUR)], 250_000, "/compact");
  await click("Send");
  expect(done).toEqual([{ sent: "/compact" }]);
});

test("the usage panel's Compact compacts the context, and can't while a turn runs", async () => {
  const render = (running: boolean) =>
    act(async () =>
      root.render(
        <Usage usage={{ used: 120_000, size: 200_000 }} compact={owner} running={running} />,
      ),
    );
  await render(true);
  await click("Usage");
  expect(button("Compact")?.disabled).toBe(true);
  await render(false);
  await click("Compact");
  expect(done).toEqual([{ op: "compact" }]);
});

test("Compact closes the usage panel, and one that fails opens it again to say why", async () => {
  await act(async () =>
    root.render(<Usage usage={{ used: 120_000, size: 200_000 }} compact={owner} running={false} />),
  );
  await click("Usage");
  await click("Compact");
  expect(done).toEqual([{ op: "compact" }]);
  expect(container.querySelector('[role="dialog"][aria-label="Usage"]')).toBeNull();
  compacts = false;
  await click("Usage");
  await click("Compact");
  expect(
    container.querySelector('[role="dialog"][aria-label="Usage"] [role="alert"]'),
  ).not.toBeNull();
});

test("while it compacts, the box waits: a second send goes nowhere, and the message goes once after", async () => {
  let release!: () => void;
  compacting = new Promise((resolve) => {
    release = resolve;
  });
  await show([turnEnded(2 * HOUR)], 250_000);
  await click("Send");
  await click("Compact and send");
  expect((await messageBox(container)).placeholder).toBe("Compacting…");
  // Sent again from the box itself, as Enter would.
  await act(async () => {
    container.querySelector("form")?.requestSubmit();
  });
  expect(done).toEqual([{ op: "compact" }]);
  await act(async () => release());
  expect(done).toEqual([{ op: "compact" }, { sent: "Next step?" }]);
});
