// @vitest-environment jsdom

import { ConversationHostContext, GluonHostContext } from "@matter/ui/host";
import { act, type ReactElement, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  AgentControlResult,
  AgentControlsBridge,
  AgentPersonAct,
  AgentWindowRequest,
  ConversationAsks,
  ConversationNews,
  ConversationRead,
} from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { failureError } from "../src/sdk/errors.ts";
import { type Favourite, favouritesToggled } from "../src/sdk/preferences.ts";
import { AgentConversationView } from "../src/ui/conversation/AgentConversationView.tsx";
import { agentBar } from "../src/ui/conversation/agent-bar.tsx";
import { ConversationComposer } from "../src/ui/conversation/Composer.tsx";
import { useConversation } from "../src/ui/conversation/conversation-store.ts";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import { PendingPanel } from "../src/ui/conversation/RequestCards.tsx";
import { ConversationTranscript } from "../src/ui/conversation/Transcript.tsx";
import type { GluonShowing } from "../src/ui/gluons/host.ts";
import {
  agentBridge,
  conversationHost,
  gluonHost,
  noBranching,
  noConversation,
  noCopyBack,
  noSchedules,
  noTakeBack,
} from "./bridge-fixture.ts";
import { hostedRoot } from "./hosted-root.tsx";
import { boxText, drafted, layoutStubs, messageBox } from "./message-box-fixture.ts";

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
  delete window.matterAgent;
  vi.useRealTimers();
});
const render = (element: ReactElement) => act(async () => root.render(element));
function button(name: string, scope: ParentNode = container) {
  const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
}
const click = (element: HTMLElement) => act(async () => element.click());
function region(name: string) {
  const found = container.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
  if (!found) throw new Error(`No region named ${name}`);
  return found;
}
const ignore = () => {};
const stream: AgentEntry[] = [
  {
    kind: "message",
    id: "m",
    at: 1,
    from: { kind: "person" },
    text: "Read this",
    delivery: { state: "accepted", turn: "t" },
  },
  { kind: "reply", id: "r", at: 2, turn: "t", text: "Reading." },
];

function deferred() {
  let resolve = () => {};
  let reject = (_error: unknown) => {};
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** An agent's state with the controls a test gives it. */
const agentState = (more: Partial<AgentState> = {}): AgentState => ({
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
  ...more,
});
const writer: ConversationAddress = {
  kind: "quark",
  installation: "installation",
  key: "writer",
  record: "life-1",
};
const done = async (): Promise<AgentControlResult> => ({ ok: true });
/** The person's act, on the agents the test set as Matter's. */
const acted = (owner: ConversationAddress, act: AgentPersonAct) =>
  (window.matterAgent as unknown as AgentControlsBridge).act(owner, act);
/** A message box whose foot carries an agent's controls, as its conversation draws them. */
function boxWith(
  state: AgentState,
  request: (request: AgentWindowRequest) => Promise<AgentControlResult> = done,
  owner: ConversationAddress = writer,
  conversation = "team",
) {
  return (
    <ConversationComposer
      conversation={conversation}
      draft={drafted("")}
      onDraftChange={ignore}
      availability={{ kind: "ready" }}
      running={state.running}
      onSend={async () => {}}
      onStop={async () => {}}
      bar={agentBar(owner, state, request, acted)}
    />
  );
}
const picker = () => button("Agent and model");
const twoModels = [
  { value: "small", name: "Small" },
  { value: "large", name: "Large" },
];
const askOrFull = [
  { value: "ask", name: "Ask" },
  { value: "full", name: "Full" },
];

function menuItem(name: string) {
  const text = (node: Node): string =>
    node instanceof Element && node.getAttribute("aria-hidden") === "true"
      ? ""
      : node.nodeType === Node.TEXT_NODE
        ? (node.textContent ?? "")
        : [...node.childNodes].map(text).join("");
  const item = [
    ...container.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="radio"]'),
  ].find((item) => text(item).trim() === name);
  if (!item) throw new Error(`No option named ${name}`);
  return item;
}

