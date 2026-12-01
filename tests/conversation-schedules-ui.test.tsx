// @vitest-environment jsdom

import { AgentConversation } from "@matter/ui";
import { ConversationHostContext, QuarkScopeContext } from "@matter/ui/host";
import { act } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentControlResult, AgentControlsBridge } from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import type { TimeFormat } from "../src/sdk/preferences.ts";
import { repeatText, type ScheduleDraft, type ScheduleView } from "../src/sdk/schedules.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import {
  conversationHost,
  noBranching,
  noConversation,
  noCopyBack,
  noTakeBack,
} from "./bridge-fixture.ts";
import { hostedRoot } from "./hosted-root.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: ReturnType<typeof hostedRoot>;
/** What the panel asked of Matter, in order. */
let asked: (
  | { add: ConversationAddress; draft: ScheduleDraft }
  | { update: string; draft: ScheduleDraft }
  | { remove: string }
  | { runNow: string }
)[];
/** What Matter answers each change, once `holding` lets it. */
let answer: AgentControlResult;
let holding: Promise<void> | undefined;
/** Every schedule main holds, and how it tells the window of a change. */
let held: ScheduleView[];
let tell: (schedules: ScheduleView[], unsaved?: true) => void;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = hostedRoot(container);
  asked = [];
  answer = { ok: true };
  holding = undefined;
  held = [];
  tell = () => {};
  const bridge: AgentControlsBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    attach: async () => ({ ok: false, name: "", message: "Not here" }),
    openAttachment: async () => ({ ok: true }),
    act: async () => ({ ok: true }),
    // The quark agent the window shows, by the record Matter read it from.
    conversation: {
      ...noConversation,
      snapshot: async (conversation) => ({
        ok: true,
        snapshot: { seq: 0, state: ready, entries: [], feed: "f", last: 0, older: {} },
        address:
          conversation.kind === "quark"
            ? { ...conversation, record: "r".repeat(32) }
            : conversation,
        asks: { approvals: [], questions: [] },
      }),
      request: async () => ({ ok: true }),
      news: () => () => {},
    },
    schedules: {
      snapshot: async () => ({ schedules: held }),
      subscribe: (listener) => {
        tell = (schedules, unsaved) => {
          held = schedules;
          listener({ schedules, ...(unsaved ? { unsaved } : {}) });
        };
        return () => {
          tell = () => {};
        };
      },
      add: async (owner, draft) => {
        asked.push({ add: owner, draft });
        await holding;
        return answer;
      },
      update: async (id, draft) => {
        asked.push({ update: id, draft });
        await holding;
        return answer;
      },
      remove: async (id) => {
        asked.push({ remove: id });
        await holding;
        return answer;
      },
      runNow: async (id) => {
        asked.push({ runNow: id });
        await holding;
        return answer;
      },
      continueAt: async () => answer,
    },
    ...noBranching,
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete (window as { matterAgent?: unknown }).matterAgent;
});

const ignore = () => {};
const MATTER = { kind: "matter" } as const;
const ready: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
};
const planning: ScheduleView = {
  id: "0b6f2a4e-8f7b-4c1e-9d2a-3e5f6a7b8c9d",
  conversation: MATTER,
  text: "Plan my day\nwith what's due",
  repeat: { kind: "days", days: ["mon", "tue", "wed", "thu", "fri"], hour: 9, minute: 0 },
  on: true,
  next: Date.parse("2026-10-27T08:00:00Z"),
};

async function show(
  entries: AgentEntry[] = [],
  conversation: ConversationAddress = MATTER,
  timeFormat: TimeFormat = "system",
) {
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={conversationHost({ timeFormat })}>
        <AgentConversationView
          label="Conversation"
          transcript={{ entries, name: "Claude", onOpenLink: ignore, onOpenAttachment: ignore }}
          schedules={conversation}
          composer={{
            conversation: "matter",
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
}

/** A button anywhere on the page, the editor's dialog too, by its accessible name. */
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
/** Picks `item` from the schedule's "…" menu. */
const fromMenu = async (schedule: string, item: string) => {
  await click(`More for ${schedule}`);
  await act(async () => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (each) => each.textContent?.trim() === item,
    );
    if (!found) throw new Error(`No ${item} for ${schedule}`);
    found.click();
  });
};
/** What the "…" menu of `schedule` offers. */
const menuOf = async (schedule: string) => {
  await click(`More for ${schedule}`);
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((each) =>
    each.textContent?.trim(),
  );
  await pressEscape();
  return items;
};
const named = (role: string, name: string) =>
  document.querySelector<HTMLElement>(`[role="${role}"][aria-label="${name}"]`);
