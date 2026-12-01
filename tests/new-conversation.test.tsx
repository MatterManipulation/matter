// @vitest-environment jsdom
import { NewConversation, type NewConversationHandle, type NewConversationSent } from "@matter/ui";
import {
  ComputerAwayContext,
  type ConversationHost,
  ConversationHostContext,
  QuarkScopeContext,
} from "@matter/ui/host";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { act, createRef, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ConversationNeedsEngine } from "../src/agent/conversation-failures.ts";
import { EngineLauncher } from "../src/agent/drivers/engine.ts";
import { piDriver } from "../src/agent/drivers/pi.ts";
import { engineChoice } from "../src/agent/engines.ts";
import { publicOptions } from "../src/agent/public-agent.ts";
import type { AgentEngineOptions } from "../src/sdk/agent-state.ts";
import type { AgentEngine } from "../src/sdk/agents.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { conversationHost } from "./bridge-fixture.ts";
import { server } from "./codex-test-server.ts";
import { opened } from "./codex-test-session.ts";
import { fakeHost } from "./fake-engine.ts";
import { boxText, layoutStubs, messageBox, press, writeIn } from "./message-box-fixture.ts";
import { type Item, opening, recordedPi } from "./recorded-pi.ts";
import { tempFolder } from "./temp-folder.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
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
  forgetConversations();
});

/** The engines' choices as Matter's page reads them. */
const CATALOGUE: Record<string, AgentEngineOptions> = {
  claude: {
    options: [
      {
        id: "model",
        name: "Model",
        // What the last conversation on it ran: a new one runs on the engine's own.
        value: "haiku-4-5",
        values: [
          { value: "opus", name: "Opus" },
          { value: "haiku-4-5", name: "Haiku 4.5" },
        ],
        default: "opus",
      },
      // The default model's efforts: the catalogue knows no other model's.
      {
        id: "effort",
        name: "Effort",
        value: "low",
        values: [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ],
        default: "high",
      },
    ],
  },
  codex: {
    options: [
      {
        id: "model",
        name: "Model",
        value: "gpt",
        values: [
          { value: "gpt", name: "GPT" },
          { value: "gpt-mini", name: "GPT mini" },
        ],
      },
    ],
  },
  opencode: {
    options: [
      {
        id: "model",
        name: "Model",
        value: "flash-free",
        values: [{ value: "flash-free", name: "Flash" }],
      },
    ],
  },
};
/** The engines as Matter's page gives them: the same array until one changes. */
const TWO = [engineChoice("claude"), engineChoice("codex")];
const PI_FIRST = [engineChoice("pi"), engineChoice("claude")];
const host = (more: Partial<ConversationHost> = {}) =>
  conversationHost({
    engines: () => TWO,
    engine: () => "claude",
    engineOptions: async (engine) => {
      const offered = CATALOGUE[engine];
      if (!offered)
        throw matterFailureOf({
          code: "ENGINE_NOT_INSTALLED",
          message: `${engine} isn't downloaded.`,
        });
      return offered;
    },
    ...more,
  });

/** The part in a quark's window, under `draft`, keeping what it was sent;
 * `answer` is what the quark's `onSend` does. */
async function draw(
  options: {
    draft?: string;
    answer?: () => Promise<void>;
    host?: ConversationHost | null;
    handle?: Ref<NewConversationHandle>;
    engine?: AgentEngine;
    choices?: Readonly<Record<string, string>>;
  } = {},
) {
  const sent: NewConversationSent[] = [];
  const shown = options.host === undefined ? host() : options.host;
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={shown}>
        <QuarkScopeContext.Provider value={{ id: "code", installation: "inst-c" }}>
          <NewConversation
            {...(options.handle ? { ref: options.handle } : {})}
            {...(options.engine ? { engine: options.engine } : {})}
            {...(options.choices ? { choices: options.choices } : {})}
            draft={options.draft ?? "start"}
            label="New thread"
            controls={<button type="button">Repository</button>}
            onSend={async (each) => {
              sent.push(each);
              await options.answer?.();
            }}
          />
        </QuarkScopeContext.Provider>
      </ConversationHostContext.Provider>,
    ),
  );
  return sent;
}
const button = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name,
  ) ?? null;
const click = (element: HTMLElement | null) =>
  act(async () => {
    if (!element) throw new Error("Nothing to click");
    element.click();
  });
/** The picker's choice named `name` in `group` (the rail's agents, the
 * models, the efforts), the picker opened first. */