test("a model's star adds it to the star's list, which holds every agent's starred models; picking one there moves to its agent and model", async () => {
  const { engineChoice } = await import("../src/agent/engines.ts");
  let starred: readonly Favourite[] = [];
  const asked: unknown[] = [];
  const draw = () =>
    render(
      <ConversationHostContext.Provider
        value={conversationHost({
          favourites: {
            list: starred,
            toggle: (favourite) => {
              starred = favouritesToggled(starred, favourite);
            },
          },
        })}
      >
        {boxWith(
          agentState({
            engines: [engineChoice("claude"), engineChoice("codex")],
            options: [
              {
                id: "model",
                name: "Model",
                value: "default",
                values: [
                  { value: "opus", name: "Opus 5.5" },
                  { value: "sonnet", name: "Sonnet 5.5" },
                ],
                default: "opus",
              },
            ],
          }),
          async (request) => {
            asked.push(request);
            return { ok: true };
          },
        )}
      </ConversationHostContext.Provider>,
    );
  await draw();
  await click(picker());
  // The star's list is first in the rail; with nothing starred it says so.
  await click(button("Favourites"));
  expect(container.querySelector('[role="radiogroup"][aria-label="Favourites"]')?.textContent).toBe(
    "No favourites yet",
  );
  await click(button("Claude"));
  await click(button("Star Sonnet 5.5"));
  expect(starred).toEqual([{ engine: "claude", model: "sonnet", name: "Sonnet 5.5" }]);
  // Another agent's, starred in its own picker.
  starred = [...starred, { engine: "codex", model: "gpt-6", name: "GPT-6" }];
  await draw();
  expect(button("Unstar Sonnet 5.5").getAttribute("aria-pressed")).toBe("true");
  await click(button("Favourites"));
  const rows = () =>
    [
      ...container.querySelectorAll(
        '[role="radiogroup"][aria-label="Favourites"] [role="radio"] .matter-menu-name',
      ),
    ].map((name) => name.textContent);
  expect(rows()).toEqual(["Sonnet 5.5", "GPT-6"]);
  // Each with its agent's icon.
  expect(
    container.querySelector('[role="radiogroup"][aria-label="Favourites"] [data-agent="codex"]'),
  ).not.toBeNull();
  // Another agent's: the conversation moves to it, on that model.
  await click(menuItem("GPT-6"));
  expect(asked.at(-1)).toEqual({ op: "switch-engine", engine: "codex", model: "gpt-6" });
});

test("the model picker keeps retry guidance for an agent whose choices could not be read", async () => {
  const { engineChoice } = await import("../src/agent/engines.ts");
  const host = conversationHost({
    engineOptions: async () => {
      throw failureError({
        code: "ENGINE_OPTIONS_FAILED",
        message: "Claude's choices couldn't be read.",
        guidance: "Try again in a minute.",
      });
    },
  });
  await render(
    <ConversationHostContext.Provider value={host}>
      {boxWith(
        agentState({ engine: "codex", engines: [engineChoice("codex"), engineChoice("claude")] }),
      )}
    </ConversationHostContext.Provider>,
  );
  await click(picker());
  await click(button("Claude"));
  expect(container.querySelector(".conversation-picker-other")?.textContent).toBe(
    "Claude's choices couldn't be read. Try again in a minute.",
  );
});

