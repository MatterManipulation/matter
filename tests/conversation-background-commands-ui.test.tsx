// @vitest-environment jsdom
// The commands an agent left running in the background, in the strip over the message box beside its subagents.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import { WindowFrameContext } from "../src/ui/frame.tsx";
import { conversationHost } from "./bridge-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
const NOW = 100_000_000;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete (window as { matterAgent?: unknown }).matterAgent;
  vi.useRealTimers();
});

type Command = NonNullable<AgentState["backgroundCommands"]>[number];
const ignore = () => {};
const serve: Command = {
  call: "serve",
  command: "pnpm dev\n  --port 5173",
  since: NOW - 6 * 60_000,
};
const tests: Command = { call: "tests", command: "pnpm test", since: NOW - 2 * 60_000 };
const subagent = (id: string, state: "running" | "done"): AgentEntry => ({
  kind: "tool",
  id,
  at: NOW - 8 * 60_000,
  turn: "t",
  title: "Task",
  status: state === "running" ? "in_progress" : "completed",
  subagent: {
    description: id,
    state,
    runs: { engine: "claude" },
    startedAt: NOW - 3 * 60_000,
    ...(state === "running" ? {} : { endedAt: NOW - 1_000 }),
  },
});

async function show(commands: readonly Command[], entries: AgentEntry[] = [], compact = false) {
  await act(async () =>
    root.render(
      <WindowFrameContext.Provider
        value={compact ? ({ compact: true, inSight: true } as never) : null}
      >
        <ConversationHostContext.Provider value={conversationHost({})}>
          <AgentConversationView
            label="Conversation"
            transcript={{
              entries,
              name: "Claude",
              owner: { kind: "matter" },
              onOpenLink: ignore,
              onOpenAttachment: ignore,
            }}
            backgroundCommands={commands}
            composer={{
              conversation: "c",
              draft: EMPTY_DRAFT,
              onDraftChange: ignore,
              onSend: async () => {},
              onStop: async () => {},
              availability: { kind: "ready" },
            }}
          />
        </ConversationHostContext.Provider>
      </WindowFrameContext.Provider>,
    ),
  );
}
const acting = (
  answer: (action: { op: string; call: string }) => { ok: boolean; problem?: object },
) => {
  const acts: unknown[] = [];
  Object.defineProperty(window, "matterAgent", {
    configurable: true,
    value: {
      act: async (_owner: unknown, action: { op: string; call: string }) => {
        acts.push(action);
        return answer(action);
      },
      schedules: { list: async () => [], onChange: () => () => {} },
    },
  });
  return acts;
};

/** The strip, by the name it has for what it holds. */
const NAMES = ["Subagents", "Background commands", "Subagents and background commands"];
const strip = () =>
  [...container.querySelectorAll("section[aria-label]")].find((each) =>
    NAMES.includes(each.getAttribute("aria-label") ?? ""),
  );
const name = () => strip()?.getAttribute("aria-label");
const line = () => {
  const found = strip()?.querySelector<HTMLButtonElement>("button[aria-expanded]");
  if (!found) throw new Error("No line");
  return found;
};
const press = (element: Element | null | undefined) =>
  act(async () => {
    if (!(element instanceof HTMLElement)) throw new Error("Nothing to press");
    element.click();
  });
const named = (words: string) =>
  [...(strip()?.querySelectorAll("button") ?? [])].find((each) =>
    [each.textContent, each.getAttribute("aria-label")].includes(words),
  );
const list = () => strip()?.querySelector("section[aria-label$=list]");
/** The command rows, by what each says it runs. */
const commandRows = (where: Element | null | undefined = strip()) =>
  [...(where?.querySelectorAll("[data-command]") ?? [])].map((row) => row.textContent);

test("one command alone: folded, the line names it with its time and its Stop beside; open, its row is the top line, its command's first line with the whole on hover, its time and its Stop", async () => {
  await show([serve]);
  expect(name()).toBe("Background commands");
  expect(line().textContent).toBe("Running · pnpm dev6m");
  expect(line().querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Running");
  expect(named("Stop pnpm dev")).toBeDefined();
  await press(line());
  expect(strip()?.textContent).not.toContain("at work");
  expect(commandRows()).toEqual(["pnpm dev6m"]);
  expect(strip()?.querySelector("[data-command] [title]")?.getAttribute("title")).toBe(
    "pnpm dev\n  --port 5173",
  );
  expect(named("Stop pnpm dev")).toBeDefined();
  expect(list()).toBeNull();
  await press(line());
  expect(line().textContent).toBe("Running · pnpm dev6m");
});

test("its time counts on past a minute, folded and open, as the timeline's does", async () => {
  await show([serve]);
  await act(async () => vi.advanceTimersByTime(14_000));
  expect(line().textContent).toBe("Running · pnpm dev6m 14s");
  await press(line());
  await act(async () => vi.advanceTimersByTime(1_000));
  expect(commandRows()).toEqual(["pnpm dev6m 15s"]);
});

test("the folded line's Stop stops its command, and a refusal is said under it", async () => {
  const acts = acting(() => ({ ok: false, problem: { message: "This command can't be stopped" } }));
  await show([serve]);
  await press(named("Stop pnpm dev"));
  expect(acts).toEqual([{ op: "stop-command", call: "serve" }]);
  expect(line().getAttribute("aria-expanded")).toBe("false");
  expect(strip()?.querySelector('[role="alert"]')?.textContent).toBe(
    "This command can't be stopped",
  );
});

test("a command and a subagent count together, the command listed under the subagent, and an ended command leaves no count", async () => {
  await show([tests], [subagent("Types", "running")]);
  expect(name()).toBe("Subagents and background commands");
  expect(line().textContent).toBe("2 at work3m");
  expect(named("Stop pnpm test")).toBeUndefined();
  await press(line());
  expect(line().textContent).toBe("2 at work");
  expect(commandRows(list())).toEqual(["pnpm test2m"]);
  expect(list()?.querySelector('button[aria-label="Open Types"]')).not.toBeNull();
  await show([], [subagent("Types", "running")]);
  expect(name()).toBe("Subagents");
  expect(commandRows()).toEqual([]);
  await show([]);
  expect(strip()).toBeUndefined();
});

test("Stop stops that command, a refusal said on its row; Stop all stops the subagents and the commands", async () => {
  let refuse = true;
  const acts = acting(() =>
    refuse ? { ok: false, problem: { message: "This command can't be stopped" } } : { ok: true },
  );
  await show([serve]);
  await press(line());
  await press(named("Stop pnpm dev"));
  expect(acts).toEqual([{ op: "stop-command", call: "serve" }]);
  expect(strip()?.querySelector('[role="alert"]')?.textContent).toBe(
    "This command can't be stopped",
  );
  refuse = false;
  acts.length = 0;
  await show([serve, tests], [subagent("Types", "running")]);
  await press(named("Stop all"));
  expect(acts).toEqual([
    { op: "stop-subagent", call: "Types" },
    { op: "stop-command", call: "serve" },
    { op: "stop-command", call: "tests" },
  ]);
});

test("a command that starts while a count is pressed lets the count go", async () => {
  const ended = [subagent("Old", "done")];
  await show([], ended);
  await press(line());
  await press(named("1 finished"));
  expect(named("1 finished")?.getAttribute("aria-pressed")).toBe("true");
  await show([serve], ended);
  expect(named("1 finished")?.getAttribute("aria-pressed")).toBe("false");
  expect(commandRows()).toEqual(["pnpm dev6m"]);
});