async function pick(group: string, name: string) {
  const picker = button("Agent and model");
  if (picker?.getAttribute("aria-expanded") !== "true") await click(picker);
  const item = [
    ...container.querySelectorAll<HTMLElement>(
      `[role="dialog"][aria-label="Agent and model"] [role="radiogroup"][aria-label="${group}"] [role="radio"]`,
    ),
  ].find((each) => nameOf(each) === name || nameOf(each) === `${name}Default`);
  await click(item ?? null);
}
const nameOf = (item: Element) => {
  const label = item.getAttribute("aria-label");
  if (label) return label;
  const visible = item.cloneNode(true) as Element;
  for (const hidden of visible.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return visible.textContent?.trim();
};
const send = () => click(button("Send"));

/** Matter changes its current engine without changing the engines it offers. */
function matterOn(engine: AgentEngine) {
  let current = engine;
  const listeners = new Set<() => void>();
  const page = host({
    engine: () => current,
    engines: () => THREE,
    // A fresh OpenCode home has never downloaded Claude.
    engineOptions: async (engine) => {
      if (engine === "claude")
        throw matterFailureOf({
          code: "ENGINE_NOT_INSTALLED",
          message: "Claude isn't downloaded.",
        });
      return CATALOGUE[engine] as AgentEngineOptions;
    },
    setupChanges: {
      subscribe: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      get: () => current,
    },
  });
  return {
    host: page,
    change: (next: AgentEngine) =>
      act(async () => {
        current = next;
        for (const listener of listeners) listener();
      }),
  };
}
const THREE = [...TWO, engineChoice("opencode")];

test("a new box opens on Matter's OpenCode and says nothing about downloading Claude", async () => {
  const sent = await draw({ host: matterOn("opencode").host });
  expect(button("Agent and model")?.title).toBe("OpenCode");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain("isn't downloaded");
  await click(button("Agent and model"));
  expect(
    container.querySelector('[role="radio"][aria-label="OpenCode"]')?.getAttribute("aria-checked"),
  ).toBe("true");
  await writeIn(await messageBox(container, "New thread"), "Hello");
  await send();
  expect(sent[0]?.engine).toBe("opencode");
});

test("the quark's engine wins over Matter's engine", async () => {
  const matter = matterOn("opencode");
  await draw({ host: matter.host });
  expect(button("Agent and model")?.title).toBe("OpenCode");
  const sent = await draw({ host: matter.host, engine: "codex" });
  expect(button("Agent and model")?.title).toBe("Codex");
  await matter.change("claude");
  expect(button("Agent and model")?.title).toBe("Codex");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await writeIn(await messageBox(container, "New thread"), "Hello");
  await send();
  expect(sent[0]?.engine).toBe("codex");
});

test("the person's pick stays when Matter changes its engine", async () => {
  const matter = matterOn("opencode");
  const sent = await draw({ host: matter.host });
  expect(button("Agent and model")?.title).toBe("OpenCode");
  await pick("Agent", "Codex");
  await pick("Model", "GPT mini");
  await matter.change("claude");
  expect(button("Agent and model")?.title).toBe("Codex · GPT mini");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await writeIn(await messageBox(container, "New thread"), "Hello");
  await send();
  expect(sent[0]).toMatchObject({ engine: "codex", choices: { model: "gpt-mini" } });
});

test("before the person picks, the box follows Matter's engine changes", async () => {
  const matter = matterOn("opencode");
  const sent = await draw({ host: matter.host });
  expect(button("Agent and model")?.title).toBe("OpenCode");
  await matter.change("codex");
  expect(button("Agent and model")?.title).toBe("Codex");
  await writeIn(await messageBox(container, "New thread"), "Hello");
  await send();
  expect(sent[0]?.engine).toBe("codex");
});

test("before any agent exists, it is Matter's box: the person's words, the picker from what they have, the quark's own control", async () => {
  await draw();
  const box = await messageBox(container, "New thread");
  expect(box).toBeDefined();
  expect(button("Add to the message")).not.toBeNull();
  expect(button("Repository")).not.toBeNull();
  // The first engine the person has, by its icon, on what it runs unchosen: its own, not the last session's.
  await act(async () => {});
  expect(button("Agent and model")?.textContent).toBe("Opus · High");
  expect(button("Agent and model")?.title).toBe("Claude · Opus · High");
});

test("Send hands the quark the person's message and the engine and choices they picked, and the draft clears", async () => {
  const sent = await draw();
  await pick("Agent", "Codex");
  await act(async () => {});
  await pick("Model", "GPT mini");
  await writeIn(await messageBox(container, "New thread"), "Fix the flaky test");
  await send();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.message.text).toBe("Fix the flaky test");
  expect(sent[0]?.message.id).toMatch(/^[a-z0-9]{24}$/);
  expect(sent[0]?.engine).toBe("codex");
  // Only what they changed: the rest is the engine's own.
  expect(sent[0]?.choices).toEqual({ model: "gpt-mini" });
  expect(boxText(await messageBox(container, "New thread"))).toBe("");
});

test("a model picked after an effort takes the other choices back to the engine's own, and the picker shows it", async () => {
  const sent = await draw();
  await act(async () => {});
  await pick("Effort", "Low");
  await pick("Model", "Haiku 4.5");
  // The catalogue lists the default model's efforts only: Haiku's aren't known
  // until it runs, so Low isn't sent to a model that may not offer it.
  expect(button("Agent and model")?.textContent).not.toContain("Low");
  await writeIn(await messageBox(container, "New thread"), "Hi");
  await send();
  expect(sent[0]?.choices).toEqual({ model: "haiku-4-5" });
});

test("onSend says whether the command key was held, from the keyboard and from Send", async () => {
  const sent = await draw();
  const box = await messageBox(container, "New thread");
  await writeIn(box, "Stay here");
  await press(box, "Enter");
  await writeIn(box, "Open it");
  await press(box, "Enter", { metaKey: true, ctrlKey: true });
  await writeIn(box, "Clicked");
  await send();
  await writeIn(box, "Clicked with the key");
  await act(async () => {
    button("Send")?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true, ctrlKey: true }),
    );
  });
  expect(sent.map(({ message, command }) => [message.text, command])).toEqual([
    ["Stay here", false],
    ["Open it", true],
    ["Clicked", false],
    ["Clicked with the key", true],
  ]);
});

