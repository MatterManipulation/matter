// @vitest-environment jsdom

import { ConversationHostContext } from "@matter/ui/host";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import { engineChoice } from "../src/agent/engines.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { AgentEngineOptions, AgentState } from "../src/sdk/agent-state.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { Problem } from "../src/sdk/errors.ts";
import { agentBar } from "../src/ui/conversation/agent-bar.tsx";
import { ConversationComposer } from "../src/ui/conversation/Composer.tsx";
import { desktopBridge } from "./bridge-fixture.ts";
import { drafted, layoutStubs } from "./message-box-fixture.ts";
import { useOwnHost } from "./own-host.ts";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

type Answer = { ok: true; options: AgentEngineOptions } | { ok: false; problem: Problem };

/** OpenCode's models, as its catalogue lists them. */
const catalogue = (...names: string[]): Answer => ({
  ok: true,
  options: {
    options: [
      {
        id: "model",
        name: "Model",
        value: "default",
        values: names.map((name) => ({ value: name.toLowerCase(), name })),
      },
    ],
  },
});

/** Matter's agent, whose every read of an engine's choices waits until the
 * test answers it, in the order they were asked. */
function agentAnswering() {
  const waiting: ((answer: Answer) => void)[] = [];
  const agent = {
    options: () => new Promise<Answer>((resolve) => waiting.push(resolve)),
    request: async () => ({ ok: true }),
    view: () => new Promise(() => {}),
    subscribe: () => () => {},
  } as unknown as AgentBridge;
  const answer = (next: Answer) =>
    act(async () => {
      const resolve = waiting.shift();
      if (!resolve) throw new Error("No read is waiting");
      resolve(next);
      await new Promise<void>((done) => setImmediate(done));
    });
  return { agent, answer, asked: () => waiting.length };
}

const state: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
  engines: [engineChoice("claude"), engineChoice("opencode"), engineChoice("pi")],
};

/** Two conversations' boxes in Matter's page, each with its picker, as the page's host gives them. */
async function page(agent: AgentBridge) {
  const bridge: DesktopBridge = desktopBridge({});
  function Boxes() {
    const host = useOwnHost({ bridge, allowed: false });
    return (
      <ConversationHostContext.Provider value={host}>
        {["one", "two"].map((key) => (
          <section key={key} aria-label={key}>
            <ConversationComposer
              conversation={key}
              draft={drafted("")}
              onDraftChange={() => {}}
              availability={{ kind: "ready" }}
              running={false}
              onSend={async () => {}}
              onStop={async () => {}}
              bar={agentBar(
                { kind: "matter" },
                state,
                async () => ({ ok: true }),
                async () => ({ ok: true }),
              )}
            />
          </section>
        ))}
      </ConversationHostContext.Provider>
    );
  }
  await act(async () =>
    root.render(
      <ShellAtoms bridge={bridge} agent={agent}>
        <Boxes />
      </ShellAtoms>,
    ),
  );
}

const within = (name: string) => {
  const found = container.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
  if (!found) throw new Error(`No ${name}`);
  return found;
};
const buttonIn = (scope: HTMLElement, name: string) => {
  const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
};
const press = (element: HTMLElement) => act(async () => element.click());
/** Opens a box's picker and looks at OpenCode there. */
const lookAtOpenCode = async (box: string) => {
  await press(buttonIn(within(box), "Agent and model"));
  // The rail's agents are named by their tooltips.
  await press(buttonIn(within(box), "OpenCode"));
};
const models = (box: string) =>
  [
    ...within(box).querySelectorAll('[role="radiogroup"][aria-label="Model"] .matter-menu-name'),
  ].map((name) => name.textContent);
const picker = (box: string) =>
  within(box).querySelector<HTMLElement>('[role="dialog"][aria-label="Agent and model"]');

// The panel's real height as models arrive is a layout's, measured in a dev
// Matter (the hand-off's shots); here, that the height it opened with is held.
test("a first read says what is happening where the models will be, the search in its place and the panel held at the height it opened with", async () => {
  const { agent, answer } = agentAnswering();
  await page(agent);
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, value: 320 });
  try {
    await lookAtOpenCode("one");
  } finally {
    if (height) Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
  }
  expect(picker("one")?.textContent).toContain("Loading OpenCode's models…");
  expect(
    within("one").querySelector('[role="status"][aria-label="Loading OpenCode\'s models"]'),
  ).not.toBeNull();
  // The search keeps its place, and the panel the height it opened with.
  expect(within("one").querySelector('input[aria-label="Search models"]')).not.toBeNull();
  expect(picker("one")?.style.height).toBe("320px");
  await answer(catalogue("Big Pickle", "Grok"));
  expect(models("one")).toEqual(["Big Pickle", "Grok"]);
  expect(picker("one")?.textContent).not.toContain("Loading");
});

