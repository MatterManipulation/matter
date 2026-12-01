import * as Schema from "effect/Schema";
// @vitest-environment jsdom

import { ConversationChoice, ConversationHostContext, GluonHostContext } from "@matter/ui/host";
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
import type { AgentChoice, AgentState } from "../src/sdk/agent-state.ts";
import { agentMessageSchema } from "../src/sdk/agents.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import { CONTINUE_TEXT, continueId } from "../src/sdk/cut-off.ts";
import { type Favourite, favouritesToggled } from "../src/sdk/preferences.ts";
import { agentBar } from "../src/ui/conversation/agent-bar.tsx";
import { ConversationComposer } from "../src/ui/conversation/Composer.tsx";
import { useConversation } from "../src/ui/conversation/conversation-store.ts";
import { PendingPanel } from "../src/ui/conversation/RequestCards.tsx";
import { SchedulesButton } from "../src/ui/conversation/SchedulesPanel.tsx";
import { ConversationTranscript } from "../src/ui/conversation/Transcript.tsx";
import type { GluonShowing } from "../src/ui/gluons/host.ts";
import {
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

test("a carry-on waiting for an engine leaves one cut-off line and keeps other waiting messages", async () => {
  const entries: AgentEntry[] = [
    { kind: "turn", id: "cut", at: 1, outcome: "interrupted", cutOff: true },
    ...[continueId("cut"), "ordinary"].map(
      (id, position): AgentEntry => ({
        kind: "message",
        id,
        at: 2,
        from: { kind: "matter" },
        text: id === "ordinary" ? "A separate message" : CONTINUE_TEXT,
        delivery: { state: "queued", position: [position] },
      }),
    ),
  ];
  await render(
    <ConversationTranscript
      entries={entries}
      name="Claude"
      onOpenLink={ignore}
      onOpenAttachment={ignore}
    />,
  );
  expect(container.textContent).not.toContain(CONTINUE_TEXT);
  expect(container.textContent).not.toContain("Carrying on");
  expect(container.textContent?.match(/Matter stopped while this was running/g)).toHaveLength(1);
  expect(container.textContent).toContain("A separate message");
});
const alice = { id: "writer", name: "Alice" };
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
/** A switch at the agent's picker's foot, by its name. */
function switchItem(name: string) {
  const item = [...container.querySelectorAll<HTMLElement>('[role="switch"]')].find(
    (each) => each.querySelector(".conversation-switch-value")?.textContent === name,
  );
  if (!item) throw new Error(`No switch named ${name}`);
  return item;
}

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

test("the agent's chip reads its icon and what runs; with nothing chosen the engine's own is checked and tagged Default, and each pick follows", async () => {
  const { engineChoice } = await import("../src/agent/engines.ts");
  const asked: string[] = [];
  await render(
    boxWith(
      agentState({
        engines: [engineChoice("claude"), engineChoice("codex")],
        options: [
          {
            id: "model",
            name: "Model",
            // Nothing chosen: the engine's own, as it names it.
            value: "default",
            values: [
              { value: "opus", name: "Opus 5.5" },
              { value: "sonnet", name: "Sonnet 5.5" },
            ],
            default: "opus",
          },
          {
            id: "effort",
            name: "Effort",
            value: "default",
            values: [
              { value: "low", name: "Low" },
              { value: "high", name: "High" },
            ],
            default: "high",
          },
        ],
      }),
      async (request) => {
        if (request.op === "set-option") asked.push(`${request.option}=${request.value}`);
        return { ok: true };
      },
    ),
  );
  // What will run, and no word of a default on it.
  expect(picker().textContent).toBe("Opus 5.5 · High");
  expect(picker().title).toBe("Claude · Opus 5.5 · High");
  expect(picker().querySelector('[data-agent="claude"]')).not.toBeNull();
  await click(picker());
  expect(
    [...container.querySelectorAll('[role="dialog"] [role="radiogroup"]')].map((group) =>
      group.getAttribute("aria-label"),
    ),
  ).toEqual(["Agent", "Model", "Effort"]);
  // No row stands for "the engine's own": its own model and effort are checked, and tagged.
  expect(() => menuItem("Default")).toThrow();
  expect(menuItem("Opus 5.5Default").getAttribute("aria-checked")).toBe("true");
  expect(menuItem("HighDefault").getAttribute("aria-checked")).toBe("true");
  expect(menuItem("Low").getAttribute("aria-checked")).toBe("false");
  await click(menuItem("Sonnet 5.5"));
  expect(picker().textContent).toBe("Sonnet 5.5 · High");
  await click(picker());
  await click(menuItem("Low"));
  expect(picker().textContent).toBe("Sonnet 5.5 · Low");
  expect(asked).toEqual(["model=sonnet", "effort=low"]);
});

test("an engine that names no default checks nothing with nothing chosen, and the chip names the agent", async () => {
  const { engineChoice } = await import("../src/agent/engines.ts");
  await render(
    boxWith(
      agentState({
        engine: "opencode",
        engines: [engineChoice("claude"), engineChoice("opencode")],
        options: [
          {
            id: "model",
            name: "Model",
            value: "default",
            values: [{ value: "big", name: "Big Pickle" }],
          },
        ],
      }),
    ),
  );
  expect(picker().textContent).toBe("OpenCode");
  expect(picker().title).toBe("OpenCode");
  await click(picker());
  expect(menuItem("Big Pickle").getAttribute("aria-checked")).toBe("false");
  expect(() => menuItem("Default")).toThrow();
});

test("Plan is the last choice of Permissions, whose button reads Plan while it plans; a permission picked then sets it", async () => {
  const acts: string[] = [];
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
    act: async (_owner, action) => {
      if (action.op === "plan") acts.push(`plan ${action.on}`);
      if (action.op === "set-mode") acts.push(`mode ${action.mode}`);
      return { ok: true };
    },
    conversation: noConversation,
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
  const modes = [
    { value: "ask", name: "Ask" },
    { value: "full", name: "Full" },
    { value: "plan", name: "Plan", description: "Reads and proposes a plan" },
  ];
  const planning = (id: string) =>
    boxWith(agentState({ mode: { id, name: "Mode", values: modes, plan: "plan" } }));
  await render(planning("ask"));
  // No Plan of its own in the row.
  expect(container.querySelector('[aria-label="Plan"], [aria-label="Turn off Plan"]')).toBeNull();
  await click(picker());
  await click(button("Permissions"));
  const menu = () => container.querySelector('[role="menu"][aria-label="Permissions"]');
  expect(
    [...(menu()?.querySelectorAll('[role="menuitemradio"]') ?? [])].map(
      (item) => item.querySelector(".matter-menu-name")?.textContent,
    ),
  ).toEqual(["Ask", "Full", "Plan"]);
  // Plan says what it does under its name.
  expect(menuItem("PlanReads and proposes a plan").getAttribute("aria-checked")).toBe("false");
  await click(menuItem("PlanReads and proposes a plan"));
  expect(acts).toEqual(["plan true"]);
  await render(planning("plan"));
  if (picker().getAttribute("aria-expanded") !== "true") await click(picker());
  expect(button("Permissions").textContent).toContain("Plan");
  await click(button("Permissions"));
  await click(menuItem("Full"));
  expect(acts).toEqual(["plan true", "mode full"]);
});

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

test("looking at another agent in the rail shows nothing of the current agent's at the picker's foot", async () => {
  const { engineChoice } = await import("../src/agent/engines.ts");
  await render(
    <ConversationHostContext.Provider value={conversationHost({})}>
      {boxWith(
        agentState({
          engines: [engineChoice("claude"), engineChoice("codex")],
          mode: {
            id: "ask",
            name: "Mode",
            values: [
              { value: "ask", name: "Asks before each change" },
              { value: "full", name: "Works on its own" },
            ],
          },
        }),
      )}
    </ConversationHostContext.Provider>,
  );
  const shown = (name: string) => {
    const found = [...container.querySelectorAll("button")].find(
      (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name,
    );
    return found !== undefined && !found.closest("[hidden]");
  };
  await click(picker());
  expect(shown("Restart Claude")).toBe(true);
  expect(shown("Permissions")).toBe(true);
  await click(button("Codex"));
  expect(shown("Restart Claude")).toBe(false);
  expect(shown("Permissions")).toBe(false);
  await click(button("Claude"));
  expect(shown("Restart Claude")).toBe(true);
});

test("moving to an agent on its default model keeps that chosen model too", async () => {
  const { engineChoice } = await import("../src/agent/engines.ts");
  const moves: unknown[] = [];
  await render(
    <ConversationHostContext.Provider
      value={conversationHost({
        engineOptions: async () => ({
          options: [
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
          ],
        }),
      })}
    >
      {boxWith(
        agentState({ engines: [engineChoice("claude"), engineChoice("codex")] }),
        async (request) => {
          if ((request as { op: string }).op === "switch-engine") moves.push(request);
          return { ok: true };
        },
      )}
    </ConversationHostContext.Provider>,
  );
  await click(picker());
  await click(button("Codex"));
  // Its own model is the one tagged Default.
  await click(menuItem("GPT-6Default"));
  expect(moves).toEqual([{ op: "switch-engine", engine: "codex", model: "gpt-6" }]);
});

test("a press outside the agent picker closes it and leaves the focus where the press put it", async () => {
  await render(
    boxWith(
      agentState({ options: [{ id: "model", name: "Model", value: "small", values: twoModels }] }),
    ),
  );
  const opener = picker();
  await click(opener);
  expect(
    container.querySelector('[role="dialog"] [role="radiogroup"][aria-label="Model"]'),
  ).not.toBeNull();
  await act(async () => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  expect(opener.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).not.toBe(opener);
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

test.each(["Agent and model", "Usage", "Add to the message"])(
  "Escape returns focus to %s",
  async (name) => {
    Object.defineProperty(window, "matterAgent", {
      configurable: true,
      value: { schedules: noSchedules },
    });
    const bar = agentBar(
      writer,
      agentState({
        options: [{ id: "model", name: "Model", value: "small", values: twoModels }],
        mode: { id: "ask", name: "Ask", values: askOrFull },
        usage: { used: 100, size: 1000 },
      }),
      done,
      acted,
    );
    await render(
      <ConversationComposer
        conversation="focus"
        draft={drafted("")}
        onDraftChange={ignore}
        availability={{ kind: "ready" }}
        running={false}
        onSend={async () => {}}
        onStop={async () => {}}
        attachments={{ items: [], addFiles: ignore, remove: ignore }}
        bar={{
          ...bar,
          end: (
            <>
              {bar.end}
              <SchedulesButton owner={writer} />
            </>
          ),
        }}
      />,
    );
    const opener = button(name);
    opener.focus();
    await click(opener);
    const panel = container.querySelector<HTMLElement>('[role="menu"], [role="dialog"]');
    if (!panel) throw new Error("No open panel");
    // Move into the panel as a keyboard user does, even where opening leaves focus on the button.
    panel.querySelector<HTMLElement>("button, input, textarea")?.focus();
    expect(panel.contains(document.activeElement)).toBe(true);
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(opener);
  },
);

test.each([
  { running: true, connection: "ready" },
  { running: false, connection: "stopped" },
] as const)(
  "the box's controls stay open to change with running=$running and $connection",
  async ({ running, connection }) => {
    const choices = new Map<string, string>();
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
      act: async (_owner, action) => {
        if (action.op === "set-mode") choices.set("mode", action.mode);
        return { ok: true };
      },
      conversation: noConversation,
    };
    Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
    await render(
      boxWith(
        agentState({
          running,
          connection,
          options: [
            { id: "model", name: "Model", value: "small", values: twoModels },
            {
              id: "fast",
              name: "Fast",
              value: "off",
              values: [
                { value: "off", name: "Off" },
                { value: "on", name: "On" },
              ],
            },
          ],
          mode: { id: "ask", name: "Ask", values: askOrFull },
        }),
        async (request) => {
          if (request.op === "set-option") choices.set(request.option, request.value);
          return { ok: true };
        },
      ),
    );
    // The chip reads the model; its title names the engine too.
    expect(picker().textContent).toBe("Small");
    expect(picker().title).toBe("Claude · Small");
    expect(picker().disabled).toBe(false);
    await click(picker());
    await click(menuItem("Large"));
    await click(picker());
    await click(switchItem("Fast"));
    expect(button("Permissions").disabled).toBe(false);
    await click(button("Permissions"));
    await click(menuItem("Full"));
    expect(Object.fromEntries(choices)).toEqual({ model: "large", fast: "on", mode: "full" });
  },
);

test("each choice in a row of switches keeps its own pick", async () => {
  const values = [
    { value: "a", name: "A" },
    { value: "b", name: "B" },
  ];
  await render(
    <>
      <ConversationChoice
        label="Left"
        value="a"
        values={values}
        disabled={false}
        onPick={async () => {
          throw matterFailureOf({ code: "LEFT_REFUSED", message: "Left refused" });
        }}
      />
      <ConversationChoice
        label="Right"
        value="a"
        values={values}
        disabled={false}
        onPick={async () => {}}
      />
    </>,
  );
  await click(button("Left"));
  await click(menuItem("B"));
  expect(container.querySelector('[role="alert"][aria-label="Left choice"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Right choice"]')).toBeNull();
  expect(button("Right").textContent).toContain("A");
});

test("a pick stays shown after receipt until news confirms it, including a refusal on that choice", async () => {
  const requested: string[] = [];
  const controls = (choice?: AgentChoice) =>
    boxWith(
      agentState({
        running: true,
        options: [
          {
            id: "model",
            name: "Model",
            value: "small",
            values: twoModels,
            ...(choice ? { choice } : {}),
          },
        ],
      }),
      async (request) => {
        if (request.op === "set-option") requested.push(request.value);
        return { ok: true };
      },
    );
  await render(controls());
  await click(picker());
  await click(menuItem("Large"));
  // Picked, the menu closes; opened again, the pick shows.
  await click(picker());
  expect(menuItem("Large").getAttribute("aria-checked")).toBe("true");
  await click(picker());
  expect(requested).toEqual(["large"]);
  await render(controls({ state: "pending", when: "turn", value: "large" }));
  expect(picker().disabled).toBe(false);
  expect(picker().textContent).toContain("Large");
  expect(container.querySelector('[role="status"][aria-label="Model change"]')).not.toBeNull();
  await render(
    controls({
      state: "failed",
      value: "large",
      problem: { code: "AGENT_OPTION_REFUSED", message: "Unavailable" },
    }),
  );
  expect(picker().textContent).toContain("Large");
  expect(
    container.querySelector('[role="alert"][aria-label="Model choice"]')?.textContent,
  ).toContain("Unavailable");
  await click(picker());
  await click(menuItem("Large"));
  expect(requested).toEqual(["large", "large"]);
});

test("a resting switch shows the queued value rather than the engine's old value", async () => {
  await render(
    boxWith(
      agentState({
        connection: "stopped",
        options: [
          {
            id: "fast",
            name: "Fast",
            value: "off",
            choice: { state: "pending", when: "connection", value: "on" },
            values: [
              { value: "off", name: "Off" },
              { value: "on", name: "On" },
            ],
          },
        ],
      }),
    ),
  );
  await click(picker());
  expect(switchItem("Fast").getAttribute("aria-checked")).toBe("true");
  // The box's line says when it takes.
  expect(container.querySelector('[role="status"][aria-label="Fast change"]')).not.toBeNull();
});

test("a switch whose being on costs something says so before it is pressed", async () => {
  await render(
    boxWith(
      agentState({
        options: [
          {
            id: "fast",
            name: "Fast mode",
            value: "off",
            values: [
              { value: "on", name: "On", description: "Charged to extra usage" },
              { value: "off", name: "Off" },
            ],
          },
        ],
      }),
    ),
  );
  await click(picker());
  expect(switchItem("Fast mode").textContent).toContain("Charged to extra usage");
});

test("searching models marks the picker as searching while keeping Effort and Fast mode mounted", async () => {
  const { engineChoice } = await import("../src/agent/engines.ts");
  await render(
    boxWith(
      agentState({
        engines: [engineChoice("claude")],
        options: [
          {
            id: "model",
            name: "Model",
            value: "sonnet",
            values: [
              { value: "sonnet", name: "Sonnet" },
              { value: "opus", name: "Opus" },
            ],
          },
          {
            id: "effort",
            name: "Effort",
            value: "high",
            values: [
              { value: "low", name: "Low" },
              { value: "high", name: "High" },
              { value: "xhigh", name: "Extra high" },
            ],
          },
          {
            id: "fast",
            name: "Fast mode",
            value: "off",
            values: [
              { value: "on", name: "On", description: "Charged to extra usage" },
              { value: "off", name: "Off" },
            ],
          },
        ],
      }),
    ),
  );
  await click(picker());
  const dialog = container.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="Agent and model"]',
  );
  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search models"]');
  if (!dialog || !search) throw new Error("No model picker search");
  const setSearch = async (text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, text);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  expect(dialog.hasAttribute("data-searching")).toBe(false);
  expect(
    container
      .querySelector('[role="radiogroup"][aria-label="Effort"]')
      ?.hasAttribute("data-effort"),
  ).toBe(true);
  expect(container.querySelector('[role="switch"]')?.textContent).toContain("Fast mode");
  await setSearch("son");
  expect(dialog.hasAttribute("data-searching")).toBe(true);
  expect(container.querySelector('[role="radiogroup"][aria-label="Effort"]')).not.toBeNull();
  expect(container.querySelector('[role="switch"]')?.textContent).toContain("Fast mode");
  expect(container.querySelector('[role="radiogroup"][aria-label="Model"]')?.textContent).toContain(
    "Sonnet",
  );
  await setSearch("");
  expect(dialog.hasAttribute("data-searching")).toBe(false);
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

test("while messages wait in the turn, Stop reads Send now and sends them; Stopping shows while the runtime says so", async () => {
  const pressed: string[] = [];
  const composer = (waiting: boolean, stopping = false) => (
    <ConversationComposer
      conversation="one"
      draft={drafted("")}
      onDraftChange={ignore}
      running
      stopping={stopping}
      availability={{ kind: "ready" }}
      onSend={async () => {}}
      onStop={async () => void pressed.push("stop")}
      {...(waiting ? { onSendNow: async () => void pressed.push("send now") } : {})}
    />
  );
  await render(composer(true));
  expect(button("Send now").textContent).toBe("Send now");
  await click(button("Send now"));
  expect(pressed).toEqual(["send now"]);
  // The runtime reports that Stop is in progress.
  await render(composer(false, true));
  expect(button("Stopping").disabled).toBe(true);
  // Its stop over, Stop is there to press again.
  await render(composer(false));
  expect(button("Stop").disabled).toBe(false);
  expect(button("Stop").textContent).toBe("");
  await click(button("Stop"));
  expect(pressed).toEqual(["send now", "stop"]);
});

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

test("an answer its engine made in Fast mode carries a bolt, and only that one", async () => {
  const turn = (id: string, fast: boolean): AgentEntry[] => [
    {
      kind: "message",
      id: `m${id}`,
      at: 1,
      from: { kind: "person" },
      text: "Go",
      delivery: { state: "accepted", turn: id },
    },
    { kind: "reply", id: `r${id}`, at: 2, turn: id, text: `Answer ${id}` },
    { kind: "turn", id, at: 3, outcome: "completed", ...(fast ? { fast: true as const } : {}) },
  ];
  await render(
    <ConversationTranscript
      entries={[...turn("t1", true), ...turn("t2", false)]}
      name="Claude"
      onOpenLink={ignore}
      onOpenAttachment={ignore}
    />,
  );
  const bolts = container.querySelectorAll('[role="img"][aria-label="Answered in Fast mode"]');
  expect(bolts).toHaveLength(1);
  expect(bolts[0]?.closest("section")?.textContent).toContain("Answer t1");
});

test("a Fast turn steered midway carries its bolt on the answer before the steer too", async () => {
  const running: AgentEntry[] = [
    {
      kind: "message",
      id: "m1",
      at: 1,
      from: { kind: "person" },
      text: "Go",
      delivery: { state: "accepted", turn: "t1" },
    },
    { kind: "reply", id: "r1", at: 2, turn: "t1", text: "Answer A" },
    {
      kind: "message",
      id: "m2",
      at: 3,
      from: { kind: "person" },
      text: "And this",
      delivery: { state: "accepted", turn: "t1", steered: true },
    },
    { kind: "reply", id: "r2", at: 4, turn: "t1", text: "Answer B" },
  ];
  const shown = (entries: AgentEntry[]) => (
    <ConversationTranscript
      entries={entries}
      name="Claude"
      onOpenLink={ignore}
      onOpenAttachment={ignore}
    />
  );
  await render(shown(running));
  await render(
    shown([...running, { kind: "turn", id: "t1", at: 5, outcome: "completed", fast: true }]),
  );
  const bolts = [...container.querySelectorAll('[role="img"][aria-label="Answered in Fast mode"]')];
  expect(bolts.map((bolt) => bolt.closest("section")?.textContent?.includes("Answer A"))).toContain(
    true,
  );
});

test("the person's message reads as its Markdown draws, as the box showed it", async () => {
  await render(
    <ConversationTranscript
      entries={[
        {
          kind: "message",
          id: "m",
          at: 1,
          from: { kind: "person" },
          text: "Use **this** and `that`\n- one",
          delivery: { state: "accepted", turn: "t" },
        },
      ]}
      name="Alice"
      onOpenLink={ignore}
      onOpenAttachment={ignore}
    />,
  );
  const said = container.querySelector('[role="log"]')?.textContent ?? "";
  expect(said).toContain("Use this and that");
  expect(said).toContain("one");
  expect(said).not.toContain("**");
});

test("an empty transcript shows its supplied welcome and yields to setup content", async () => {
  const transcript = (setup: boolean) => (
    <ConversationTranscript
      entries={[]}
      name="Team"
      onOpenLink={ignore}
      onOpenAttachment={ignore}
      empty={<p>Start a conversation</p>}
    >
      {setup && <p>Choose an engine</p>}
    </ConversationTranscript>
  );
  await render(transcript(false));
  expect(container.querySelector('[role="log"]')?.textContent).toContain("Start a conversation");
  await render(transcript(true));
  expect(container.querySelector('[role="log"]')?.textContent).not.toContain(
    "Start a conversation",
  );
  expect(container.querySelector('[role="log"]')?.textContent).toContain("Choose an engine");
});

test("a turn the agent starts in an empty transcript takes the welcome's place", async () => {
  // Matter's greeting, the first open's last moment: the agent works before anything is said.
  await render(
    <ConversationTranscript
      entries={[]}
      name="Matter"
      active={{ agent: alice, turn: "t", waiting: false }}
      onOpenLink={ignore}
      onOpenAttachment={ignore}
      empty={<p>Start a conversation</p>}
    />,
  );
  const log = container.querySelector('[role="log"]')?.textContent ?? "";
  expect(log).toContain("Working");
  expect(log).not.toContain("Start a conversation");
});

test("a gluon alone can be sent from the public composer without inventing text", async () => {
  const gluon = {
    quark: { id: "notes", installation: "inst-n", title: "Notes" },
    kind: "note",
    id: "n-1",
    title: "Groceries",
  };
  const received: unknown[] = [];
  await render(
    <ConversationComposer
      conversation="one"
      draft={drafted("")}
      onDraftChange={ignore}
      running={false}
      availability={{ kind: "ready" }}
      gluons={{ items: [gluon], change: ignore }}
      onSend={async (text) => {
        received.push(
          Schema.decodeUnknownSync(agentMessageSchema, { onExcessProperty: "error" })({
            id: "message",
            text,
            from: { kind: "person" },
            gluons: [gluon],
          }),
        );
      }}
      onStop={async () => {}}
    />,
  );
  await click(button("Send"));
  expect(received).toEqual([
    { id: "message", text: "", from: { kind: "person" }, gluons: [gluon] },
  ]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("a turn is announced once it ends, what it said and why it failed", async () => {
  const live: AgentEntry = {
    kind: "reply",
    id: "r",
    at: 2,
    turn: "t",
    text: "Reading.",
    agent: alice,
  };
  const transcript = (entries: AgentEntry[], running: boolean) => (
    <ConversationTranscript
      entries={entries}
      name="Team"
      {...(running ? { active: { agent: alice, turn: "t", waiting: false } } : {})}
      onOpenLink={ignore}
      onOpenAttachment={ignore}
    />
  );
  await render(transcript([live], true));
  expect(region("Alice").textContent).toContain("Reading.");
  expect(region("Completed turns").textContent).toBe("");
  await render(
    transcript(
      [
        live,
        {
          kind: "note",
          id: "n",
          at: 3,
          text: "Lost access",
          tone: "problem",
          turn: "t",
          agent: alice,
        },
        { kind: "turn", id: "t", at: 4, outcome: "failed", reason: "It stopped", agent: alice },
      ],
      false,
    ),
  );
  const heard = region("Completed turns").textContent ?? "";
  expect(heard).toContain("Alice: Reading.");
  expect(heard).toContain("Lost access");
});

test("one agent's message to another reads as theirs, apart from Matter's own notices", async () => {
  await render(
    <ConversationTranscript
      entries={[
        {
          kind: "message",
          id: "m1",
          at: 1,
          from: { kind: "agent", name: "Writer", id: "writer" },
          to: { id: "checker", name: "Checker" },
          text: "Here is the haiku",
          delivery: { state: "accepted" },
        },
      ]}
      name="Team"
      onOpenLink={ignore}
      onOpenAttachment={ignore}
    />,
  );
  expect(region("Writer to Checker").textContent).toContain("Here is the haiku");
});

test("an agent's message to another shows one line until the person opens it", async () => {
  await render(
    <ConversationTranscript
      entries={[
        {
          kind: "message",
          id: "m1",
          at: 1,
          from: { kind: "agent", name: "Builder", id: "builder" },
          to: { id: "reviewer", name: "Reviewer" },
          text: "**Design** for the tracker\n\nIt keeps one catalogue of repos and videos.",
          delivery: { state: "accepted" },
        },
      ]}
      name="Team"
      onOpenLink={ignore}
      onOpenAttachment={ignore}
    />,
  );
  const message = region("Builder to Reviewer");
  expect(message.textContent).toContain("Design for the tracker");
  expect(message.textContent).not.toContain("one catalogue");
  const opener = message.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
  if (!opener) throw new Error("No closed message to open");
  await click(opener);
  expect(message.textContent).toContain("It keeps one catalogue of repos and videos.");
});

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

test("a finished turn shows its answer, with its steps folded into one line that opens to them", async () => {
  const entries: AgentEntry[] = [
    {
      kind: "message",
      id: "m",
      at: 1,
      from: { kind: "person" },
      text: "Fix it",
      delivery: { state: "accepted", turn: "t" },
    },
    { kind: "start", id: "s", at: 1_000, turn: "t" },
    { kind: "thought", id: "th", at: 2, turn: "t", text: "The clock is off" },
    { kind: "reply", id: "r1", at: 3, turn: "t", text: "Looking at the check." },
    {
      kind: "tool",
      id: "c1",
      at: 4,
      turn: "t",
      title: "Read auth.ts",
      toolKind: "read",
      status: "completed",
    },
    { kind: "reply", id: "r2", at: 5, turn: "t", text: "Fixed the clock." },
    { kind: "turn", id: "t", at: 134_000, outcome: "completed" },
  ];
  await render(
    <ConversationTranscript
      entries={entries}
      name="Claude"
      onOpenLink={ignore}
      onOpenAttachment={ignore}
    />,
  );
  const answer = region("Claude");
  expect(answer.textContent).toContain("Fixed the clock.");
  expect(answer.textContent).not.toContain("Looking at the check.");
  const fold = [...answer.querySelectorAll("button")].find((each) =>
    each.textContent?.includes("Worked for 2m 13s"),
  );
  if (!fold) throw new Error("No fold line");
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(answer.textContent).not.toContain("Read auth.ts");
  await click(fold);
  expect(answer.textContent).toContain("Looking at the check.");
  expect(answer.textContent).toContain("Read auth.ts");
  // The model's reasoning opens from one quiet row of its own.
  expect(answer.textContent).not.toContain("The clock is off");
  const thinking = [...answer.querySelectorAll("button")].find(
    (each) => each.textContent === "Thinking",
  );
  if (!thinking) throw new Error("No Thinking row");
  await click(thinking);
  expect(answer.textContent).toContain("The clock is off");
});

test("a turn at work says for how long under the message, and once it ended, how long it worked", async () => {
  const asked: AgentEntry = {
    kind: "message",
    id: "m",
    at: 1,
    from: { kind: "person" },
    text: "Fix it",
    delivery: { state: "accepted", turn: "t" },
  };
  const claude = { id: "claude", name: "Claude" };
  const start: AgentEntry = { kind: "start", id: "s", at: Date.now() - 21_000, turn: "t" };
  const read: AgentEntry = {
    kind: "tool",
    id: "c1",
    at: 4,
    turn: "t",
    title: "Read auth.ts",
    toolKind: "read",
    status: "completed",
    agent: claude,
  };
  await render(
    <ConversationTranscript
      entries={[asked, start, read]}
      active={{ agent: claude, turn: "t", waiting: false }}
      name="Claude"
      onOpenLink={ignore}
      onOpenAttachment={ignore}
    />,
  );
  const answer = region("Claude");
  expect(answer.textContent).toMatch(/Working for 2[12]s/);
  // Its steps show as it works, and the live row says it thinks between them.
  expect(answer.textContent).toContain("Read auth.ts");
  expect(answer.textContent).toContain("Thinking");
  await render(
    <ConversationTranscript
      entries={[
        asked,
        start,
        read,
        { kind: "reply", id: "r", at: 5, turn: "t", text: "Fixed.", agent: claude },
        {
          kind: "turn",
          id: "t",
          at: (start as { at: number }).at + 51_000,
          outcome: "completed",
          agent: claude,
        },
      ]}
      name="Claude"
      onOpenLink={ignore}
      onOpenAttachment={ignore}
    />,
  );
  expect(answer.textContent).toContain("Worked for 51s");
  expect(answer.textContent).not.toContain("Read auth.ts");
  expect(answer.textContent).not.toContain("Thinking");
});

test("a turn whose engine is trying again says so on its live line, in place of Thinking: that it can't reach its service, or that it hit a problem", async () => {
  const claude = { id: "claude", name: "Claude" };
  const start: AgentEntry = { kind: "start", id: "s", at: Date.now() - 1_000, turn: "t" };
  for (const [retrying, words] of [
    ["unreachable", "Can't reach Claude. Trying again…"],
    ["problem", "Claude hit a problem. Trying again…"],
  ] as const) {
    await render(
      <ConversationTranscript
        entries={[start]}
        active={{ agent: claude, turn: "t", waiting: false, retrying }}
        name="Claude"
        onOpenLink={ignore}
        onOpenAttachment={ignore}
      />,
    );
    const answer = region("Claude");
    expect(answer.textContent).toContain(words);
    expect(answer.textContent).not.toContain("Thinking");
  }
});

test("a message's gluons read as one-line cards in their owners' words, each opening at a press on its head", async () => {
  const checkout = {
    quark: { id: "code", installation: "i-code", title: "Code" },
    kind: "session",
    id: "s-1",
    title: "Checkout",
  };
  const host = gluonHost([], {
    "s-1": { state: "live", title: "Checkout flow", status: "Working", needsYou: false },
  });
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
  const rows = container.querySelector('[aria-label="Gluons"]');
  expect(rows?.textContent).toContain("Checkout flow");
  expect(rows?.textContent).toContain("Working");
  // A sent message's card is its one line: what its owner adds shows beside or in its quark.
  expect(rows?.textContent).not.toContain("The box of");
  // Nothing there takes it out of the message.
  expect(rows?.querySelector('[aria-label^="Remove"]')).toBeNull();
  const head = [...(rows?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((each) =>
    each.textContent?.startsWith("Checkout flow"),
  );
  if (!head) throw new Error("No card");
  // With nothing to open beside, as here, its head opens it in its quark.
  await click(head);
  expect(host.opened).toEqual(["s-1"]);
});

test("the gluons a call's answer marked show open under it, as a card does, after its turn too", async () => {
  const report = {
    quark: { id: "board", installation: "i-board", title: "Board" },
    kind: "report",
    id: "r-1",
    title: "Weekly report",
  };
  await render(
    <GluonHostContext.Provider value={gluonHost()}>
      <ConversationTranscript
        entries={[
          stream[0] as AgentEntry,
          {
            kind: "tool",
            id: "c1",
            at: 2,
            turn: "t",
            title: "Make the report",
            status: "completed",
            gluons: [report],
          },
          { kind: "reply", id: "r", at: 3, turn: "t", text: "Made it." },
          { kind: "turn", id: "t", at: 4, outcome: "completed" },
        ]}
        name="Claude"
        onOpenLink={ignore}
        onOpenAttachment={ignore}
      />
    </GluonHostContext.Provider>,
  );
  expect(container.querySelector('[aria-label="Gluons"]')?.textContent).toContain(
    "The box of Weekly report",
  );
});

test("the gluons a call's answer marked show their owners' previews only in the conversation's latest answer", async () => {
  const made = (id: string, title: string) => ({
    quark: { id: "board", installation: "i-board", title: "Board" },
    kind: "report",
    id,
    title,
  });
  const turn = (n: number, gluon: ReturnType<typeof made>): AgentEntry[] => [
    {
      kind: "message",
      id: `m${n}`,
      at: n * 10,
      from: { kind: "person" },
      text: `Report ${n}`,
      delivery: { state: "accepted", turn: `t${n}` },
    },
    {
      kind: "tool",
      id: `c${n}`,
      at: n * 10 + 1,
      turn: `t${n}`,
      title: "Make the report",
      status: "completed",
      gluons: [gluon],
    },
    { kind: "turn", id: `t${n}`, at: n * 10 + 2, outcome: "completed" },
  ];
  await render(
    <GluonHostContext.Provider value={gluonHost()}>
      <ConversationTranscript
        entries={[...turn(1, made("r-1", "Monday")), ...turn(2, made("r-2", "Tuesday"))]}
        name="Claude"
        onOpenLink={ignore}
        onOpenAttachment={ignore}
      />
    </GluonHostContext.Provider>,
  );
  expect(container.textContent).toContain("The box of Tuesday");
  expect(container.textContent).not.toContain("The box of Monday");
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

test("the conversation's own unready agent has the same setup pane and action as another agent", async () => {
  let opened: string | undefined;
  await render(
    <ConversationHostContext.Provider
      value={conversationHost({
        openAgents: (engine) => {
          opened = engine;
        },
      })}
    >
      {boxWith(
        agentState({ connection: "needsSetup", optionsProblem: "Claude isn't downloaded." }),
      )}
    </ConversationHostContext.Provider>,
  );
  await click(picker());
  expect(container.querySelector('[role="note"]')?.textContent).toBe("Claude isn't downloaded.");
  await click(button("Set up Claude"));
  expect(opened).toBe("claude");
  expect(picker().getAttribute("aria-expanded")).toBe("false");
});

// Fails if each control says when it applies on its own: "Haiku 5.5 when the
// agent starts  Low when the agent starts" said the same thing twice.
test.each(["turn", "connection"] as const)(
  "pending choices name their values on one line that says once when they apply (%s)",
  async (when) => {
    const { engineChoice } = await import("../src/agent/engines.ts");
    await render(
      boxWith(
        agentState({
          engines: [engineChoice("claude"), engineChoice("codex")],
          engineChoice: { value: "codex", state: "pending", when },
          options: [
            {
              id: "model",
              name: "Model",
              value: "small",
              values: twoModels,
              choice: { value: "large", state: "pending", when },
            },
            {
              id: "effort",
              name: "Effort",
              value: "low",
              values: [
                { value: "low", name: "Low" },
                { value: "high", name: "High" },
              ],
              choice: { value: "high", state: "pending", when },
            },
          ],
          mode: {
            id: "ask",
            name: "Ask",
            values: askOrFull,
            choice: { value: "full", state: "pending", when },
          },
        }),
      ),
    );
    const timing = when === "turn" ? "from its next turn" : "when the agent starts";
    const statuses = [...container.querySelectorAll('[role="status"]')].map(
      (each) => each.textContent,
    );
    expect(statuses).toEqual([`Codex · Large · High · Full ${timing}`]);
  },
);

test("a pending engine default whose value is unknown still names the choice that waits", async () => {
  const { engineChoice } = await import("../src/agent/engines.ts");
  await render(
    boxWith(
      agentState({
        engines: [engineChoice("claude")],
        options: [
          {
            id: "effort",
            name: "Effort",
            value: "high",
            values: [{ value: "high", name: "High" }],
            choice: { value: "default", state: "pending", when: "turn" },
          },
        ],
      }),
    ),
  );
  expect(container.querySelector('[role="status"][aria-label="Effort change"]')?.textContent).toBe(
    "Effort from its next turn",
  );
});

test("opening its setup pane reads the step it needs now, without an old route in words", async () => {
  await render(
    <ConversationHostContext.Provider
      value={conversationHost({
        engineOptions: async () => {
          throw matterFailureOf({
            code: "ENGINE_OPTIONS_NEED_SETUP",
            message: "Claude isn't signed in.",
            guidance: "Sign in to it in Settings → Agent.",
          });
        },
      })}
    >
      {boxWith(
        agentState({
          connection: "needsSignIn",
          optionsProblem: "Claude isn't downloaded. Download it in Settings → Agent.",
        }),
      )}
    </ConversationHostContext.Provider>,
  );
  await click(picker());
  expect(container.querySelector('[role="note"]')?.textContent).toBe("Claude isn't signed in.");
  expect(button("Set up Claude")).toBeDefined();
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