test("its handle's send() sends the draft once, and nothing from an empty box or during a send", async () => {
  const handle = createRef<NewConversationHandle>();
  let answer = () => {};
  const sent = await draw({
    handle,
    answer: () => new Promise<void>((resolve) => (answer = resolve)),
  });
  await act(async () => handle.current?.send());
  expect(sent).toHaveLength(0);
  await writeIn(await messageBox(container, "New thread"), "From a command");
  await act(async () => handle.current?.send());
  await act(async () => handle.current?.send());
  expect(sent.map(({ message, command }) => [message.text, command])).toEqual([
    ["From a command", false],
  ]);
  await act(async () => answer());
  expect(boxText(await messageBox(container, "New thread"))).toBe("");
  await act(async () => handle.current?.send());
  expect(sent).toHaveLength(1);
});

test("a box opened with the choices to start with starts with them, and sends them", async () => {
  const sent = await draw({ choices: { model: "opus", effort: "low" } });
  await act(async () => {});
  expect(button("Agent and model")?.textContent).toMatch(/Opus.*Low/);
  // Its menu has them picked too.
  await click(button("Agent and model"));
  const checked = [...container.querySelectorAll('[role="radio"][aria-checked="true"]')].map(
    nameOf,
  );
  expect(checked).toEqual(expect.arrayContaining(["OpusDefault", "Low"]));
  await writeIn(await messageBox(container, "New thread"), "Go");
  await send();
  expect(sent[0]?.choices).toEqual({ model: "opus", effort: "low" });
});

test("a send before the engine's choices are read waits for them, and starts with the remembered ones", async () => {
  let answer = () => {};
  const slow = host({
    engineOptions: (engine) =>
      new Promise<AgentEngineOptions>((resolve) => {
        answer = () => resolve(CATALOGUE[engine] as AgentEngineOptions);
      }),
  });
  const sent = await draw({ host: slow, choices: { model: "opus", effort: "low" } });
  const box = await messageBox(container, "New thread");
  await writeIn(box, "Go");
  await press(box, "Enter");
  // Not yet: the remembered choices aren't known to be offered, as Send says.
  expect(sent).toHaveLength(0);
  expect(sendNamed("Reading Claude's choices")?.getAttribute("aria-disabled")).toBe("true");
  await act(async () => answer());
  await press(box, "Enter");
  expect(sent[0]?.choices).toEqual({ model: "opus", effort: "low" });
});

test("a choice to start with that the engine no longer offers is dropped, and its default stands", async () => {
  const sent = await draw({ choices: { model: "retired-model", effort: "low" } });
  await act(async () => {});
  // The model it no longer offers is gone from the chip: its default stands.
  expect(button("Agent and model")?.textContent).toBe("Opus · Low");
  await writeIn(await messageBox(container, "New thread"), "Go");
  await send();
  expect(sent[0]?.choices).toEqual({ effort: "low" });
});

test("the person's own pick wins over the choices to start with", async () => {
  const sent = await draw({ choices: { model: "opus", effort: "low" } });
  await act(async () => {});
  await pick("Effort", "High");
  await writeIn(await messageBox(container, "New thread"), "Go");
  await send();
  expect(sent[0]?.choices).toEqual({ model: "opus", effort: "high" });
});

test("a send the quark refuses leaves the draft as it was, and the box says why", async () => {
  await draw({
    answer: async () => {
      throw matterFailureOf({ code: "THREAD_NOT_MADE", message: "The folder couldn't be made." });
    },
  });
  await writeIn(await messageBox(container, "New thread"), "Keep me");
  await send();
  expect(boxText(await messageBox(container, "New thread"))).toBe("Keep me");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "The folder couldn't be made.",
  );
});

test("its draft is kept under the quark's key through a restart, apart from the quark's other boxes", async () => {
  await draw({ draft: "start" });
  await writeIn(await messageBox(container, "New thread"), "Half a thought");
  // Matter starting again: a new window with only what window storage kept.
  await act(async () => root.render(null));
  const stored = Array.from({ length: localStorage.length }, (_, index) => {
    const key = localStorage.key(index) ?? "";
    return [key, localStorage.getItem(key) ?? ""] as const;
  });
  forgetConversations();
  for (const [key, value] of stored) localStorage.setItem(key, value);
  await draw({ draft: "start" });
  expect(boxText(await messageBox(container, "New thread"))).toBe("Half a thought");
  await draw({ draft: "project:atlas" });
  expect(boxText(await messageBox(container, "New thread"))).toBe("");
});

test("an engine whose choices can't be read says why, and still takes the message", async () => {
  const sent = await draw({
    host: host({ engines: () => PI_FIRST, engine: () => "pi" }),
  });
  await act(async () => {});
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("pi isn't downloaded.");
  await writeIn(await messageBox(container, "New thread"), "Go");
  await send();
  expect(sent[0]).toMatchObject({ engine: "pi", choices: {} });
});