test("an agent read before shows its models in the same render, in any conversation, and a newer read replaces them", async () => {
  const { agent, answer, asked } = agentAnswering();
  await page(agent);
  await lookAtOpenCode("one");
  await answer(catalogue("Big Pickle", "Grok"));
  // Another conversation's picker, its read still on its way: the models read last, at once.
  await lookAtOpenCode("two");
  expect(asked()).toBe(1);
  expect(models("two")).toEqual(["Big Pickle", "Grok"]);
  expect(picker("two")?.textContent).not.toContain("Loading");
  // Its own read answers with one more: it takes the old list's place.
  await answer(catalogue("Big Pickle", "Grok", "Kimi"));
  expect(models("two")).toEqual(["Big Pickle", "Grok", "Kimi"]);
});

test("a read that fails after one that answered keeps the list and says why", async () => {
  const { agent, answer } = agentAnswering();
  await page(agent);
  await lookAtOpenCode("one");
  await answer(catalogue("Big Pickle", "Grok"));
  await press(buttonIn(within("one"), "Agent and model"));
  await lookAtOpenCode("one");
  await answer({
    ok: false,
    problem: { code: "ENGINE_OPTIONS_NEED_SETUP", message: "OpenCode isn't signed in." },
  });
  expect(models("one")).toEqual(["Big Pickle", "Grok"]);
  expect(picker("one")?.textContent).toContain("OpenCode isn't signed in.");
  expect(buttonIn(within("one"), "Set up OpenCode")).toBeDefined();
});

test("a picker opened again shows the newest read any conversation made, before its own answers", async () => {
  const { agent, answer } = agentAnswering();
  await page(agent);
  await lookAtOpenCode("one");
  await answer(catalogue("Big Pickle"));
  await press(buttonIn(within("one"), "Agent and model"));
  await lookAtOpenCode("two");
  await answer(catalogue("Big Pickle", "Grok", "Kimi"));
  await press(buttonIn(within("two"), "Agent and model"));
  // The first picker, its own read on its way: the second's newer answer, not its own older one.
  await lookAtOpenCode("one");
  expect(models("one")).toEqual(["Big Pickle", "Grok", "Kimi"]);
});

test("a failed read's reason stays with the list after a look at another agent, while it is the newest thing known", async () => {
  const { agent, answer } = agentAnswering();
  await page(agent);
  await lookAtOpenCode("one");
  await answer(catalogue("Big Pickle", "Grok"));
  await press(buttonIn(within("one"), "Agent and model"));
  await lookAtOpenCode("one");
  await answer({
    ok: false,
    problem: { code: "ENGINE_OPTIONS_FAILED", message: "OpenCode's choices couldn't be read." },
  });
  // Pi looked at and read; then OpenCode again, its read on its way.
  await press(buttonIn(within("one"), "Pi"));
  await answer(catalogue("Haiku"));
  expect(models("one")).toEqual(["Haiku"]);
  await press(buttonIn(within("one"), "OpenCode"));
  expect(models("one")).toEqual(["Big Pickle", "Grok"]);
  expect(picker("one")?.textContent).toContain("OpenCode's choices couldn't be read.");
  // Its answer is newer than the failure, which goes.
  await answer(catalogue("Big Pickle", "Grok"));
  expect(picker("one")?.textContent).not.toContain("couldn't be read");
});

test("a sign-in Matter finds gone behind a list it answered at once reads that agent again, and the picker says Set up", async () => {
  const { agent: answering, answer, asked } = agentAnswering();
  // Matter's agents say what each engine is, and say it again when it changes.
  const listeners: ((event: unknown) => void)[] = [];
  const viewWith = (signedIn: boolean) => ({
    engines: {
      opencode: {
        install: { state: "installed" },
        signIn: { state: "idle" },
        identity: { signedIn },
      },
    },
    session: null,
  });
  const agent = {
    ...answering,
    view: async () => viewWith(true),
    subscribe: (listener: (event: unknown) => void) => {
      listeners.push(listener);
      return () => {};
    },
  } as unknown as AgentBridge;
  await page(agent);
  await lookAtOpenCode("one");
  await answer(catalogue("Big Pickle", "Grok"));
  expect(models("one")).toEqual(["Big Pickle", "Grok"]);
  expect(asked()).toBe(0);
  // The check behind that answer finds nobody signed in.
  await act(async () => {
    for (const listener of listeners) listener({ type: "view", view: viewWith(false) });
    await new Promise<void>((done) => setImmediate(done));
  });
  expect(asked()).toBe(1);
  await answer({
    ok: false,
    problem: { code: "ENGINE_OPTIONS_NEED_SETUP", message: "OpenCode isn't signed in." },
  });
  expect(picker("one")?.textContent).toContain("OpenCode isn't signed in.");
  expect(buttonIn(within("one"), "Set up OpenCode")).toBeDefined();
});