/** The editor, by its title: "New schedule" or "Edit schedule". */
const editor = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-labelledby]')].find(
    (each) =>
      document.getElementById(each.getAttribute("aria-labelledby") ?? "")?.textContent === title,
  ) ?? null;
/** The editor's field under its label, or named by `aria-label`. */
const field = (label: string) => {
  const dialog = document.querySelector('[role="dialog"][aria-labelledby]');
  const labelled = [...(dialog?.querySelectorAll("label") ?? [])].find(
    (each) => each.textContent === label,
  );
  const control = labelled?.htmlFor
    ? document.getElementById(labelled.htmlFor)
    : dialog?.querySelector(`:is(input, textarea)[aria-label="${label}"]`);
  if (!control) throw new Error(`No field ${label}`);
  return control as HTMLInputElement | HTMLTextAreaElement;
};
const type = (label: string, value: string) =>
  act(async () => {
    const control = field(label);
    const prototype = Object.getPrototypeOf(control) as object;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(control, value);
    control.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** Picks how the schedule repeats. */
const pick = (label: string) =>
  act(async () => {
    const found = [...document.querySelectorAll('fieldset[aria-label="Schedule"] label')].find(
      (each) => each.textContent?.trim() === label,
    );
    found?.querySelector("input")?.click();
  });
const pressEscape = () =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
/** Opens the new schedule's editor from the + menu, as Schedule… does. */
const scheduleFromPlus = async () => {
  await click("Add to the message");
  await click("Schedule…");
};

test("with none yet, there is no clock: the + menu's Schedule… opens the editor, which refuses an empty message and saves a time on chosen days", async () => {
  await show();
  expect(button("Schedules")).toBeUndefined();
  await scheduleFromPlus();
  const dialog = editor("New schedule");
  expect(dialog).not.toBeNull();
  // Each field under its label, no help lines.
  expect(
    [...(dialog?.querySelectorAll(".matter-field-label") ?? [])].map((each) => each.textContent),
  ).toEqual(["Message", "Schedule", "Time", "Days", "Enabled"]);
  expect(field("Message").getAttribute("placeholder")).toBe("What should the agent do each time?");
  expect(button("Save")?.disabled).toBe(true);
  await type("Message", "   ");
  expect(button("Save")?.disabled).toBe(true);
  await type("Message", "Plan my day");
  await click("Saturday");
  await click("Sunday");
  await type("Time", "08:30");
  await click("Save");
  expect(asked).toEqual([
    {
      add: MATTER,
      draft: {
        text: "Plan my day",
        repeat: { kind: "days", days: ["mon", "tue", "wed", "thu", "fri"], hour: 8, minute: 30 },
        on: true,
      },
    },
  ]);
  expect(editor("New schedule")).toBeNull();
  await act(async () => tell([{ ...planning, text: "Plan my day" }]));
  expect(button("Schedules")).toBeDefined();
});

test("the editor saves every interval, and once at a date and time, switched off", async () => {
  await show();
  await scheduleFromPlus();
  await type("Message", "Check the build");
  await pick("Every interval");
  expect(editor("New schedule")?.textContent).toContain("Run every");
  await type("Hours between runs", "4");
  await click("Save");
  expect(asked.at(-1)).toEqual({
    add: MATTER,
    draft: { text: "Check the build", repeat: { kind: "hours", every: 4 }, on: true },
  });
  await scheduleFromPlus();
  await type("Message", "Call the bank");
  await pick("Once");
  await type("Date", "2026-10-30");
  await type("Time", "14:00");
  await act(async () => named("switch", "Enabled")?.click());
  await click("Save");
  expect(asked.at(-1)).toEqual({
    add: MATTER,
    draft: { text: "Call the bank", repeat: { kind: "once", at: "2026-10-30T14:00" }, on: false },
  });
});

test("the clock lists the conversation's schedules as rows: the switch turns one off at once, Edit opens the editor filled, Run now and Delete ask Matter", async () => {
  held = [planning];
  await show();
  await click("Schedules");
  const panel = named("dialog", "Schedules");
  // The message on one line, how it repeats, and when it runs next.
  expect(panel?.querySelector(".schedule-row-message")?.textContent).toBe("Plan my day");
  expect(panel?.querySelector(".schedule-row-when")?.textContent).toMatch(
    /^Weekdays at .+ · Next run /,
  );
  // A conversation's own list doesn't name the conversation.
  expect(panel?.querySelector(".schedule-row-conversation")).toBeNull();
  let release = () => {};
  holding = new Promise((resolve) => {
    release = resolve;
  });
  await act(async () => named("switch", "Plan my day")?.click());
  expect(named("switch", "Plan my day")?.getAttribute("aria-checked")).toBe("false");
  expect(asked).toEqual([
    { update: planning.id, draft: { text: planning.text, repeat: planning.repeat, on: false } },
  ]);
  holding = undefined;
  await act(async () => {
    tell([{ ...planning, on: false, next: undefined }]);
    release();
  });
  expect(panel?.querySelector(".schedule-row-when")?.textContent).toMatch(/ · Paused$/);
  await fromMenu("Plan my day", "Edit");
  expect(editor("Edit schedule")).not.toBeNull();
  expect(field("Message").value).toBe(planning.text);
  expect(named("switch", "Enabled")?.getAttribute("aria-checked")).toBe("false");
  await pick("Every interval");
  await type("Hours between runs", "4");
  await click("Save");
  expect(asked.at(-1)).toEqual({
    update: planning.id,
    draft: { text: planning.text, repeat: { kind: "hours", every: 4 }, on: false },
  });
  await click("Schedules");
  await fromMenu("Plan my day", "Run now");
  expect(asked.at(-1)).toEqual({ runNow: planning.id });
  await fromMenu("Plan my day", "Delete");
  expect(asked.at(-1)).toEqual({ remove: planning.id });
});

test("Continue at reset offers only Delete: no switch, no Edit, no Run now", async () => {
  held = [
    {
      ...planning,
      text: "continue",
      repeat: {
        kind: "reset",
        at: Date.parse("2026-10-27T14:00:00Z"),
        turn: "t-1",
        engine: "claude",
      },
    },
  ];
  await show();
  await click("Schedules");
  expect(named("switch", "continue")).toBeNull();
  expect(await menuOf("continue")).toEqual(["Delete"]);
});

test("a skipped run says why, and a change Matter refuses says why on its row", async () => {
  held = [
    {
      ...planning,
      last: {
        outcome: "skipped",
        at: Date.parse("2026-10-26T08:00:00Z"),
        reason: "It didn't go: Code is off.",
      },
    },
  ];
  answer = { ok: false, problem: { message: "The disk is full." } };
  await show();
  await click("Schedules");
  const panel = named("dialog", "Schedules");
  expect(panel?.querySelector(".schedule-row-problem")?.textContent).toBe(
    "It didn't go: Code is off.",
  );
  expect(panel?.textContent).not.toContain("Skipped");
  await fromMenu("Plan my day", "Delete");
  expect(panel?.querySelector('[role="alert"]')?.textContent).toContain("The disk is full.");
  expect(named("switch", "Plan my day")).not.toBeNull();
});

test("while Matter can't save the schedules, the list says so once, and not once a save goes through", async () => {
  held = [planning, { ...planning, id: "b5c6d7e8-0000-4000-8000-000000000002", text: "Review" }];
  await show();
  await click("Schedules");
  const panel = named("dialog", "Schedules");
  await act(async () => tell(held, true));
  expect(panel?.textContent?.split("Matter couldn't save its schedules.").length).toBe(2);
  await act(async () => tell(held));
  expect(panel?.textContent).not.toContain("Matter couldn't save its schedules.");
});

test("a schedule being saved holds the editor until Matter answers, and a refusal stays in it; Escape then leaves it unsaved", async () => {
  held = [planning];
  answer = { ok: false, problem: { message: "The disk is full." } };
  let release = () => {};
  holding = new Promise((resolve) => {
    release = resolve;
  });
  await show();
  await click("Schedules");
  await click("New schedule");
  await type("Message", "Check the build");
  await click("Save");
  await pressEscape();
  expect(editor("New schedule")).not.toBeNull();
  expect(field("Message").matches(":disabled")).toBe(true);
  await act(async () => release());
  expect(editor("New schedule")?.querySelector('[role="alert"]')?.textContent).toContain(
    "The disk is full.",
  );
  expect(field("Message").value).toBe("Check the build");
  expect(field("Message").matches(":disabled")).toBe(false);
  await pressEscape();
  expect(editor("New schedule")).toBeNull();
  expect(asked).toHaveLength(1);
});

test("a new schedule goes to the agent the editor opened on, even once another is made under its key", async () => {
  const agent = (record: string): ConversationAddress => ({
    kind: "quark",
    installation: "code-1",
    key: "builder",
    record,
  });
  await show([], agent("a".repeat(32)));
  await scheduleFromPlus();
  await type("Message", "Check the build");
  // The quark makes the agent again under its key while the editor is open.
  await show([], agent("b".repeat(32)));
  answer = { ok: false, problem: { message: "This conversation's agent is gone." } };
  await click("Save");
  expect(asked).toMatchObject([{ add: agent("a".repeat(32)) }]);
  expect(editor("New schedule")?.querySelector('[role="alert"]')?.textContent).toContain(
    "This conversation's agent is gone.",
  );
  expect(field("Message").value).toBe("Check the build");
});

test("closing the editor gives the keyboard back to the clock, or, opened from the + menu, to the + button", async () => {
  held = [planning];
  await show();
  await click("Schedules");
  await click("New schedule");
  await click("Cancel");
  expect(editor("New schedule")).toBeNull();
  expect(document.activeElement).toBe(button("Schedules"));
  held = [];
  await act(async () => tell([]));
  await scheduleFromPlus();
  await pressEscape();
  expect(button("Schedules")).toBeUndefined();
  expect(document.activeElement).toBe(button("Add to the message"));
});

test("a message a schedule sent names that schedule; the person's own doesn't", async () => {
  held = [planning];
  const message = (id: string, text: string, scheduled: boolean): AgentEntry => ({
    kind: "message",
    id,
    at: 1,
    from: { kind: "person" },
    text,
    delivery: { state: "accepted", turn: id },
    ...(scheduled ? { schedule: { id: planning.id, occurrence: `${planning.id}@1` } } : {}),
  });
  await show([message("m1", "Plan my day", true), message("m2", "And lunch?", false)]);
  const rows = [...container.querySelectorAll<HTMLElement>("[data-entry]")];
  const said = (text: string) => rows.find((row) => row.textContent?.includes(text))?.textContent;
  expect(said("Plan my day")).toContain(repeatText(planning.repeat, { format: "system" }));
  expect(said("And lunch?")).not.toContain(repeatText(planning.repeat, { format: "system" }));
});

test("a quark agent's own conversation has schedules", async () => {
  await act(async () =>
    root.render(
      <QuarkScopeContext.Provider value={{ id: "code", installation: "code-1" }}>
        <AgentConversation agent={{ key: "builder", name: "Builder" }} onOpenLink={ignore} />
      </QuarkScopeContext.Provider>,
    ),
  );
  await scheduleFromPlus();
  await type("Message", "Check the build");
  await click("Save");
  // Set on the very agent the window shows: one made again under its key isn't it.
  expect(asked).toMatchObject([
    { add: { kind: "quark", installation: "code-1", key: "builder", record: "r".repeat(32) } },
  ]);
});

test("a one-off that went opens its editor on, so saving it for another day sets it again", async () => {
  const sent: ScheduleView = {
    ...planning,
    text: "Call the bank",
    repeat: { kind: "once", at: "2026-10-30T14:00" },
    on: false,
    last: { outcome: "sent", at: Date.parse("2026-10-30T13:00:00Z") },
  };
  held = [sent];
  await show();
  await click("Schedules");
  expect(named("dialog", "Schedules")?.querySelector(".schedule-row-when")?.textContent).toMatch(
    / · Sent /,
  );
  await fromMenu("Call the bank", "Edit");
  expect(field("Date").value).toBe("2026-10-30");
  await type("Date", "2026-11-06");
  await click("Save");
  const draft: ScheduleDraft = {
    text: "Call the bank",
    repeat: { kind: "once", at: "2026-11-06T14:00" },
    on: true,
  };
  expect(asked.at(-1)).toEqual({ update: sent.id, draft });
});

test.each([
  ["24h", "16:30"],
  ["12h", "4:30 PM"],
] as const)(
  "a schedule's time reads in the %s format the person chose, and what they type in either counts",
  async (format, written) => {
    held = [
      {
        ...planning,
        repeat: { ...planning.repeat, hour: 16, minute: 30 } as ScheduleView["repeat"],
      },
    ];
    await show([], MATTER, format);
    await click("Schedules");
    await fromMenu("Plan my day", "Edit");
    expect(field("Time").value).toBe(written);
    await type("Time", "25:00");
    expect(field("Time").getAttribute("aria-invalid")).toBe("true");
    expect(button("Save")?.disabled).toBe(true);
    await type("Time", "7:05 am");
    await click("Save");
    expect(asked.at(-1)).toMatchObject({ draft: { repeat: { hour: 7, minute: 5 } } });
  },
);