test("an engine downloaded while the box is open is read again: the line goes and its models show", async () => {
  // Pi isn't downloaded, then is, as Matter's page says when its setup changes.
  let downloaded = false;
  const listeners = new Set<() => void>();
  let version = 0;
  const changing = host({
    engines: () => PI_FIRST,
    engine: () => "pi",
    engineOptions: async (engine) => {
      if (engine === "pi" && downloaded) return CATALOGUE.claude as AgentEngineOptions;
      const offered = CATALOGUE[engine];
      if (!offered)
        throw matterFailureOf({
          code: "ENGINE_OPTIONS_NEED_SETUP",
          message: `${engine} isn't downloaded.`,
        });
      return offered;
    },
    engineSetup: (engine) =>
      engine === "pi" && !downloaded ? (
        <section aria-label="Set up Pi">
          <span>Pi isn't on this computer yet</span>
          <button type="button" onClick={() => {}}>
            Download Pi
          </button>
        </section>
      ) : null,
    setupChanges: {
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      get: () => version,
    },
  });
  const sent = await draw({ host: changing });
  await act(async () => {});
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(button("Download Pi")).not.toBeNull();
  await act(async () => {
    downloaded = true;
    version += 1;
    for (const listener of listeners) listener();
  });
  await act(async () => {});
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await pick("Model", "Opus");
  await writeIn(await messageBox(container, "New thread"), "Go");
  await send();
  expect(sent[0]).toMatchObject({ engine: "pi", choices: { model: "opus" } });
});

test("a missing chosen engine draws its host's setup step and its picker leads to Settings", async () => {
  let opened = 0;
  let downloaded = 0;
  await draw({
    host: host({
      engineOptions: async () => {
        throw matterFailureOf({
          code: "ENGINE_OPTIONS_NEED_SETUP",
          message: "Claude isn't downloaded.",
          guidance: "Download it in Settings → Agent.",
        });
      },
      engineSetup: () => (
        <section aria-label="Set up Claude">
          <span>Claude isn't on this computer yet</span>
          <button
            type="button"
            onClick={() => {
              downloaded += 1;
            }}
          >
            Download Claude
          </button>
        </section>
      ),
      openAgents: () => {
        opened += 1;
      },
    }),
  });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('section[aria-label="Set up Claude"]')?.textContent).toContain(
    "Claude isn't on this computer yet",
  );
  await click(button("Download Claude"));
  expect(downloaded).toBe(1);
  await click(button("Agent and model"));
  expect(container.querySelector('[role="note"]')?.textContent).toBe("Claude isn't downloaded.");
  await click(button("Set up Claude"));
  expect(opened).toBe(1);
  expect(button("Agent and model")?.getAttribute("aria-expanded")).toBe("false");
});

test("a read failing for another reason keeps its alert even while setup is shown", async () => {
  await draw({
    host: host({
      engineOptions: async () => {
        throw matterFailureOf({
          code: "ENGINE_OPTIONS_FAILED",
          message: "The catalogue couldn't be read.",
        });
      },
      engineSetup: () => <button type="button">Sign in to Claude</button>,
    }),
  });
  expect(container.querySelector('[role="alert"] span')?.textContent).toBe(
    "The catalogue couldn't be read.",
  );
  expect(button("Sign in to Claude")).not.toBeNull();
});

test("outside Matter's page, as in a quark's own tests, it offers Matter's engines and sends", async () => {
  const sent = await draw({ host: null });
  await writeIn(await messageBox(container, "New thread"), "Hello");
  await send();
  expect(sent[0]).toMatchObject({ engine: "claude", message: { text: "Hello" } });
});

test("a new conversation starts with the last model and effort picked for that agent anywhere", async () => {
  const sent = await draw({
    host: host({
      agentChoices: {
        get: (engine) => (engine === "claude" ? { model: "haiku-4-5", effort: "low" } : undefined),
        remember() {},
      },
    }),
    choices: { model: "opus", effort: "high" },
  });
  expect(button("Agent and model")?.textContent).toContain("Haiku 4.5");
  expect(button("Agent and model")?.textContent).toContain("Low");
  await writeIn(await messageBox(container, "New thread"), "Hello");
  await send();
  expect(sent[0]?.choices).toEqual({ model: "haiku-4-5", effort: "low" });
});

test("choosing a model and effort records those picks, looking at another agent records nothing", async () => {
  const remembered: unknown[] = [];
  await draw({
    host: host({
      agentChoices: { get: () => undefined, remember: (...pick) => remembered.push(pick) },
    }),
  });
  await pick("Agent", "Codex");
  expect(remembered).toEqual([]);
  await pick("Agent", "Claude");
  await pick("Model", "Haiku 4.5");
  await pick("Effort", "Low");
  expect(remembered).toEqual([
    ["claude", "model", "haiku-4-5"],
    ["claude", "effort", "low"],
  ]);
});

test("choosing another agent's default model replaces its old remembered model", async () => {
  const remembered: unknown[] = [];
  const sent = await draw({
    engine: "codex",
    host: host({
      agentChoices: {
        get: (engine) => (engine === "claude" ? { model: "haiku-4-5", effort: "low" } : undefined),
        remember: (...pick) => remembered.push(pick),
      },
    }),
  });
  await pick("Agent", "Claude");
  expect(remembered).toEqual([]);
  await pick("Model", "Opus");
  expect(remembered).toEqual([["claude", "model", "opus"]]);
  await writeIn(await messageBox(container, "New thread"), "Hello");
  await send();
  expect(sent[0]?.choices).toEqual({ model: "opus" });
});