test("an agent pressed in the rail only shows its models: the conversation moves when one is picked, and on the agent's own model with none named", async () => {
  const { engineChoice } = await import("../src/agent/engines.ts");
  const moves: unknown[] = [];
  let opened = 0;
  const draw = () =>
    render(
      <ConversationHostContext.Provider
        value={conversationHost({
          openAgents: () => {
            opened += 1;
          },
          engineOptions: async (engine) => {
            if (engine === "claude" || engine === "opencode")
              throw Object.assign(new Error("OpenCode isn't downloaded."), {
                code: "ENGINE_OPTIONS_NEED_SETUP",
              });
            return {
              options:
                engine === "codex"
                  ? [
                      {
                        id: "model",
                        name: "Model",
                        value: "default",
                        values: [
                          { value: "gpt-6", name: "GPT-6" },
                          { value: "gpt-6-mini", name: "GPT-6 mini" },
                        ],
                        default: "gpt-6",
                      },
                    ]
                  : [],
            };
          },
        })}
      >
        {boxWith(
          agentState({
            engines: [
              engineChoice("claude"),
              engineChoice("codex"),
              engineChoice("opencode"),
              engineChoice("pi"),
            ],
            options: [
              {
                id: "model",
                name: "Model",
                value: "default",
                values: [
                  { value: "opus", name: "Opus 5.5" },
                  { value: "sonnet", name: "Sonnet 5.5" },
                ],
                default: "opus",
              },
            ],
          }),
          async (request) => {
            if ((request as { op: string }).op === "switch-engine") moves.push(request);
            return { ok: true };
          },
        )}
      </ConversationHostContext.Provider>,
    );
  const models = () =>
    [
      ...container.querySelectorAll<HTMLElement>(
        '[role="radiogroup"][aria-label="Model"] [role="radio"]',
      ),
    ].map((row) => [
      row.querySelector(".matter-menu-name")?.textContent,
      row.getAttribute("aria-checked"),
    ]);
  await draw();
  await click(picker());
  await click(button("Codex"));
  // Looking is not choosing: Codex's models show, none checked, nothing asked.
  expect(moves).toEqual([]);
  expect(button("Codex").getAttribute("aria-checked")).toBe("true");
  expect(models()).toEqual([
    ["GPT-6", "false"],
    ["GPT-6 mini", "false"],
  ]);
  expect(picker().title).toContain("Claude");
  // Back to the agent it is on, and its own models again.
  await click(button("Claude"));
  expect(models()).toEqual([
    ["Opus 5.5", "true"],
    ["Sonnet 5.5", "false"],
  ]);
  // An agent with no models to list is taken by its one row.
  await click(button("Pi"));
  expect(models()).toEqual([]);
  expect(button("Use Pi")).not.toBeNull();
  // One that needs setting up says so and leads to Settings, moving nothing.
  await click(button("OpenCode"));
  expect(container.querySelector(".conversation-picker-other")?.textContent).toBe(
    "OpenCode isn't downloaded.Set up OpenCode",
  );
  await click(button("Set up OpenCode"));
  expect(opened).toBe(1);
  expect(moves).toEqual([]);
  await click(picker());
  // A model picked there moves the conversation, on that model.
  await click(button("Codex"));
  await click(menuItem("GPT-6 mini"));
  expect(moves).toEqual([{ op: "switch-engine", engine: "codex", model: "gpt-6-mini" }]);
});

test("a helper's box changes its model, effort and mode as any conversation's, and offers no engine move", async () => {
  const asked: string[] = [];
  const acts: string[] = [];
  Object.defineProperty(window, "matterAgent", {
    configurable: true,
    value: {
      schedules: noSchedules,
      act: async (
        _owner: ConversationAddress,
        action: { op: string; mode?: string; on?: boolean },
      ) => {
        acts.push(action.op === "set-mode" ? `mode ${action.mode}` : action.op);
        return { ok: true };
      },
    },
  });
  const helper: ConversationAddress = {
    kind: "helper",
    parent: { kind: "matter" },
    helper: "a".repeat(32),
  };
  const modes = [...askOrFull, { value: "plan", name: "Plan" }];
  await render(
    boxWith(
      agentState({
        options: [{ id: "model", name: "Model", value: "small", values: twoModels }],
        mode: { id: "ask", name: "Ask", values: modes, plan: "plan" },
      }),
      async (request) => {
        asked.push(request.op === "set-option" ? `${request.option}=${request.value}` : request.op);
        return { ok: true };
      },
      helper,
    ),
  );
  await click(picker());
  await click(menuItem("Large"));
  expect(asked).toEqual(["model=large"]);
  // Its mode is the person's to set, broader than its tree's too; a helper
  // plans nothing, so its Plan is its read-only mode, set as any other.
  if (picker().getAttribute("aria-expanded") !== "true") await click(picker());
  await click(button("Permissions"));
  await click(menuItem("Full"));
  if (picker().getAttribute("aria-expanded") !== "true") await click(picker());
  await click(button("Permissions"));
  await click(menuItem("Plan"));
  expect(acts).toEqual(["mode full", "mode plan"]);
  // No engine to move to.
  expect(asked).toEqual(["model=large"]);
});

