// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { searchSettings } from "../src/renderer/settings/catalog.ts";
import { SchedulesSettings } from "../src/renderer/settings/SchedulesSettings.tsx";
import type { AgentControlsBridge } from "../src/sdk/agent-controls.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { ShownConversation } from "../src/sdk/desktop.ts";
import type { ScheduleDraft, ScheduleView } from "../src/sdk/schedules.ts";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { noBranching, noCopyBack, noTakeBack } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
/** What the page asked of Matter, in order. */
let asked: (
  | { add: unknown; draft: ScheduleDraft }
  | { update: string; draft: ScheduleDraft }
  | { remove: string }
  | { runNow: string }
)[];
let held: ScheduleView[];
let opened: ShownConversation[];
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  asked = [];
  held = [];
  opened = [];
  bridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    schedules: {
      snapshot: async () => ({ schedules: held }),
      subscribe: () => () => {},
      add: async (owner, draft) => {
        asked.push({ add: owner, draft });
        return { ok: true };
      },
      update: async (id, draft) => {
        asked.push({ update: id, draft });
        return { ok: true };
      },
      remove: async (id) => {
        asked.push({ remove: id });
        return { ok: true };
      },
      runNow: async (id) => {
        asked.push({ runNow: id });
        return { ok: true };
      },
      continueAt: async () => ({ ok: true }),
    },
    ...noBranching,
  } as Partial<AgentControlsBridge> as AgentControlsBridge;
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
/** The agents Settings' page reads schedules through: its computer's, as its conversation host carries them. */
let bridge: AgentControlsBridge;

const notes: QuarkDescriptor = {
  manifest: {
    id: "notes",
    title: "Notes",
    version: "0.1.0",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "Notes.",
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    operations: [],
  },
  installation: "notes-1",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: "/quarks/notes" },
  rendererUrl: "app://matter/quarks/notes/ui.js",
};
const HOUR = 3_600_000;
const daily: ScheduleView = {
  id: "0b6f2a4e-8f7b-4c1e-9d2a-3e5f6a7b8c9d",
  conversation: { kind: "matter" },
  text: "Plan my day\nwith what's due",
  repeat: { kind: "days", days: ["mon", "tue", "wed", "thu", "fri"], hour: 9, minute: 0 },
  on: true,
};
const tidy: ScheduleView = {
  id: "1c7f3b5f-9f8c-4d2f-8e3b-4f6a7b8c9d0e",
  conversation: { kind: "quark", installation: "notes-1", key: "helper", record: "a".repeat(32) },
  text: "Tidy the inbox",
  repeat: { kind: "hours", every: 3 },
  on: false,
};

async function page() {
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider
        value={
          { connection: { agent: bridge, base: "", confirmations: undefined } } as ConversationHost
        }
      >
        <SchedulesSettings
          quarks={[notes]}
          clock={{ format: "24h", locale: "en-US" }}
          onOpen={(conversation) => opened.push(conversation)}
        />
      </ConversationHostContext.Provider>,
    ),
  );
}
const rows = () => [...container.querySelectorAll("li")];
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === name ||
      (!each.hasAttribute("aria-label") && each.textContent?.trim() === name),
  );
const click = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}`);
    found.click();
  });

test("Schedules lists every conversation's schedules, each with how it repeats, its next run or Paused, and its conversation, which a press opens", async () => {
  held = [{ ...daily, next: Date.now() + 2 * HOUR + 5 * 60_000 }, tidy];
  await page();
  expect(rows().map((row) => row.querySelector(".schedule-row-message")?.textContent)).toEqual([
    "Plan my day",
    "Tidy the inbox",
  ]);
  expect(rows().map((row) => row.querySelector(".schedule-row-when")?.textContent)).toEqual([
    "Weekdays at 09:00 · Next run in 2h",
    "Every 3 hours · Paused",
  ]);
  await click("Open Notes");
  await click("Open Matter");
  expect(opened).toEqual([
    { kind: "quark", installation: "notes-1", key: "helper" },
    { kind: "matter" },
  ]);
});

test("a helper's schedule is named by its tree's conversation, which a press opens", async () => {
  held = [
    {
      ...daily,
      id: "2d8a4c6e-0a9d-4e3f-9f4c-5a7b8c9d0e1f",
      conversation: {
        kind: "helper",
        parent: { kind: "quark", installation: "notes-1", key: "lead", record: "a".repeat(32) },
        helper: "c".repeat(32),
      },
    },
  ];
  await page();
  await click("Open A subagent in Notes");
  expect(opened).toEqual([{ kind: "quark", installation: "notes-1", key: "lead" }]);
});

test("a row's switch and Delete change Matter's book", async () => {
  held = [daily, tidy];
  await page();
  await act(async () =>
    container.querySelector<HTMLElement>('[role="switch"][aria-label="Tidy the inbox"]')?.click(),
  );
  expect(asked).toEqual([
    { update: tidy.id, draft: { text: tidy.text, repeat: tidy.repeat, on: true } },
  ]);
  await click("More for Plan my day");
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((each) => each.textContent === "Delete")
      ?.click(),
  );
  expect(asked.at(-1)).toEqual({ remove: daily.id });
});

test("empty, the page says No schedules and what one is, with New schedule, which writes to Matter's conversation and says so", async () => {
  await page();
  expect(container.textContent).toBe(
    "New scheduleNo schedulesA schedule sends a message to an agent at the times you choose.",
  );
  await click("New schedule");
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("Sends to Matter");
  const message = dialog?.querySelector("textarea") as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      message,
      "Plan my day",
    );
    message.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Save");
  expect(asked).toMatchObject([{ add: { kind: "matter" }, draft: { text: "Plan my day" } }]);
});

test("Settings' search finds the page by the words a person would use", () => {
  for (const word of ["automation", "recurring", "timer"])
    expect(searchSettings(word, true)).toContainEqual(
      expect.objectContaining({ kind: "page", page: "schedules" }),
    );
});