test("an unavailable remembered model waits for a new pick instead of starting on the default", async () => {
  const sent = await draw({
    host: host({ agentChoices: { get: () => ({ model: "gone" }), remember() {} } }),
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("doesn't offer");
  expect(button("Agent and model")?.textContent).not.toContain("Opus");
  await writeIn(await messageBox(container, "New thread"), "Hello");
  await send();
  expect(sent).toEqual([]);
  await pick("Effort", "Low");
  await send();
  expect(sent).toEqual([]);
  await pick("Model", "Haiku 4.5");
  await send();
  expect(sent[0]?.choices).toEqual({ model: "haiku-4-5" });
});

test("without an agent chosen in Matter, a new box leads to choosing one and sends nothing", async () => {
  const sent = await draw({ host: host({ engine: () => undefined }) });
  expect(container.querySelector('section[aria-label="Choose an agent"]')?.textContent).toContain(
    "No agent is chosen",
  );
  expect(button("Download Claude")).toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  const box = await messageBox(container, "New thread");
  await writeIn(box, "Keep this");
  await press(box, "Enter");
  expect(sent).toEqual([]);
  // Send says why it is off.
  expect(sendNamed("Choose an agent for it first")?.getAttribute("aria-disabled")).toBe("true");
  await click(button("Choose an agent"));
  expect(container.querySelector('[role="dialog"][aria-label="Agent and model"]')).not.toBeNull();
  expect(boxText(await messageBox(container, "New thread"))).toBe("Keep this");
});

test("with no agent chosen, the quiet step opens this box's picker and choosing sends on that agent", async () => {
  const remembered: unknown[] = [];
  const sent = await draw({
    host: host({
      engine: () => undefined,
      agentChoices: {
        get: (engine) => (engine === "codex" ? { model: "gone" } : undefined),
        remember: (...pick) => remembered.push(pick),
      },
    }),
  });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(button("Agent and model")?.title).toBe("Choose an agent");
  const box = await messageBox(container, "New thread");
  await writeIn(box, "Hello");
  await press(box, "Enter");
  expect(sent).toEqual([]);
  await click(button("Choose an agent"));
  expect(container.querySelector('[role="dialog"][aria-label="Agent and model"]')).not.toBeNull();
  expect(container.querySelector('[role="radio"][aria-checked="true"]')).toBeNull();
  await pick("Agent", "Codex");
  expect(remembered).toEqual([]);
  await pick("Model", "GPT");
  expect(remembered).toEqual([["codex", "model", "gpt"]]);
  expect(container.querySelector('section[aria-label="Choose an agent"]')).toBeNull();
  expect(boxText(await messageBox(container, "New thread"))).toBe("Hello");
  await send();
  expect(sent[0]).toMatchObject({ engine: "codex", choices: { model: "gpt" } });
});

test("Codex's implicit effort in the start box is the effort its first turn runs", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const answers = {
        "config/read": () => ({
          config: { model: "gpt-6-luna", model_reasoning_effort: "xhigh" },
          origins: {},
        }),
        "thread/start": () => ({
          thread: { id: "thread" },
          model: "gpt-6-luna",
          reasoningEffort: "xhigh",
          serviceTier: null,
        }),
      };
      const reader = yield* server(answers);
      const catalogue = yield* reader.driver.catalogue({
        folder: "/work",
        mode: "agent",
      });
      const sent = yield* Effect.promise(() =>
        draw({
          engine: "codex",
          choices: { model: "gpt-6-luna" },
          host: host({
            engineOptions: async () => publicOptions({ options: catalogue.options }, "codex"),
          }),
        }),
      );
      expect(button("Agent and model")?.title).toContain("Extra high");
      yield* Effect.promise(async () => {
        await writeIn(await messageBox(container, "New thread"), "Hello");
        await send();
      });
      const first = sent[0];
      expect(first?.choices).toEqual({ model: "gpt-6-luna" });
      const side = yield* opened({ choices: first?.choices ?? {} }, answers);
      const turn = yield* side.prompt();
      expect(turn.params.effort).toBe("xhigh");
      expect(turn.params.collaborationMode).toMatchObject({
        settings: { reasoning_effort: "xhigh" },
      });
    }).pipe(Effect.scoped),
  );
});

test("Pi's implicit thinking in the start box survives into its first prompt", async () => {
  const root = await tempFolder("new-pi-effort");
  // Pi's structured state is High before any choice; its next command must
  // be the prompt, so an implicit pick must not reset that thinking level.
  const start = opening("approve").map((item): Item => {
    if (!("out" in item) || item.out.type !== "response") return item;
    if (item.out.command === "get_state")
      return {
        out: { ...item.out, data: { ...(item.out.data as object), thinkingLevel: "high" } },
      };
    if (item.out.command === "get_available_thinking_levels")
      return { out: { ...item.out, data: { levels: ["off", "low", "high"] } } };
    return item;
  });
  const scene: Item[] = [
    ...start,
    { in: { type: "prompt", id: "first", message: "Hello" } },
    {
      out: {
        type: "response",
        id: "first",
        command: "prompt",
        success: true,
        data: { disposition: "started" },
      },
    },
    { out: { type: "agent_start" } },
  ];
  await Effect.runPromise(
    Effect.gen(function* () {
      const launcher = recordedPi([start, scene], { root });
      const driver = yield* piDriver({
        binary: "/pi",
        version: "1.5.0",
        env: {},
        sessions: "/sessions",
      }).pipe(Effect.provideService(EngineLauncher, launcher));
      const catalogue = yield* driver.catalogue({ folder: root, mode: "asks" });
      const sent = yield* Effect.promise(() =>
        draw({
          engine: "pi",
          host: host({
            engines: () => PI_FIRST,
            engineOptions: async () => publicOptions({ options: catalogue.options }, "pi"),
          }),
        }),
      );
      expect(button("Agent and model")?.title).toContain("High");
      yield* Effect.promise(async () => {
        await writeIn(await messageBox(container, "New thread"), "Hello");
        await send();
      });
      expect(sent[0]?.choices).toEqual({});
      const session = yield* driver.open(
        { folder: root, mode: "asks", choices: sent[0]?.choices ?? {} },
        fakeHost(),
      );
      yield* session.events.pipe(Stream.runDrain, Effect.forkScoped);
      yield* session.prompt({
        turn: "first",
        input: [{ kind: "text", text: "Hello" }],
        speaker: "person",
      });
      expect(
        (yield* session.catalogue).options.find((option) => option.id === "thinking")?.default,
      ).toBe("high");
    }).pipe(Effect.scoped),
  );
});