test("changing the permission owner closes its menu before a choice can target another agent", async () => {
  const modes = new Map([
    ["one", "ask"],
    ["two", "ask"],
  ]);
  const bridge: AgentControlsBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    schedules: noSchedules,
    ...noBranching,
    attach: async (source) => ({
      ok: false,
      name: source.name,
      message: "Not here",
    }),
    openAttachment: async () => ({ ok: true }),
    act: async (owner, action) => {
      if (owner.kind !== "quark") throw new Error("A quark's mode reached Matter's own agent");
      if (action.op === "set-mode") modes.set(owner.key, action.mode);
      return { ok: true };
    },
    conversation: noConversation,
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
  const controls = (key: string) =>
    boxWith(
      agentState({ mode: { id: modes.get(key) ?? "ask", name: "Ask", values: askOrFull } }),
      done,
      { kind: "quark", installation: "installation", key, record: "life-1" },
    );
  await render(controls("one"));
  await click(picker());
  await click(button("Permissions"));
  expect(container.querySelector('[role="menu"]')).not.toBeNull();
  await render(controls("two"));
  expect(container.querySelector('[role="menu"]')).toBeNull();
  expect([...modes.values()]).toEqual(["ask", "ask"]);
  if (!container.querySelector('[role="dialog"][aria-label="Agent and model"]'))
    await click(picker());
  await click(button("Permissions"));
  await click(menuItem("Full"));
  expect([...modes.values()]).toEqual(["ask", "full"]);
});