test("a missing-agent refusal keeps the message and opens its picker from a quiet recovery row", async () => {
  await draw({
    answer: async () => {
      throw new ConversationNeedsEngine({});
    },
  });
  await writeIn(await messageBox(container, "New thread"), "Keep this message");
  await send();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    new ConversationNeedsEngine({}).message,
  );
  expect(boxText(await messageBox(container, "New thread"))).toBe("Keep this message");
  await click(button("Choose an agent"));
  expect(container.querySelector('[role="dialog"][aria-label="Agent and model"]')).not.toBeNull();
});

test("a box drawn while its computer is away keeps the model it last knew and says nothing of a failed send: its read failed, nothing was sent", async () => {
  let away = false;
  const reading = host({
    engineOptions: async (engine) => {
      if (away)
        throw matterFailureOf({
          code: "COMPUTER_AWAY",
          message: "studio is away, so nothing was sent.",
          guidance: "It can go again once it is back.",
        });
      return CATALOGUE[engine] as AgentEngineOptions;
    },
  });
  // Read once while studio answers, as the page's other boxes do.
  await draw({ host: reading, choices: { model: "haiku-4-5" } });
  await act(async () => root.unmount());
  root = createRoot(container);
  away = true;
  await act(async () =>
    root.render(
      <ComputerAwayContext value={true}>
        <ConversationHostContext.Provider value={reading}>
          <QuarkScopeContext.Provider value={{ id: "code", installation: "inst-c" }}>
            <NewConversation
              draft="start"
              label="New thread"
              choices={{ model: "haiku-4-5" }}
              onSend={async () => {}}
            />
          </QuarkScopeContext.Provider>
        </ConversationHostContext.Provider>
      </ComputerAwayContext>,
    ),
  );
  await act(async () => {});
  expect(container.textContent).not.toContain("nothing was sent");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(button("Agent and model")?.textContent).toContain("Haiku 4.5");
});

/** The box under `away`, its host `shown`, choices to start with `choices`. */
const drawAway = (shown: ConversationHost, away: boolean) =>
  act(async () =>
    root.render(
      <ComputerAwayContext value={away}>
        <ConversationHostContext.Provider value={shown}>
          <QuarkScopeContext.Provider value={{ id: "code", installation: "inst-c" }}>
            <NewConversation draft="start" label="New thread" onSend={async () => {}} />
          </QuarkScopeContext.Provider>
        </ConversationHostContext.Provider>
      </ComputerAwayContext>,
    ),
  );
const awayFailure = matterFailureOf({
  code: "COMPUTER_AWAY",
  message: "studio is away, so nothing was sent.",
  guidance: "It can go again once it is back.",
});

test("away, an engine this page never read says nothing of a send, in the box or in its picker", async () => {
  await drawAway(
    host({
      engineOptions: async () => {
        throw awayFailure;
      },
    }),
    true,
  );
  await act(async () => {});
  await click(button("Agent and model"));
  expect(container.textContent).not.toContain("nothing was sent");
});

test("away, a read that fails for another reason still says so", async () => {
  await drawAway(
    host({
      engineOptions: async () => {
        throw matterFailureOf({
          code: "ENGINE_OPTIONS_FAILED",
          message: "The catalogue couldn't be read.",
        });
      },
    }),
    true,
  );
  await act(async () => {});
  expect(container.querySelector('[role="alert"] span')?.textContent).toBe(
    "The catalogue couldn't be read.",
  );
});

test("a remembered model waits for a pick when a live read fails, though an earlier read is kept", async () => {
  let failing = false;
  const reading = host({
    agentChoices: { get: () => ({ model: "haiku-4-5" }), remember() {} },
    engineOptions: async (engine) => {
      if (failing)
        throw matterFailureOf({
          code: "ENGINE_OPTIONS_FAILED",
          message: "The catalogue couldn't be read.",
        });
      return CATALOGUE[engine] as AgentEngineOptions;
    },
  });
  await draw({ host: reading });
  await act(async () => root.unmount());
  root = createRoot(container);
  failing = true;
  const sent = await draw({ host: reading });
  await act(async () => {});
  await writeIn(await messageBox(container, "New thread"), "Hello");
  await send();
  expect(sent).toEqual([]);
});

/** A page whose Claude reads its choices only once it is used: a listing
 * says so, and a read for Claude chosen downloads first, saying so in its
 * setup line until the test lets it finish. `reads` is each read, by engine
 * and whether it was chosen. */
function untilUsed(options: { fails?: () => boolean } = {}) {
  const reads: [AgentEngine, boolean][] = [];
  const listeners = new Set<() => void>();
  // As Matter's agents do: a read while it downloads joins that download,
  // and once it is done the choices are at hand.
  let download: Promise<AgentEngineOptions> | undefined;
  let downloads = 0;
  let done = false;
  let finish = () => {};
  /** Its last download's failure, until the next one starts. */
  let failure: { code: string; message: string; guidance?: string } | undefined;
  const downloading = () => download !== undefined;
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const page = host({
    engine: () => "codex",
    engineOptions: (engine, read) => {
      const chosen = read?.chosen === true;
      reads.push([engine, chosen]);
      if (engine !== "claude" || done)
        return Promise.resolve(CATALOGUE[engine] as AgentEngineOptions);
      if (!chosen)
        return Promise.reject(
          matterFailureOf({
            code: "ENGINE_OPTIONS_UNTIL_USED",
            message: "Claude's choices appear once a conversation on it starts.",
          }),
        );
      if (download) return download;
      downloads += 1;
      failure = undefined;
      download = new Promise<AgentEngineOptions>((resolve, reject) => {
        finish = () => {
          download = undefined;
          if (options.fails?.()) {
            failure = {
              code: "ENGINE_START_FAILED",
              message:
                "Claude needs one download, and Matter couldn't connect to registry.npmjs.org",
              guidance: "Check your connection, then try again.",
            };
            reject(
              matterFailureOf({
                code: "ENGINE_OPTIONS_NOT_READIED",
                message:
                  "Claude needs one download, and Matter couldn't connect to registry.npmjs.org.",
                guidance: "Check your connection, then try again.",
              }),
            );
          } else {
            done = true;
            resolve(CATALOGUE.claude as AgentEngineOptions);
          }
          changed();
        };
      });
      changed();
      return download;
    },
    // As Matter's page answers it, from the SDK's one state.
    engineReadiness: (engine) => {
      if (engine !== "claude" || done) return undefined;
      if (downloading())
        return {
          kind: "readying",
          why: "Getting Claude ready",
          detail: "A one-time download",
          queued: "Waits for Claude",
        };
      if (failure)
        return {
          kind: "failed",
          problem: failure,
          // Settings' and every surface's Try again: a use of it, outside any box.
          tryAgain: () => void page.engineOptions("claude", { chosen: true }).catch(() => {}),
        };
      return { kind: "note", placeholder: "Claude gets ready when you send" };
    },
    setupChanges: {
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      get: () => `${downloading()} ${failure?.message} ${done}`,
    },
  });
  return {
    host: page,
    reads,
    finish: () => act(async () => finish()),
    /** How many downloads were started. */
    started: () => downloads,
  };
}
const status = () => container.querySelector('[role="status"]')?.textContent ?? null;

test("looking at an engine in the box's picker lists it and downloads nothing; choosing it reads it as chosen, says the download meanwhile, then shows its models", async () => {
  const page = untilUsed();
  const sent = await draw({ host: page.host });
  await act(async () => {});
  await pick("Agent", "Claude");
  // Looked at: a listing, which says when its choices come, and offers it.
  expect(page.reads).toEqual([
    ["codex", false],
    ["claude", false],
  ]);
  expect(container.querySelector(".conversation-picker-other")?.textContent).toBe(
    "Claude's choices appear once a conversation on it starts.Use Claude",
  );
  await click(button("Use Claude"));
  await act(async () => {});
  // Chosen: read as chosen, Claude alone.
  expect(page.reads.filter(([, chosen]) => chosen).map(([engine]) => engine)).toContain("claude");
  expect(page.reads.filter(([engine, chosen]) => chosen && engine !== "claude")).toEqual([]);
  expect(status()).toBe("Getting Claude ready");
  await page.finish();
  await act(async () => {});
  expect(status()).toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await pick("Model", "Opus");
  await writeIn(await messageBox(container, "New thread"), "Go");
  await send();
  expect(sent[0]).toMatchObject({ engine: "claude", choices: { model: "opus" } });
});

test("an engine the box only follows is listed: that its send readies it is a plain line, from its readiness, not a failure", async () => {
  const page = untilUsed();
  await draw({ host: { ...page.host, engine: () => "claude" } });
  await act(async () => {});
  expect(page.reads).toEqual([["claude", false]]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("Claude gets ready when you send");
  expect(button("Try again")).toBeNull();
});

test("a box only listing Claude says a download that failed for another surface, with its Try again, not that the choices come", async () => {
  const page = untilUsed();
  let tried = 0;
  await draw({
    host: {
      ...page.host,
      engine: () => "claude",
      engineReadiness: (engine) =>
        engine === "claude"
          ? {
              kind: "failed",
              problem: {
                code: "ENGINE_START_FAILED",
                message:
                  "Claude needs one download, and Matter couldn't connect to registry.npmjs.org",
              },
              tryAgain: () => {
                tried += 1;
              },
            }
          : undefined,
    },
  });
  await act(async () => {});
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Matter couldn't connect to registry.npmjs.org",
  );
  expect(container.textContent).not.toContain("gets ready when you send");
  await click(button("Try again"));
  expect(tried).toBe(1);
  // Listed, not used: the box started no download of its own.
  expect(page.started()).toBe(0);
});