test.each(["send", "stop"] as const)(
  "a pending %s and its rejection belong only to their conversation",
  async (action) => {
    const pending = { one: deferred(), two: deferred() };
    const composer = (conversation: keyof typeof pending) => (
      <ConversationComposer
        conversation={conversation}
        draft={drafted(action === "send" ? `${conversation}'s draft` : "")}
        onDraftChange={ignore}
        running={action === "stop"}
        availability={{ kind: "ready" }}
        onSend={() => pending[conversation].promise}
        onStop={() => pending[conversation].promise}
      />
    );
    const label = action === "send" ? "Send" : "Stop";
    const busy = action === "send" ? "Sending" : "Stopping";
    await render(composer("one"));
    await click(button(label));
    if (action === "send") expect(button(busy).disabled).toBe(true);
    await render(composer("two"));
    expect(button(label).disabled).toBe(false);
    await click(button(label));
    await act(async () =>
      pending.one.reject(matterFailureOf({ code: "ONE_REFUSED", message: "Refused" })),
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
    if (action === "send") expect(button(busy).disabled).toBe(true);
    await act(async () => pending.two.resolve());
    if (action === "send") expect(button(label).disabled).toBe(false);
  },
);

test.each(["resolve", "reject"] as const)(
  "an old option change cannot %s into another conversation",
  async (outcome) => {
    const pending = { one: deferred(), two: deferred() };
    const controls = (conversation: keyof typeof pending) =>
      boxWith(
        agentState({
          options: [{ id: "model", name: "Model", value: "small", values: twoModels }],
        }),
        () => pending[conversation].promise.then(() => ({ ok: true as const })),
        writer,
        conversation,
      );
    /** Whether the model waits on a change: read in the picker's menu, closed again after. */
    const busy = async () => {
      await click(picker());
      const waiting = menuItem("Small").getAttribute("aria-disabled") === "true";
      await click(picker());
      return waiting;
    };
    await render(controls("one"));
    await click(picker());
    await click(menuItem("Large"));
    expect(await busy()).toBe(true);
    await render(controls("two"));
    expect(await busy()).toBe(false);
    await click(picker());
    await click(menuItem("Large"));
    await act(async () => {
      if (outcome === "reject")
        pending.one.reject(matterFailureOf({ code: "ONE_REFUSED", message: "Refused" }));
      else pending.one.resolve();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(await busy()).toBe(true);
    await act(async () => pending.two.resolve());
    expect(await busy()).toBe(false);
  },
);

test("a public composer retains refused work, then sends, stops and changes an advertised option", async () => {
  let refusing = true;
  function Host() {
    const [draft, setDraft] = useState(drafted("Keep my words"));
    const [entries, setEntries] = useState<AgentEntry[]>([]);
    const [running, setRunning] = useState(false);
    const [model, setModel] = useState("small");
    return (
      <>
        <ConversationTranscript
          entries={entries}
          name="Alice"
          onOpenLink={ignore}
          onOpenAttachment={ignore}
        />
        <ConversationComposer
          conversation="team"
          draft={draft}
          onDraftChange={setDraft}
          availability={{ kind: "ready" }}
          running={running}
          onSend={async (text) => {
            if (refusing)
              throw matterFailureOf({
                code: "SEND_REFUSED",
                message: "The journal is unavailable.",
              });
            setEntries([
              {
                kind: "message",
                id: "m",
                at: 1,
                from: { kind: "person" },
                text,
                delivery: { state: "accepted" },
              },
            ]);
            setDraft(drafted(""));
            setRunning(true);
          }}
          onStop={async () => setRunning(false)}
          bar={agentBar(
            writer,
            agentState({
              running,
              options: [{ id: "model", name: "Model", value: model, values: twoModels }],
            }),
            async (request) => {
              if (request.op === "set-option") setModel(request.value);
              return { ok: true };
            },
            acted,
          )}
        />
      </>
    );
  }
  await render(<Host />);
  await click(button("Send"));
  // The person reads the problem itself; its code is for agents.
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "The journal is unavailable.",
  );
  expect(container.querySelector('[role="alert"]')?.textContent).not.toContain("SEND_REFUSED");
  const box = await messageBox(container, "Message");
  expect(boxText(box)).toBe("Keep my words");
  refusing = false;
  await click(button("Send"));
  expect(container.querySelector('[role="log"]')?.textContent).toContain("Keep my words");
  expect(boxText(box)).toBe("");
  expect(picker().disabled).toBe(false);
  await click(button("Stop"));
  expect(picker().disabled).toBe(false);
  await click(picker());
  await click(menuItem("Large"));
  expect(picker().textContent).toContain("Large");
});

test("approval, question and mode actions go through Matter for the exact displayed owner", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const listeners = new Set<(news: ConversationNews) => void>();
  const owners = ["one", "two"].map((key) => ({
    kind: "quark" as const,
    installation: "installation",
    key,
    record: `life-${key}`,
  }));
  const records = owners.map((owner) => ({ owner, allowed: false, reply: "", mode: "ask" }));
  let stale = false;
  const asksOf = (record: (typeof records)[number]): ConversationAsks => ({
    approvals: record.allowed
      ? []
      : [
          {
            id: "approval",
            askedAt: 1,
            title: "Write report",
            options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
          },
        ],
    questions: record.reply
      ? []
      : [
          {
            id: "question",
            askedAt: 1,
            message: "Name the task",
            fields: [{ key: "name", kind: "text", title: "Task name", required: true }],
          },
        ],
  });
  let seq = 0;
  const state = {
    engine: "claude",
    connection: "ready",
    running: false,
    settled: true,
    options: [],
    waiting: [],
  } as const;
  const bridge: AgentControlsBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    schedules: noSchedules,
    ...noBranching,
    attach: async (source) => ({
      ok: false,
      name: source.name,
      message: "Not here",
    }),
    openAttachment: async () => ({ ok: true }),
    conversation: {
      ...noConversation,
      snapshot: async (conversation) => {
        const record = records.find(
          (each) => conversation.kind === "quark" && each.owner.key === conversation.key,
        );
        if (!record) throw new Error("Unknown agent");
        return {
          ok: true,
          address: record.owner,
          snapshot: { seq, state, entries: [], feed: "f", last: 0, older: {} },
          asks: asksOf(record),
        };
      },
      news: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    act: async (owner, action) => {
      if (owner.kind !== "quark") throw new Error("A quark's answer reached Matter's own agent");
      const record = records.find(
        (record) =>
          record.owner.installation === owner.installation && record.owner.key === owner.key,
      );
      if (!record) throw new Error("Unknown owner");
      if (stale && action.op === "answer")
        return {
          ok: false,
          problem: { code: "AGENT_REQUEST_GONE", message: "This request ended." },
        };
      if (action.op === "answer") record.allowed = true;
      if (action.op === "reply" && action.reply.action === "accept")
        record.reply = String(action.reply.content.name);
      if (action.op === "set-mode") record.mode = action.mode;
      seq += 1;
      for (const listener of listeners)
        listener({
          type: "change",
          address: record.owner,
          change: { seq, feed: "f", state },
          asks: asksOf(record),
        });
      return { ok: true };
    },
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
  function Agent({ agent }: { agent: string }) {
    const { view } = useConversation({ kind: "quark", installation: "installation", key: agent });
    const record = records.find((record) => record.owner.key === agent);
    if (view.status !== "ready" || !record) return <p role="status">Loading</p>;
    const { owner } = record;
    return (
      <>
        <PendingPanel
          onOpenLink={() => {}}
          asks={[
            ...view.asks.approvals.map((approval) => ({
              request: { owner, kind: "approval" as const, approval },
            })),
            ...view.asks.questions.map((question) => ({
              request: { owner, kind: "question" as const, question },
            })),
          ]}
          calls={new Map()}
        />
        {boxWith(
          agentState({ mode: { id: record.mode, name: "Ask", values: askOrFull } }),
          done,
          owner,
        )}
      </>
    );
  }
  const Host = ({ agent }: { agent: string }) => <Agent key={agent} agent={agent} />;
  await render(<Host agent="one" />);
  await act(async () => vi.advanceTimersByTime(700));
  await click(button("Allow"));
  expect(records.map((record) => record.allowed)).toEqual([true, false]);
  const field = container.querySelector<HTMLInputElement>("input");
  if (!field) throw new Error("No task name field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "Alpha");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // The question moved up as the approval went, so it waits its moment again.
  await act(async () => vi.advanceTimersByTime(700));
  await click(button("Send"));
  expect(records.map((record) => record.reply)).toEqual(["Alpha", ""]);
  await render(<Host agent="two" />);
  await click(picker());
  await click(button("Permissions"));
  const full = [...container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (item) => item.textContent?.trim() === "Full",
  );
  if (!full) throw new Error("No Full option");
  await click(full);
  expect(records.map((record) => record.mode)).toEqual(["ask", "full"]);
  await act(async () => vi.advanceTimersByTime(700));
  stale = true;
  await click(button("Allow"));
  expect(
    [...container.querySelectorAll('[role="alert"]')].some((item) =>
      item.textContent?.includes("This request ended."),
    ),
  ).toBe(true);
  expect(records.map((record) => record.allowed)).toEqual([true, false]);
});

test("a pushed request wins over an older snapshot and changing owners never shows the old request", async () => {
  const listeners = new Set<(news: ConversationNews) => void>();
  let finish: (read: ConversationRead) => void = () => {};
  const state = {
    engine: "claude",
    connection: "ready",
    running: false,
    settled: true,
    options: [],
    waiting: [],
  } as const;
  const bridge: AgentControlsBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    schedules: noSchedules,
    ...noBranching,
    attach: async (source) => ({
      ok: false,
      name: source.name,
      message: "Not here",
    }),
    openAttachment: async () => ({ ok: true }),
    act: async () => ({ ok: true }),
    conversation: {
      ...noConversation,
      snapshot: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      news: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
  const address = (key: string) => ({
    kind: "quark" as const,
    installation: "pushed",
    key,
    record: `life-${key}`,
  });
  function Requests({ agent }: { agent: string }) {
    const { view } = useConversation({ kind: "quark", installation: "pushed", key: agent });
    if (view.status !== "ready") return <p role="status">Loading</p>;
    return (
      <PendingPanel
        onOpenLink={() => {}}
        asks={view.asks.approvals.map((approval) => ({
          request: { owner: view.owner, kind: "approval" as const, approval },
        }))}
        calls={new Map()}
      />
    );
  }
  await render(<Requests agent="one" />);
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  await act(async () => {
    for (const listener of listeners)
      listener({
        type: "change",
        address: address("one"),
        change: { seq: 1, feed: "f", state },
        asks: {
          approvals: [{ id: "a", askedAt: 1, title: "Review alpha", options: [] }],
          questions: [],
        },
      });
    finish({
      ok: true,
      address: address("one"),
      snapshot: { seq: 0, state, entries: [], feed: "f", last: 0, older: {} },
      asks: { approvals: [], questions: [] },
    });
  });
  expect(region("Waiting for your answer").textContent).toContain("Review alpha");
  await render(<Requests agent="two" />);
  expect(container.textContent).not.toContain("Review alpha");
  expect(container.querySelector('[role="status"]')).not.toBeNull();
});

test("a message's gluons are watched only while they are on screen, and keep what they last showed while they watch again", async () => {
  // Where the rows show, as the page's scroller and windows have them.
  const observers: { tell: IntersectionObserverCallback; target?: Element }[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private seen: { tell: IntersectionObserverCallback; target?: Element };
      constructor(tell: IntersectionObserverCallback) {
        this.seen = { tell };
        observers.push(this.seen);
      }
      observe(target: Element) {
        this.seen.target = target;
      }
      disconnect() {}
    },
  );
  const watched = new Set<string>();
  let answer: (title: string) => Promise<void> = async () => {};
  const host = {
    ...gluonHost(),
    // As Matter's page answers: opening at once, its owner's words once it answers.
    watch(gluon: { id: string; title: string }, listener: (showing: GluonShowing) => void) {
      watched.add(gluon.id);
      listener({ state: "opening" });
      answer = (title) => act(async () => listener({ state: "live", title, needsYou: false }));
      return () => void watched.delete(gluon.id);
    },
  };
  const see = (onScreen: boolean) =>
    act(async () => {
      for (const { tell, target } of observers)
        if (target)
          tell(
            [{ isIntersecting: onScreen, target } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
    });
  try {
    const checkout = {
      quark: { id: "code", installation: "i-code", title: "Code" },
      kind: "session",
      id: "s-1",
      title: "Checkout",
    };
    await render(
      <GluonHostContext.Provider value={host}>
        <ConversationTranscript
          entries={[{ ...stream[0], gluons: [checkout] } as AgentEntry]}
          name="Claude"
          onOpenLink={ignore}
          onOpenAttachment={ignore}
        />
      </GluonHostContext.Provider>,
    );
    const rows = () => container.querySelector('[aria-label="Gluons"]')?.textContent;
    expect([...watched]).toEqual([]);
    expect(rows()).toContain("Checkout");
    await see(true);
    expect([...watched]).toEqual(["s-1"]);
    await answer("Checkout now");
    expect(rows()).toContain("Checkout now");
    await see(false);
    expect([...watched]).toEqual([]);
    expect(rows()).toContain("Checkout now");
    await see(true);
    expect(rows()).toContain("Checkout now");
    await answer("Checkout later");
    expect(rows()).toContain("Checkout later");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a model pick is remembered before its engine answers, so a slow answer cannot overwrite a newer pick elsewhere", async () => {
  const { engineChoice } = await import("../src/agent/engines.ts");
  const remembered: unknown[] = [];
  let answer!: (value: AgentControlResult) => void;
  const waiting = new Promise<AgentControlResult>((resolve) => {
    answer = resolve;
  });
  await render(
    <ConversationHostContext.Provider
      value={conversationHost({
        agentChoices: { get: () => undefined, remember: (...choice) => remembered.push(choice) },
      })}
    >
      {boxWith(
        agentState({
          engines: [engineChoice("claude")],
          options: [
            {
              id: "model",
              name: "Model",
              value: "opus",
              values: [
                { value: "opus", name: "Opus" },
                { value: "sonnet", name: "Sonnet" },
              ],
            },
          ],
        }),
        () => waiting,
      )}
    </ConversationHostContext.Provider>,
  );
  await click(picker());
  await click(menuItem("Sonnet"));
  try {
    expect(remembered).toEqual([["claude", "model", "sonnet"]]);
  } finally {
    await act(async () => answer({ ok: true }));
  }
});

/* ── Plan implementation escalation guards ── */

const planEntries: AgentEntry[] = [
  {
    kind: "message",
    id: "m",
    at: 1,
    from: { kind: "person" },
    text: "Plan the bump",
    delivery: { state: "accepted", turn: "t" },
  },
  {
    kind: "proposal",
    id: "p1",
    at: 2,
    turn: "t",
    text: "1. Bump esbuild",
    state: "open",
    agent: { id: "planner", name: "Planner" },
  },
];

async function renderPlan(
  owner: ConversationAddress = {
    kind: "quark",
    installation: "q1",
    key: "planner",
    record: "life-1",
  },
) {
  const acts: AgentPersonAct[] = [];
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
  await render(
    <ConversationHostContext.Provider
      value={conversationHost({
        access: () => ({ value: "decides", name: "Decides when to ask" }),
      })}
    >
      <AgentConversationView
        label="Conversation"
        transcript={{
          entries: planEntries,
          name: "Planner",
          onOpenLink: ignore,
          onOpenAttachment: ignore,
          owner,
          readOnly: true,
        }}
        composer={{
          conversation: "c",
          draft: EMPTY_DRAFT,
          onDraftChange: ignore,
          onSend: async () => {},
          running: false,
          onStop: async () => {},
          availability: { kind: "ready" },
          entries: planEntries,
        }}
      />
    </ConversationHostContext.Provider>,
  );
  return acts;
}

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
  await renderPlan(owner);
  expect(container.querySelector('[aria-label="Proposed plan"]')?.textContent).toContain(
    "Bump esbuild",
  );
  expect(() => button("Implement")).toThrow();
});

test("a read-only agent's Implement names how it will work, as Settings says, and goes with that only on the second Implement", async () => {
  const acts = await renderPlan();
  await click(button("Implement"));
  expect(container.querySelector('[aria-label="Proposed plan"]')?.textContent).toContain(
    "Decides when to ask",
  );
  expect(acts).toEqual([]);
  await click(button("Cancel"));
  expect(acts).toEqual([]);
  await click(button("Implement"));
  await click(button("Implement"));
  expect(acts).toEqual([{ op: "implement", proposal: "p1", access: "decides" }]);
});

test("Compact clears a connection failure on reconnect without losing a different failure", async () => {
  let code = "AGENT_NOT_READY";
  window.matterAgent = agentBridge({
    act: async () => ({ ok: false, problem: { code, message: "Compaction refused" } }),
  });
  const show = (connection: AgentState["connection"], engine: AgentState["engine"] = "claude") =>
    render(boxWith(agentState({ engine, connection, usage: { used: 42000, size: 258000 } })));
  const alert = () => container.querySelector('[role="dialog"][aria-label="Usage"] [role="alert"]');
  await show("failed");
  await click(button("Usage"));
  await click(button("Compact"));
  expect(alert()).not.toBeNull();
  await show("ready");
  expect(alert()).toBeNull();
  await show("stopped");
  expect(alert()).toBeNull();

  code = "TRANSCRIPT_WRITE_FAILED";
  await click(button("Compact"));
  await show("ready");
  expect(alert()).not.toBeNull();
  await show("ready", "codex");
  expect(button("Usage").getAttribute("aria-expanded")).toBe("false");
  await click(button("Usage"));
  expect(button("Usage").getAttribute("aria-expanded")).toBe("true");
  expect(alert()).toBeNull();
});

/* ── Partial state news patches ── */

test("news that names parts of an agent's state changes those and keeps the others; one it says went goes", async () => {
  const state: AgentState = {
    ...agentState(),
    usage: { used: 1, size: 2 },
    commands: [{ name: "review", description: "Reviews a change" }],
  };
  const listeners = new Set<(news: ConversationNews) => void>();
  const address = { kind: "matter" } as const;
  Object.defineProperty(window, "matterAgent", {
    configurable: true,
    value: agentBridge({
      conversation: {
        ...noConversation,
        snapshot: async () => ({
          ok: true,
          address,
          snapshot: { seq: 1, state, entries: [], feed: "f", last: 0, older: {} },
          asks: { approvals: [], questions: [] },
        }),
        news: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    }),
  });
  let shown: AgentState | undefined;
  function Shown() {
    const { view } = useConversation(address);
    shown = view.status === "ready" ? view.journal.state : undefined;
    return null;
  }
  await render(
    <ConversationHostContext.Provider value={conversationHost()}>
      <Shown />
    </ConversationHostContext.Provider>,
  );
  expect(shown).toEqual(state);
  const tell = (seq: number, parts: Partial<Record<keyof AgentState, unknown>>) =>
    act(async () => {
      for (const listener of listeners)
        listener({ type: "change", address, change: { seq, feed: "f", state: parts as never } });
    });
  await tell(2, { running: true });
  expect(shown).toEqual({ ...state, running: true });
  await tell(3, { usage: undefined });
  const { usage: _usage, ...rest } = state;
  expect(shown).toEqual({ ...rest, running: true });
  expect(Object.keys(shown ?? {})).not.toContain("usage");
});