test("a chosen engine's download that fails says why in the box, keeps Send open, and the box recovers on Try again: its models show and it sends on them", async () => {
  let failing = true;
  const page = untilUsed({ fails: () => failing });
  const sent = await draw({ host: page.host });
  await act(async () => {});
  await pick("Agent", "Claude");
  await click(button("Use Claude"));
  await act(async () => {});
  await page.finish();
  await act(async () => {});
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Matter couldn't connect to registry.npmjs.org",
  );
  // Send isn't held: the person's message would be a use that tries again.
  await writeIn(await messageBox(container, "New thread"), "Go");
  expect(button("Send")?.disabled).toBe(false);
  // A failed download isn't tried again by itself: only Try again does.
  await act(async () => {});
  await act(async () => {});
  expect(page.started()).toBe(1);
  failing = false;
  const before = page.started();
  await click(button("Try again"));
  await act(async () => {});
  expect(page.started()).toBeGreaterThan(before);
  expect(status()).toBe("Getting Claude ready");
  await page.finish();
  await act(async () => {});
  expect(container.querySelector('[role="alert"]')).toBeNull();
  // Recovered: nothing of the failure stays, and its models are the box's.
  expect(button("Try again")).toBeNull();
  await pick("Model", "Opus");
  expect(boxText(await messageBox(container, "New thread"))).toBe("Go");
  await send();
  expect(sent[0]).toMatchObject({ engine: "claude", choices: { model: "opus" } });
});

test("a retry started elsewhere while a box holds an old failure shows only the downloading words: no old failure, no Try again", async () => {
  let failing = true;
  const page = untilUsed({ fails: () => failing });
  await draw({ host: page.host });
  await act(async () => {});
  await pick("Agent", "Claude");
  await click(button("Use Claude"));
  await act(async () => {});
  await page.finish();
  await act(async () => {});
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Matter couldn't connect to registry.npmjs.org",
  );
  // Settings' Try again, say: another surface downloads again.
  failing = false;
  let elsewhere: Promise<unknown> = Promise.resolve();
  await act(async () => {
    elsewhere = page.host.engineOptions("claude", { chosen: true }).catch(() => {});
  });
  expect(status()).toBe("Getting Claude ready");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(button("Try again")).toBeNull();
  await page.finish();
  await act(async () => elsewhere);
  expect(status()).toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("a box with its models read while the SDK's download failed says that failure, with Try again, beside the models", async () => {
  let tried = 0;
  await draw({
    host: host({
      engine: () => "claude",
      engineReadiness: () => ({
        kind: "failed",
        problem: {
          code: "ENGINE_START_FAILED",
          message: "registry.npmjs.org answered 503 to Claude's one download",
          guidance: "Try again later.",
        },
        tryAgain: () => {
          tried += 1;
        },
      }),
    }),
  });
  await act(async () => {});
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "registry.npmjs.org answered 503 to Claude's one download",
  );
  await click(button("Try again"));
  expect(tried).toBe(1);
  // Its models are still the box's: the catalogue is the reads', the SDK's words readiness's.
  await pick("Model", "Opus");
  expect(button("Agent and model")?.getAttribute("title") ?? "").toContain("Opus");
});

const sendNamed = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.getAttribute("aria-label") === name,
  ) ?? null;

test("a box following an engine whose choices wait for its first use offers it in its own picker, and Use reads it as chosen", async () => {
  const page = untilUsed();
  await draw({ host: { ...page.host, engine: () => "claude" } });
  await act(async () => {});
  await click(button("Agent and model"));
  expect(container.querySelector(".conversation-picker-other")?.textContent).toBe(
    "Claude's choices appear once a conversation on it starts.Use Claude",
  );
  await click(button("Use Claude"));
  await act(async () => {});
  expect(page.started()).toBe(1);
  expect(status()).toBe("Getting Claude ready");
});

test("while its engine gets ready for another surface, a box following it says so, takes the Send, and takes up the choices once read", async () => {
  const page = untilUsed();
  await draw({ host: { ...page.host, engine: () => "claude" } });
  await act(async () => {});
  expect(container.textContent).toContain("Claude gets ready when you send");
  // Another window chose Claude: its download is under way.
  let elsewhere: Promise<unknown> = Promise.resolve();
  await act(async () => {
    elsewhere = page.host.engineOptions("claude", { chosen: true });
  });
  expect(status()).toBe("Getting Claude ready");
  expect(container.textContent).toContain("A one-time download");
  // Getting ready takes the Send: what is sent waits in the conversation it makes.
  await writeIn(await messageBox(container, "New thread"), "Make me a habit tracker");
  expect(button("Send")?.disabled).toBe(false);
  expect(button("Send")?.getAttribute("aria-disabled")).toBeNull();
  await page.finish();
  await act(async () => elsewhere);
  // Read whole there, its choices stand here: the line goes, the models show.
  expect(container.textContent).not.toContain("gets ready when you send");
  expect(status()).toBeNull();
  await pick("Model", "Opus");
  expect(button("Agent and model")?.getAttribute("title") ?? "").toContain("Opus");
});

test("a remembered model with a failed download says the download's failure, with Try again, and no model to choose", async () => {
  const page = untilUsed({ fails: () => true });
  await draw({
    host: {
      ...page.host,
      agentChoices: { get: () => ({ model: "opus" }), remember: () => {} },
    },
  });
  await act(async () => {});
  await pick("Agent", "Claude");
  await click(button("Use Claude"));
  await act(async () => {});
  await page.finish();
  await act(async () => {});
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Matter couldn't connect to registry.npmjs.org",
  );
  expect(button("Try again")).not.toBeNull();
  expect((await messageBox(container, "New thread")).placeholder).not.toBe(
    "Choose another model below",
  );
});
