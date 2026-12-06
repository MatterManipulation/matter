// @vitest-environment jsdom

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentRequest } from "../src/agent/bridge.ts";
import type { AgentView, EngineView } from "../src/agent/view.ts";
import { AgentSettings as AgentSettingsReader } from "../src/renderer/AgentSettings.tsx";
import { QuickAnswers } from "../src/renderer/QuickAnswers.tsx";
import type { SettingValues } from "../src/renderer/settings/catalog.ts";
import { SettingsStateContext } from "../src/renderer/settings/Setting.tsx";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { AgentPreferences } from "../src/sdk/preferences.ts";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import {
  ABSENT,
  act,
  agentStore,
  fakeAgent,
  INSTALLED,
  onPage,
  sessionOn,
  viewOf,
} from "./agent-store-fixture.tsx";

const AgentSettings = onPage(AgentSettingsReader, "agent");

/** Settings' values with `preferences`, as the page reads them, and the
 * preferences each change applies. */
function settingsWith(preferences: AgentPreferences = {}) {
  const applied: (AgentPreferences | undefined)[] = [];
  const values: SettingValues = {
    view: {},
    agents: preferences,
    appearance: DEFAULT_APPEARANCE,
    dictationKey: "either",
    seeWindows: false,
    changeLook: true,
  };
  const state = {
    values,
    apply: (next: SettingValues) => void applied.push(next.agents),
    found: undefined,
  };
  return { state, applied };
}

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const alerts = () =>
  [...container.querySelectorAll('[role="alert"]')].map((item) => item.textContent);
/** Opens the page's Advanced fold, where connecting an outside agent, the
 * fallback model and quick answers are. */
const openAdvanced = () =>
  act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Advanced"))
      ?.click(),
  );

test("Settings → Agent shows how to add Matter to each outside agent, and copies it", async () => {
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  const commands = [
    {
      client: "Claude Code",
      text: "claude mcp add --scope user matter -- /home/me/.matter/bin/matter mcp",
    },
    { client: "Codex", text: "codex mcp add matter -- /home/me/.matter/bin/matter mcp" },
  ];
  await act(async () =>
    root.render(
      <AgentSettings
        agent={agentStore(undefined)}
        openExternal={() => {}}
        connectCommands={async () => commands}
      />,
    ),
  );
  // Few connect another agent: it waits under Advanced, read once it opens.
  expect(container.textContent).not.toContain(commands[0]?.text);
  await openAdvanced();
  for (const { text } of commands) expect(container.textContent).toContain(text);
  const copy = [...container.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === "Copy the command for Codex",
  );
  await act(async () => copy?.click());
  expect(copied).toEqual([commands[1]?.text]);
});

test("Settings → Agent says why it couldn't read the connect commands, and reads them again on Retry", async () => {
  let fails = true;
  const commands = [{ client: "Codex", text: "codex mcp add matter -- matter mcp" }];
  await act(async () =>
    root.render(
      <AgentSettings
        agent={agentStore(undefined)}
        openExternal={() => {}}
        connectCommands={async () => {
          if (fails) throw new Error("The window lost Matter");
          return commands;
        }}
      />,
    ),
  );
  await openAdvanced();
  expect(alerts()).toEqual([expect.stringContaining("The window lost Matter")]);
  fails = false;
  const retry = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry",
  );
  await act(async () => retry?.click());
  expect(alerts()).toEqual([]);
  expect(container.textContent).toContain(commands[0]?.text);
});

test("Settings shows a catalogue failure, retry and discovery progress", async () => {
  const asked: AgentRequest[] = [];
  const initial = agentStore(undefined);
  const view: AgentView = {
    engines: {
      opencode: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      pi: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      antigravity: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      claude: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "installed", version: "1" },
        signIn: { state: "idle" },
        optionsDiscovery: {
          state: "failed",
          problem: {
            code: "ENGINE_OPTIONS_FAILED",
            message: "Discovery failed",
            guidance: "Sign in and try again",
          },
        },
      },
      codex: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
    },
    session: null,
  };
  let snapshot = { ...initial.get(), view };
  const store = {
    ...initial,
    // Its engines' models, for the fallback, which this test isn't about.
    models: async () => ({ ok: true as const, models: [] }),
    get: () => snapshot,
    request: async (request: AgentRequest) => {
      asked.push(request);
      return { ok: true as const };
    },
  };
  const render = () =>
    act(async () =>
      root.render(
        <AgentSettings agent={store} openExternal={() => {}} connectCommands={async () => []} />,
      ),
    );
  await render();
  expect(alerts()).toEqual([expect.stringContaining("Discovery failed")]);
  const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Try again",
  );
  if (!retry) throw new Error("No retry button");
  await act(async () => retry.click());
  expect(asked.at(-1)).toEqual({ type: "discover-options", engine: "claude" });
  snapshot = {
    ...snapshot,
    view: {
      ...view,
      engines: {
        ...view.engines,
        claude: { ...view.engines.claude, optionsDiscovery: { state: "loading" } },
      },
    },
  };
  await render();
  expect(alerts()).toEqual([]);
  expect(container.querySelector('[role="status"][aria-label$="\'s choices"]')).not.toBeNull();
});

test("an engine whose SDK isn't here yet shows as installed, with a plain line its readiness says and nothing to retry", async () => {
  const initial = agentStore(undefined);
  const absent = {
    program: { by: "none" as const },
    get: {
      by: "installer" as const,
      command: "curl -fsSL https://example.invalid/install.sh | bash",
    },
    install: { state: "absent" as const },
    signIn: { state: "idle" as const },
  };
  // Said as every surface says it, from its one state.
  const line = "Claude gets ready when you send";
  const view: AgentView = {
    engines: {
      opencode: absent,
      pi: absent,
      antigravity: absent,
      codex: absent,
      claude: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: absent.get,
        install: { state: "installed", version: "1" },
        signIn: { state: "idle" },
        identity: { signedIn: true, label: "sam@example.com" },
        firstUse: { state: "needed" },
      },
    },
    session: null,
  };
  const store = {
    ...initial,
    models: async () => ({ ok: true as const, models: [] }),
    get: () => ({ ...initial.get(), view }),
    request: async () => ({ ok: true as const }),
  };
  await act(async () =>
    root.render(
      <AgentSettings agent={store} openExternal={() => {}} connectCommands={async () => []} />,
    ),
  );
  expect(container.textContent).toContain(line);
  expect(container.textContent).toContain("sam@example.com");
  expect(alerts()).toEqual([]);
  const retry = [...container.querySelectorAll("button")].filter((button) =>
    ["Try again", "Check again"].includes(button.textContent?.trim() ?? ""),
  );
  expect(retry).toEqual([]);
});

test("Settings says Claude's download in its own words while it runs, and its failure with a Try again that is the person's use, or Sign in once that finds nobody signed in", async () => {
  const initial = agentStore(undefined);
  const absent = {
    program: { by: "none" as const },
    get: {
      by: "installer" as const,
      command: "curl -fsSL https://example.invalid/install.sh | bash",
    },
    install: { state: "absent" as const },
    signIn: { state: "idle" as const },
  };
  const claude = (firstUse: EngineView["firstUse"]): AgentView => ({
    engines: {
      opencode: absent,
      pi: absent,
      antigravity: absent,
      codex: absent,
      claude: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: absent.get,
        install: { state: "installed", version: "1" },
        signIn: { state: "idle" },
        identity: { signedIn: true, label: "sam@example.com" },
        ...(firstUse ? { firstUse } : {}),
      },
    },
    session: null,
  });
  let view = claude({ state: "downloading", doing: "Downloading Claude's SDK from npm" });
  const asked: AgentRequest[] = [];
  const store = {
    ...initial,
    models: async () => ({ ok: true as const, models: [] }),
    get: () => ({ ...initial.get(), view }),
    request: async (request: AgentRequest) => {
      asked.push(request);
      return { ok: true as const };
    },
  };
  const draw = () =>
    act(async () =>
      root.render(
        <AgentSettings agent={store} openExternal={() => {}} connectCommands={async () => []} />,
      ),
    );
  await draw();
  // Said in the row's status line, its whole width, in a stranger's words.
  const status = container.querySelector('[aria-label="Claude status"]');
  expect(status?.textContent).toContain("Getting Claude ready…");
  expect(status?.textContent).toContain("a one-time download");
  expect(container.textContent).not.toMatch(/SDK|npm/);
  view = claude({
    state: "failed",
    problem: {
      code: "ENGINE_START_FAILED",
      message: "There isn't enough disk space for Claude's download from registry.npmjs.org",
      guidance: "Free some disk space, then try again.",
    },
  });
  await draw();
  expect(container.textContent).toContain(
    "There isn't enough disk space for Claude's download from registry.npmjs.org",
  );
  const again = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Get Claude ready again"]',
  );
  if (!again) throw new Error("No Try again on Claude's failed download");
  expect(again.textContent).toBe("Try again");
  asked.length = 0;
  await act(async () => again.click());
  expect(asked).toEqual([{ type: "ready-engine", engine: "claude" }]);
  // That Try again found nobody signed in: the failure's words stay, and the
  // way on is Sign in, which then downloads at the person's next use.
  const failed = view.engines.claude;
  view = {
    ...view,
    engines: { ...view.engines, claude: { ...failed, identity: { signedIn: false } } },
  };
  await draw();
  expect(container.textContent).toContain(
    "There isn't enough disk space for Claude's download from registry.npmjs.org",
  );
  expect(container.querySelector('button[aria-label="Get Claude ready again"]')).toBeNull();
  const signIn = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Sign in to Claude"]',
  );
  if (!signIn) throw new Error("No Sign in after a retry found Claude signed out");
  asked.length = 0;
  await act(async () => signIn.click());
  expect(asked).toEqual([{ type: "sign-in", engine: "claude" }]);
});

test("Settings → Agent's Fallback model offers each downloaded engine's models, shows the person's pick, and saves a change in their preferences", async () => {
  const initial = agentStore(undefined);
  const view: AgentView = {
    engines: {
      opencode: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      pi: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      antigravity: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      claude: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "installed", version: "1" },
        signIn: { state: "idle" },
      },
      codex: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "installed", version: "1" },
        signIn: { state: "idle" },
      },
    },
    session: null,
  };
  const snapshot = { ...initial.get(), view };
  const store = {
    ...initial,
    get: () => snapshot,
    request: async () => ({ ok: true as const }),
    models: async (engine: import("../src/agent/engines.ts").EngineId) => ({
      ok: true as const,
      models:
        engine === "codex"
          ? [
              { value: "gpt-a", name: "GPT A" },
              { value: "gpt-b", name: "GPT B" },
            ]
          : [{ value: "opus", name: "Opus" }],
    }),
  };
  const { state, applied } = settingsWith({ fallback: { engine: "codex", model: "gpt-b" } });
  await act(async () =>
    root.render(
      <SettingsStateContext.Provider value={state}>
        <AgentSettings agent={store} openExternal={() => {}} connectCommands={async () => []} />
      </SettingsStateContext.Provider>,
    ),
  );
  await openAdvanced();
  // The person's pick, among each downloaded engine's models.
  expect(menuButton("Fallback model").textContent).toBe("GPT B");
  expect(await offered("Fallback model")).toEqual([
    "Wait for the reset",
    "Opus · Claude",
    "GPT A · Codex",
    "GPT B · Codex",
  ]);
  await choose("Fallback model", "Opus · Claude");
  await choose("Fallback model", "Wait for the reset");
  // Waiting for the reset is the default: the key goes.
  expect(applied).toEqual([{ fallback: { engine: "claude", model: "opus" } }, {}]);
});

test("models read once a conversation on their engine starts are a plain line in the fallback's row, with nothing to try again", async () => {
  const initial = agentStore(undefined);
  const absent = {
    program: { by: "none" as const },
    get: {
      by: "installer" as const,
      command: "curl -fsSL https://example.invalid/install.sh | bash",
    },
    install: { state: "absent" as const },
    signIn: { state: "idle" as const },
  };
  const line = "Claude's choices appear once a conversation on it starts.";
  const view: AgentView = {
    engines: {
      opencode: absent,
      pi: absent,
      antigravity: absent,
      codex: absent,
      claude: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: absent.get,
        install: { state: "installed", version: "1" },
        signIn: { state: "idle" },
        firstUse: { state: "needed" },
      },
    },
    session: null,
  };
  let reads = 0;
  const store = {
    ...initial,
    get: () => ({ ...initial.get(), view }),
    request: async () => ({ ok: true as const }),
    models: async () => {
      reads += 1;
      return {
        ok: false as const,
        problem: { code: "ENGINE_OPTIONS_UNTIL_USED", message: line },
      };
    },
  };
  await act(async () =>
    root.render(
      <SettingsStateContext.Provider value={settingsWith().state}>
        <AgentSettings agent={store} openExternal={() => {}} connectCommands={async () => []} />
      </SettingsStateContext.Provider>,
    ),
  );
  await openAdvanced();
  expect(alerts()).toEqual([]);
  // The fallback's own row says it, as a note: the engine's row says its own.
  const notes = [...container.querySelectorAll(".settings-row-note")].map(
    (note) => note.textContent,
  );
  expect(notes).toEqual([line]);
  expect(
    [...container.querySelectorAll("button")].filter(
      (button) => button.textContent === "Try again",
    ),
  ).toEqual([]);
  // Read once, as it is shown: nothing reads it again in a loop.
  const once = reads;
  await act(async () => {});
  await act(async () => {});
  expect(reads).toBe(once);
});

test("the usage-limit fallback says why an engine's models couldn't be read, reads them again on Try again, and again once the engine is signed in", async () => {
  const asked: AgentRequest[] = [];
  const initial = agentStore(undefined);
  const view = (signIn: AgentView["engines"]["codex"]["signIn"]): AgentView => ({
    engines: {
      opencode: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      pi: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      antigravity: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      claude: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      codex: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "installed", version: "1" },
        signIn,
      },
    },
    session: null,
  });
  let snapshot = { ...initial.get(), view: view({ state: "idle" }) };
  let signedIn = false;
  const store = {
    ...initial,
    get: () => snapshot,
    request: async (request: AgentRequest) => {
      asked.push(request);
      return { ok: true as const };
    },
    models: async () =>
      signedIn
        ? { ok: true as const, models: [{ value: "gpt-a", name: "GPT A" }] }
        : {
            ok: false as const,
            problem: {
              code: "ENGINE_OPTIONS_FAILED",
              message: "Codex's choices couldn't be read.",
              guidance: "Try again after 15:40.",
            },
          },
  };
  const render = () =>
    act(async () =>
      root.render(
        <SettingsStateContext.Provider value={settingsWith().state}>
          <AgentSettings agent={store} openExternal={() => {}} connectCommands={async () => []} />
        </SettingsStateContext.Provider>,
      ),
    );
  await render();
  await openAdvanced();
  expect(alerts()).toEqual([expect.stringContaining("Codex's choices couldn't be read.")]);
  const tryAgain = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  );
  if (!tryAgain) throw new Error("No Try again");
  // Still failing, as an engine read again before its wait is over: the
  // failure stays, with Try again.
  await act(async () => tryAgain.click());
  expect(alerts()).toEqual([expect.stringContaining("Codex's choices couldn't be read.")]);
  expect(container.textContent).toContain("Try again");
  // Signed in, it reads them again by itself.
  snapshot = { ...snapshot, view: view({ state: "running", acceptsCode: false }) };
  await render();
  signedIn = true;
  snapshot = { ...snapshot, view: view({ state: "idle" }) };
  await render();
  expect(alerts()).toEqual([]);
  expect(await offered("Fallback model")).toEqual(["Wait for the reset", "GPT A · Codex"]);
  // A sign-in outside Matter changes only the identity: no running sign-in or
  // discovery frame need have reached this page.
  for (const present of [false, true]) {
    signedIn = present;
    const current = view({ state: "idle" });
    snapshot = {
      ...snapshot,
      view: {
        ...current,
        engines: {
          ...current.engines,
          codex: { ...current.engines.codex, identity: { signedIn: present } },
        },
      },
    };
    await render();
    if (present)
      expect(await offered("Fallback model")).toEqual(["Wait for the reset", "GPT A · Codex"]);
    else expect(alerts()).toEqual([expect.stringContaining("Codex's choices couldn't be read.")]);
  }
});

test("a Try again that answers after a newer read of the fallback's models leaves the newer answer shown", async () => {
  const initial = agentStore(undefined);
  const view = (signIn: AgentView["engines"]["codex"]["signIn"]): AgentView => ({
    engines: {
      opencode: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      pi: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      antigravity: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      claude: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "absent" },
        signIn: { state: "idle" },
      },
      codex: {
        program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
        get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
        install: { state: "installed", version: "1" },
        signIn,
      },
    },
    session: null,
  });
  const failed = {
    ok: false as const,
    problem: { code: "ENGINE_OPTIONS_FAILED", message: "Codex's choices couldn't be read." },
  };
  const read = { ok: true as const, models: [{ value: "gpt-a", name: "GPT A" }] };
  // Each read answers when the test says, in any order.
  const answers: ((reply: typeof failed | typeof read) => void)[] = [];
  let snapshot = { ...initial.get(), view: view({ state: "idle" }) };
  const store = {
    ...initial,
    get: () => snapshot,
    models: () => new Promise<typeof failed | typeof read>((resolve) => void answers.push(resolve)),
  };
  const render = () =>
    act(async () =>
      root.render(
        <SettingsStateContext.Provider value={settingsWith().state}>
          <AgentSettings agent={store} openExternal={() => {}} connectCommands={async () => []} />
        </SettingsStateContext.Provider>,
      ),
    );
  await render();
  await openAdvanced();
  await act(async () => answers.shift()?.(failed));
  const tryAgain = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  );
  await act(async () => tryAgain?.click());
  const retried = answers.shift();
  // Signed in meanwhile: a newer read answers first.
  snapshot = { ...snapshot, view: view({ state: "running", acceptsCode: false }) };
  await render();
  snapshot = { ...snapshot, view: view({ state: "idle" }) };
  await render();
  for (const answer of answers.splice(0)) await act(async () => answer(read));
  await act(async () => retried?.(failed));
  expect(alerts()).toEqual([]);
  expect(await offered("Fallback model")).toEqual(["Wait for the reset", "GPT A · Codex"]);
});

/** A model menu's button, by its label. */
const menuButton = (label: string) => {
  const found = container.querySelector<HTMLButtonElement>(
    `button[aria-haspopup="listbox"][aria-label="${label}"]`,
  );
  if (!found) throw new Error(`No ${label}`);
  return found;
};
/** What an option reads, its lines joined: a model's name, then its engine. */
const optionWords = (option: Element) =>
  [...option.children]
    .filter((line) => line.getAttribute("aria-hidden") !== "true")
    .map((line) => line.textContent)
    .join(" · ");
/** The options the menu named `label` offers, as they read; it closes again. */
async function offered(label: string): Promise<string[]> {
  await act(async () => menuButton(label).click());
  const words = [...container.querySelectorAll('[role="option"]')].map(optionWords);
  await act(async () => menuButton(label).click());
  return words;
}
/** Picks the option reading `words` in the menu named `label`. */
async function choose(label: string, words: string) {
  await act(async () => menuButton(label).click());
  const option = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (each) => optionWords(each) === words,
  );
  if (!option) throw new Error(`No option ${words}`);
  await act(async () => option.click());
}

test("Quick answers offers signed-in models, saves the exact choice and an optional fallback", async () => {
  const copy = { by: "person" as const, version: "1", path: "/usr/local/bin/agent" };
  const get = {
    by: "installer" as const,
    command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
  };
  const absent = {
    program: copy,
    get,
    install: { state: "absent" as const },
    signIn: { state: "idle" as const },
  };
  const installed = {
    program: copy,
    get,
    install: { state: "installed" as const, version: "1" },
    signIn: { state: "idle" as const },
    identity: { signedIn: true },
  };
  const agent = {
    request: async () => undefined,
    act: async () => undefined,
    choose: async () => ({ picked: "applied" as const }),
    view: {
      session: null,
      engines: {
        claude: { ...installed, identity: { signedIn: false } },
        codex: installed,
        pi: installed,
        opencode: absent,
        antigravity: absent,
      },
    },
  };
  const models = {
    codex: { state: "ready" as const, models: [{ value: "gpt-small", name: "Small" }] },
    claude: { state: "ready" as const, models: [{ value: "haiku", name: "Haiku" }] },
    pi: { state: "ready" as const, models: [{ value: "provider/model", name: "Fast" }] },
  };
  const settings = settingsWith();
  const render = () =>
    act(async () =>
      root.render(
        <SettingsStateContext.Provider value={settings.state}>
          <QuickAnswers agent={agent} models={models} installed={["claude", "codex", "pi"]} />
        </SettingsStateContext.Provider>,
      ),
    );
  await render();
  // Each model by its name, its engine under it: Matter's menu, which fits a narrow window.
  // Automatic says what it runs, under its name.
  expect(await offered("Quick answers")).toEqual([
    "Automatic · Claude's Haiku, or the Codex, OpenCode, Pi or Antigravity default at its lowest effort.",
    "Small · Codex",
    "Fast · Pi",
  ]);
  await choose("Quick answers", "Small · Codex");
  expect(settings.applied.at(-1)).toEqual({
    quickAnswers: { engine: "codex", model: "gpt-small" },
  });
  settings.state.values.agents = settings.applied.at(-1);
  await render();
  expect(menuButton("Quick answers").textContent).toBe("Small");
  await choose("Quick answers fallback", "Fast · Pi");
  expect(settings.applied.at(-1)).toEqual({
    quickAnswers: {
      engine: "codex",
      model: "gpt-small",
      fallback: { engine: "pi", model: "provider/model" },
    },
  });
});

/** The command the person's Pi signs in with, as the agent reports it. */
const PI_COMMAND = {
  language: "sh" as const,
  code: "'/Users/sam/.local/share/pi tools/bin/pi'",
};

/** Settings → Agent on an agent reporting `view`, in a page whose host runs
 * shell code where `runShell` is given; what it opened outside Matter. */
async function page(view: AgentView, runShell?: ConversationHost["runShell"]) {
  const agent = fakeAgent(view);
  const opened: string[] = [];
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider
        value={runShell ? ({ runShell } as unknown as ConversationHost) : null}
      >
        <AgentSettings
          agent={agent.store}
          openExternal={(url) => void opened.push(url)}
          connectCommands={async () => []}
        />
      </ConversationHostContext.Provider>,
    ),
  );
  return { ...agent, opened };
}
/** Text as named, leaving out the marks hidden from assistive technology. */
function accessibleText(node: Node | null): string {
  if (!node || (node instanceof Element && node.getAttribute("aria-hidden") === "true")) return "";
  return node.nodeType === Node.TEXT_NODE
    ? (node.textContent ?? "")
    : [...node.childNodes].map(accessibleText).join("");
}
/** A setting's row, by its name. */
function row(name: string) {
  const found = [...container.querySelectorAll("fieldset[aria-labelledby]")].find(
    (each) =>
      accessibleText(document.getElementById(each.getAttribute("aria-labelledby") ?? "")) === name,
  );
  if (!found) throw new Error(`No row ${name}`);
  return found;
}
/** A row's words beside its name, and its buttons by what they read. */
const says = (name: string) => row(name).textContent?.slice(name.length);
const buttonsIn = (name: string) =>
  [...row(name).querySelectorAll("button")].map((each) => each.textContent?.trim());
const press = (within: Element, name: string) =>
  act(async () =>
    [...within.querySelectorAll<HTMLElement>("button, [role=menuitem], [role=menuitemradio]")]
      .find((each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name)
      ?.click(),
  );

test("signed out of Pi, its small Copy command gives exactly the program Matter found", async () => {
  const view = viewOf({
    engines: {
      claude: { ...INSTALLED, identity: { signedIn: true } },
      codex: { ...INSTALLED, identity: { signedIn: true } },
      opencode: { ...INSTALLED, identity: { signedIn: true } },
      pi: { ...INSTALLED, identity: { signedIn: false }, signInCommand: PI_COMMAND },
      antigravity: { ...INSTALLED, identity: { signedIn: false }, signInCommand: PI_COMMAND },
    },
  });
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  await page(view);
  await press(row("Pi"), "Copy the command that opens Pi");
  expect(copied).toEqual([PI_COMMAND.code]);
  expect(says("Pi")).toContain("Run Pi, then type /login and choose a provider.");
  const ran: string[] = [];
  await page(view, async (code) => void ran.push(code));
  await press(row("Pi"), "Run");
  expect(ran).toEqual([PI_COMMAND.code]);
});

test("a signed-out Pi on this computer shows its step, checks on entry and on Check again, then becomes ready", async () => {
  const view = viewOf({
    engines: { ...viewOf().engines, pi: { ...INSTALLED, signInCommand: PI_COMMAND } },
  });
  const agent = await page(view);
  expect(agent.asked).toContainEqual({ type: "discover-options", engine: "pi" });
  await agent.show({
    ...view,
    engines: { ...view.engines, pi: { ...view.engines.pi, identity: { signedIn: false } } },
  });
  expect(says("Pi")).toContain("Run Pi, then type /login and choose a provider.");
  expect(says("Pi")).not.toMatch(/On this computer|couldn't be read|Try again in/);
  const check = row("Pi").querySelector<HTMLButtonElement>('button[aria-label="Check Pi again"]');
  expect(check?.textContent).toBe("Check again");
  let finish = (_: { ok: true }) => {};
  agent.answers(
    () =>
      new Promise<{ ok: true }>((resolve) => {
        finish = resolve;
      }),
  );
  const before = agent.asked.length;
  await press(row("Pi"), "Check Pi again");
  expect(check?.disabled).toBe(true);
  expect(row("Pi").querySelector('[role="status"][aria-label="Checking Pi"]')).not.toBeNull();
  await act(async () => finish({ ok: true }));
  expect(check?.disabled).toBe(false);
  expect(agent.asked.slice(before)).toEqual([{ type: "discover-options", engine: "pi" }]);
  await agent.show({
    ...view,
    engines: { ...view.engines, pi: { ...view.engines.pi, identity: { signedIn: true } } },
  });
  expect(says("Pi")).toMatch(/1 · \/usr\/local\/bin\/agentReady$/);
  expect(buttonsIn("Pi")).toEqual([]);
});

test("each engine says where it stands, with the one thing to do", async () => {
  const { asked } = await page(
    viewOf({
      engines: {
        claude: { ...INSTALLED, identity: { signedIn: true, label: "sam@example.com" } },
        codex: {
          ...ABSENT,
          get: {
            by: "installer",
            command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
          },
        },
        opencode: { ...INSTALLED, identity: { signedIn: true } },
        pi: { ...INSTALLED, identity: { signedIn: false }, signInCommand: PI_COMMAND },
        antigravity: { ...INSTALLED, identity: { signedIn: false }, signInCommand: PI_COMMAND },
      },
    }),
  );
  expect(says("Claude")).toContain("sam@example.com");
  // Not on this computer: Install, and what it does under it.
  expect(says("Codex")).toBe("With a ChatGPT accountNot on this computerInstall");
  // Nobody is signed in to OpenCode, and it runs: ready, never signed in.
  expect(says("OpenCode")).toContain("Ready");
  // Pi's account is Pi's own: Matter shows the command that opens their Pi,
  // by its full path, and what to do there.
  expect(says("Pi")).toContain("Run Pi, then type /login and choose a provider.");
  expect(
    [...row("Pi").querySelectorAll("button")].map(
      (each) => each.getAttribute("aria-label") ?? each.textContent?.trim(),
    ),
  ).toEqual(["Copy the command that opens Pi", "Check Pi again"]);
  // Each row's button is named for its engine, though it reads the same as the next row's.
  expect(row("Codex").querySelector("button")?.getAttribute("aria-label")).toBe("Install Codex");
  await press(row("Codex"), "Install Codex");
  expect(asked.at(-1)).toEqual({ type: "install", engine: "codex" });
});

test("an engine's own installer: Install says it runs it, Installing shows its last line where the program's is with Cancel, and a failure its last line, a copy of the command and Try again", async () => {
  const command = "curl -fsSL https://claude.ai/install.sh | bash";
  const claude = (install: EngineView["install"]): EngineView => ({
    ...ABSENT,
    get: { by: "installer", command },
    install,
  });
  const { asked, show } = await page(
    viewOf({ engines: { ...viewOf().engines, claude: claude({ state: "absent" }) } }),
  );
  expect(says("Claude")).toBe("With a Claude accountNot on this computerInstall");
  // What Install does is its description, and its tooltip.
  expect(
    row("Claude")
      .querySelector('button[aria-label="Install Claude"]')
      ?.getAttribute("aria-description"),
  ).toBe("Runs Claude's own installer");
  await press(row("Claude"), "Install Claude");
  expect(asked.at(-1)).toEqual({ type: "install", engine: "claude" });
  await show(
    viewOf({
      engines: {
        ...viewOf().engines,
        claude: claude({ state: "installing", line: "Setting up Claude Code..." }),
      },
    }),
  );
  // Its last line is where the program's is; Cancel is where Install was.
  expect(says("Claude")).toBe("With a Claude accountSetting up Claude Code...Cancel");
  await press(row("Claude"), "Cancel installing Claude");
  expect(asked.at(-1)).toEqual({ type: "cancel-install", engine: "claude" });
  await show(
    viewOf({
      engines: {
        ...viewOf().engines,
        claude: claude({
          state: "failed",
          problem: { code: "ENGINE_INSTALL_FAILED", message: "curl: (6) Could not resolve host" },
        }),
      },
    }),
  );
  // What it last said, where its program's line is, with no command line on the row:
  // Copy command gives it, and Try again is where Install was.
  expect(says("Claude")).toBe("With a Claude accountcurl: (6) Could not resolve hostTry again");
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  await press(row("Claude"), "Copy the command that installs Claude");
  expect(copied).toEqual([command]);
  await press(row("Claude"), "Try Claude again");
  expect(asked.at(-1)).toEqual({ type: "install", engine: "claude" });
});

test("a Claude start that failed for its download offers Try again and no Sign in: signing in wouldn't help it", async () => {
  const base = viewOf();
  const problem = {
    code: "ENGINE_START_FAILED",
    message: "Claude needs one download, and Matter couldn't connect to registry.npmjs.org",
    guidance: "Check your connection, then try again.",
  };
  await page(
    viewOf({
      engines: {
        ...base.engines,
        claude: {
          ...INSTALLED,
          identity: { signedIn: true, label: "person@example.com" },
          firstUse: { state: "failed", problem },
        },
      },
      session: sessionOn("claude", {
        connection: { state: "failed", problem },
        auth: { state: "unknown" },
      }),
    }),
  );
  expect(says("Claude")).toContain("Matter couldn't connect to registry.npmjs.org");
  expect(buttonsIn("Claude")).toContain("Try again");
  expect(buttonsIn("Claude")).not.toContain("Sign in");
});

test("a refused Claude start offers both Try again and Sign in so an expired login can recover in Matter", async () => {
  const base = viewOf();
  const { asked } = await page(
    viewOf({
      engines: {
        ...base.engines,
        claude: {
          ...INSTALLED,
          identity: { signedIn: true, label: "person@example.com" },
        },
      },
      session: sessionOn("claude", {
        connection: {
          state: "failed",
          problem: {
            code: "ENGINE_REFUSED",
            message: "Login expired · Please run /login",
            guidance: "Try again, or sign in to Claude.",
          },
        },
        auth: { state: "unknown" },
      }),
    }),
  );
  expect(says("Claude")).toContain("Login expired · Please run /login");
  expect(buttonsIn("Claude")).toContain("Sign in");
  expect(buttonsIn("Claude")).toContain("Try again");
  await press(row("Claude"), "Sign in to Claude");
  expect(asked.at(-1)).toEqual({ type: "sign-in", engine: "claude" });
  // Try again is the person's use: a start that failed for a download tries it again.
  await press(row("Claude"), "Try Claude again");
  expect(asked.at(-1)).toEqual({ type: "try-again" });

  // A too-old Claude failure offers no Sign in action.
  await page(
    viewOf({
      engines: {
        ...base.engines,
        claude: {
          ...INSTALLED,
          identity: { signedIn: true, label: "person@example.com" },
        },
      },
      session: sessionOn("claude", {
        connection: {
          state: "failed",
          problem: {
            code: "ENGINE_TOO_OLD",
            message: "It looks like your version of Claude Code (2.0.0) needs an update.",
            guidance: "Update Claude Code in Settings → Agent, or the way you installed it.",
          },
        },
        auth: { state: "unknown" },
      }),
    }),
  );
  expect(says("Claude")).toContain(
    "It looks like your version of Claude Code (2.0.0) needs an update.",
  );
  expect(buttonsIn("Claude")).not.toContain("Sign in");
  expect(buttonsIn("Claude")).toContain("Try again");
});

test("Pi not on this computer shows its own command to run, and Check again looks anew", async () => {
  const command = "curl -fsSL https://pi.dev/install.sh | sh";
  const { asked } = await page(
    viewOf({ engines: { ...viewOf().engines, pi: { ...ABSENT, get: { by: "hand", command } } } }),
  );
  expect(says("Pi")).toContain("Install Pi in a terminal");
  expect(buttonsIn("Pi")).toContain("Copy command");
  expect(buttonsIn("Pi")).not.toContain("Install");
  await press(row("Pi"), "Check Pi again");
  expect(asked.at(-1)).toEqual({ type: "look-again", engine: "pi" });
});

test("where its choices couldn't be read, that is where an engine stands: no Ready above it", async () => {
  const problem = { code: "ENGINE_UNREADABLE", message: "OpenCode's choices couldn't be read" };
  const { asked } = await page(
    viewOf({
      engines: {
        ...viewOf().engines,
        opencode: {
          ...INSTALLED,
          identity: { signedIn: true },
          optionsDiscovery: { state: "failed", problem },
        },
      },
    }),
  );
  expect(says("OpenCode")).not.toContain("Ready");
  expect(row("OpenCode").querySelector('[role="alert"]')?.textContent).toBe(problem.message);
  await press(row("OpenCode"), "Read OpenCode's choices again");
  expect(asked.at(-1)).toEqual({ type: "discover-options", engine: "opencode" });
});

test("an unknown identity offers no sign-in, and a signed-out identity asks for it", async () => {
  const { asked, show } = await page(
    viewOf({ engines: { ...viewOf().engines, codex: INSTALLED } }),
  );
  expect(says("Codex")).toContain("On this computer");
  expect(buttonsIn("Codex")).toEqual([]);
  await show(
    viewOf({
      engines: { ...viewOf().engines, codex: { ...INSTALLED, identity: { signedIn: false } } },
    }),
  );
  expect(buttonsIn("Codex")).toEqual(["Sign in"]);
  await press(row("Codex"), "Sign in to Codex");
  expect(asked.at(-1)).toEqual({ type: "sign-in", engine: "codex" });
});

test("an engine that signs in in its own program is told where, and offered no button that does nothing", async () => {
  // OpenCode takes no key from Matter: signed out, it reads its own sign-in.
  await page(
    viewOf({
      engines: { ...viewOf().engines, opencode: INSTALLED },
      session: sessionOn("opencode", {
        connection: { state: "needsSignIn" },
        auth: { state: "signedOut" },
      }),
    }),
  );
  expect(says("OpenCode")).toContain("Sign in to a provider in OpenCode first.");
  expect(buttonsIn("OpenCode")).toEqual(["Check again"]);
});

test("Antigravity's sheet says why a pasted address isn't its page's, keeps it, and sends only its code", async () => {
  // agy's link as it printed it, its secrets cut (`fixtures/antigravity/login.txt`).
  const link =
    "https://accounts.google.com/o/oauth2/auth?client_id=scrubbed-client_id&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=scrubbed-state";
  const { asked } = await page(
    viewOf({
      engines: {
        ...viewOf().engines,
        antigravity: { ...INSTALLED, signIn: { state: "running", url: link, acceptsCode: true } },
      },
    }),
  );
  await press(row("Antigravity"), "Finish sign-in");
  const dialog = document.querySelector('[role="dialog"][aria-label="Sign in to Antigravity"]');
  if (!dialog) throw new Error("No sign-in dialog");
  const field = () =>
    dialog.querySelector<HTMLInputElement>('input[aria-label="Code from the sign-in page"]');
  const paste = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        field(),
        text,
      );
      field()?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const alerts = () => [...dialog.querySelectorAll('[role="alert"]')].map((a) => a.textContent);
  await paste("https://example.com/landed?code=abc&state=scrubbed-state");
  await press(dialog, "Send code");
  expect(asked.some((each) => each.type === "sign-in-code")).toBe(false);
  expect(alerts().join(" ")).toContain("That isn't the code from the sign-in page.");
  expect(field()?.value).toBe("https://example.com/landed?code=abc&state=scrubbed-state");
  await paste("4/0AbCd");
  await press(dialog, "Send code");
  expect(asked.at(-1)).toEqual({ type: "sign-in-code", engine: "antigravity", code: "4/0AbCd" });
});

test("a sign-in under way and a failed install are finished in the engine's row", async () => {
  const { asked, opened, show } = await page(
    viewOf({
      engines: {
        ...viewOf().engines,
        claude: {
          ...INSTALLED,
          signIn: { state: "running", url: "https://claude.com/sign-in", acceptsCode: true },
        },
      },
    }),
  );
  await press(row("Claude"), "Finish sign-in");
  const dialog = document.querySelector('[role="dialog"][aria-label="Sign in to Claude"]');
  if (!dialog) throw new Error("No sign-in dialog");
  await press(dialog, "Open sign-in page");
  expect(opened).toEqual(["https://claude.com/sign-in"]);
  expect(dialog.querySelector('input[aria-label="Code from the sign-in page"]')).not.toBeNull();
  await press(dialog, "Cancel");
  expect(asked.at(-1)).toEqual({ type: "cancel-sign-in", engine: "claude" });
  await show(
    viewOf({
      engines: {
        ...viewOf().engines,
        claude: {
          ...ABSENT,
          get: {
            by: "installer",
            command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
          },
          install: {
            state: "failed",
            problem: { code: "X", message: "The download stopped.", guidance: "Retry." },
          },
        },
      },
    }),
  );
  expect(says("Claude")).toBe("With a Claude accountThe download stopped. Retry.Try again");
  await press(row("Claude"), "Try Claude again");
  expect(asked.at(-1)).toEqual({ type: "install", engine: "claude" });
});

test("Settings asks each installed row once, and leaving a signed-in engine keeps its account", async () => {
  const view = viewOf({
    engines: {
      ...viewOf().engines,
      claude: { ...INSTALLED, identity: { signedIn: true, label: "Claude account" } },
      codex: { ...INSTALLED, identity: { signedIn: true, label: "Codex account" } },
    },
    session: sessionOn("claude", { auth: { state: "signedIn", label: "Claude account" } }),
  });
  const agent = await page(view);
  expect(agent.asked.filter((r) => r.type === "discover-options")).toEqual([
    { type: "discover-options", engine: "claude" },
    { type: "discover-options", engine: "codex" },
  ]);
  expect(says("Claude")).toMatch(/1 · \/usr\/local\/bin\/agentClaude account$/);
  await agent.show({
    ...view,
    session: sessionOn("codex", { auth: { state: "signedIn", label: "Codex account" } }),
  });
  expect(says("Claude")).toMatch(/1 · \/usr\/local\/bin\/agentClaude account$/);
  expect(buttonsIn("Claude")).toEqual([]);
  expect(agent.asked.filter((r) => r.type === "discover-options")).toHaveLength(2);
});

test("each engine's row says which program runs it under its account, and of the person's own what they should know", async () => {
  await page(
    viewOf({
      engines: {
        ...viewOf().engines,
        claude: {
          ...INSTALLED,
          program: { by: "person", version: "2.1.331", path: "~/.local/bin/claude" },
        },
        codex: {
          ...INSTALLED,
          program: {
            by: "person",
            version: "0.150.0",
            path: "~/.local/bin/codex",
            older: {
              line: "Codex 0.150.0 is older than this Matter was tried with (0.167.0)",
              update: false,
            },
          },
        },
        pi: {
          ...ABSENT,
          program: {
            by: "none",
            passed: { path: "~/.local/share/mise/shims/pi", line: "mise ERROR No version is set" },
          },
        },
        antigravity: {
          ...ABSENT,
          program: {
            by: "none",
            passed: { path: "~/.local/share/mise/shims/pi", line: "mise ERROR No version is set" },
          },
        },
      },
    }),
  );
  // Its account, then its program, each a line of their own at the row's start.
  const lines = (name: string) =>
    [...row(name).querySelectorAll(".matter-setting-description > *")].map(
      (each) => each.textContent,
    );
  expect(lines("Claude")).toEqual(["With a Claude account", "2.1.331 · ~/.local/bin/claude"]);
  expect(row("Claude").querySelector(".settings-engine-program")?.getAttribute("title")).toBe(
    "2.1.331 · ~/.local/bin/claude",
  );
  expect(says("Claude")).not.toContain("older");
  expect(
    row("Codex").querySelector('[aria-label="Codex status"]')?.getAttribute("title"),
  ).toContain("Codex 0.150.0 is older than this Matter was tried with (0.167.0)");
  // A program of theirs that doesn't start: what it said, and Check again; no fallback.
  expect(says("Pi")).toContain(
    "pi at ~/.local/share/mise/shims/pi didn't start: mise ERROR No version is set",
  );
  expect(buttonsIn("Pi")).toEqual(["Check again"]);
});

test("Matter couldn't read the terminal's PATH: the page says so once, and Check again looks again for each engine it didn't find", async () => {
  const unread = { ...ABSENT, program: { by: "none" as const, unread: true as const } };
  const { asked } = await page(
    viewOf({
      engines: {
        ...viewOf().engines,
        claude: unread,
        pi: { ...unread, get: { by: "hand", command: "x" } },
      },
    }),
  );
  const notes = [...container.querySelectorAll('[role="note"]')].filter((each) =>
    each.textContent?.includes("PATH"),
  );
  expect(notes.map((each) => each.querySelector("p")?.textContent)).toEqual([
    "Matter couldn't read your terminal's PATH, so an agent may be installed where it didn't look.",
  ]);
  expect(buttonsIn("Claude")).toEqual(["Install"]);
  await act(async () => notes[0]?.querySelector("button")?.click());
  expect(asked.slice(-2)).toEqual([
    { type: "look-again", engine: "claude" },
    { type: "look-again", engine: "pi" },
  ]);
});

/** One of the person's own, older than this Matter was tried with: where its
 * installer puts it (`update`) or anywhere else. */
const olderAt = (title: string, version: string, update: boolean) =>
  ({
    by: "person",
    version,
    path: "~/.local/bin/x",
    older: { line: `${title} ${version} is older than this Matter was tried with`, update },
  }) as const;

test("an older program where its installer puts it offers Update, which asks for its update; one elsewhere, and Pi, say how instead", async () => {
  const { asked } = await page(
    viewOf({
      engines: {
        claude: {
          ...INSTALLED,
          identity: { signedIn: true },
          program: olderAt("Claude", "2.1.0", true),
        },
        codex: { ...INSTALLED, program: olderAt("Codex", "0.150.0", false) },
        opencode: { ...INSTALLED, program: { by: "person", version: "2.3.0", path: "~/x" } },
        pi: { ...INSTALLED, program: olderAt("Pi", "1.0.0", false) },
        antigravity: { ...INSTALLED, program: olderAt("Pi", "1.0.0", false) },
      },
    }),
  );
  expect(buttonsIn("Claude")).toEqual(["Update"]);
  expect(says("Claude")).not.toContain("Update it the way you installed it");
  await press(row("Claude"), "Update Claude");
  // It names the program the row showed: Matter updates that one, or none.
  expect(asked.filter((each) => each.type === "update-engine")).toEqual([
    {
      type: "update-engine",
      engine: "claude",
      program: { path: "~/.local/bin/x", version: "2.1.0" },
    },
  ]);
  for (const name of ["Codex", "Pi"]) {
    expect(buttonsIn(name)).not.toContain("Update");
    expect(says(name)).toContain("older than Matter was tried with");
    expect(row(name).querySelector('[role="status"]')?.getAttribute("title")).toContain(
      "Update it the way you installed it",
    );
  }
  // Not older: nothing of updating.
  expect(buttonsIn("OpenCode")).not.toContain("Update");
  expect(says("OpenCode")).not.toContain("Update it");
});

test("while its update runs a row says so with its last line and offers only Cancel; failed, it says its last line and how instead", async () => {
  const { asked } = await page(
    viewOf({
      engines: {
        claude: {
          ...INSTALLED,
          identity: { signedIn: false },
          signIn: {
            state: "failed",
            problem: { code: "SIGN_IN_FAILED", message: "Sign-in didn't finish" },
          },
          program: olderAt("Claude", "2.1.0", true),
          update: { state: "running", line: "Downloading 2.1.400" },
        },
        codex: {
          ...INSTALLED,
          program: olderAt("Codex", "0.150.0", true),
          update: { state: "failed", line: "Error: permission denied" },
        },
        opencode: {
          ...INSTALLED,
          program: olderAt("OpenCode", "2.2.0", true),
          signIn: { state: "running", acceptsCode: false },
        },
        pi: ABSENT,
        antigravity: ABSENT,
      },
    }),
  );
  // In the older line's place, which keeps its room unseen and unread.
  expect(accessibleText(row("Claude"))).toContain("Updating Claude… Downloading 2.1.400");
  expect(accessibleText(row("Claude"))).not.toContain("is older than");
  // Signed out, or its sign-in failed: its Sign in and Try again wait for the update.
  expect(buttonsIn("Claude")).toEqual(["Cancel"]);
  await press(row("Claude"), "Cancel Claude's update");
  expect(asked.filter((each) => each.type === "cancel-update")).toEqual([
    { type: "cancel-update", engine: "claude" },
  ]);
  expect(buttonsIn("Codex")).not.toContain("Update");
  expect(says("Codex")).toContain("Error: permission denied");
  expect(says("Codex")).toContain("Update it the way you installed it");
  expect(says("Codex")).not.toContain("Ready");
  // Not while its sign-in runs.
  expect(buttonsIn("OpenCode")).not.toContain("Update");
});

test("a failed update keeps sign-in and manual update advice for a signed-out older Claude", async () => {
  const claude: EngineView = {
    ...INSTALLED,
    identity: { signedIn: false },
    program: olderAt("Claude", "2.1.0", true),
  };
  const view = (update: EngineView["update"]) =>
    viewOf({
      engines: { ...viewOf().engines, claude: { ...claude, update } },
    });
  const { asked, show } = await page(view(undefined));
  expect(buttonsIn("Claude")).toEqual(["Update", "Sign in"]);
  await press(row("Claude"), "Update Claude");
  await show(view({ state: "running", line: "Downloading" }));
  expect(buttonsIn("Claude")).toEqual(["Cancel"]);
  await show(view({ state: "failed", line: "Couldn't reach claude.ai" }));
  expect.soft(buttonsIn("Claude")).toEqual(["Sign in", "Check again"]);
  expect.soft(says("Claude")).toContain("Update it the way you installed it.");
  expect.soft(says("Claude")).toContain("Couldn't reach claude.ai");
  await press(row("Claude"), "Check Claude again");
  await show(view({ state: "failed", line: "Couldn't reach claude.ai" }));
  await press(row("Claude"), "Sign in to Claude");
  expect(asked.at(-1)).toEqual({ type: "sign-in", engine: "claude" });
});

test("Pi's terminal install uses the status line and small copy and check controls", async () => {
  const command = "curl -fsSL https://pi.dev/install.sh | sh";
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  await page(
    viewOf({ engines: { ...viewOf().engines, pi: { ...ABSENT, get: { by: "hand", command } } } }),
  );
  expect(row("Pi").querySelector('[role="status"]')?.textContent).toBe("Install Pi in a terminal");
  await press(row("Pi"), "Copy the command that installs Pi");
  expect(copied).toEqual([command]);
  expect(buttonsIn("Pi")).toEqual(["Copied", "Check again"]);
});

test("a PATH notice can be dismissed without leaving Settings or coming back on the next engine frame", async () => {
  const view = viewOf({
    engines: { ...viewOf().engines, claude: { ...ABSENT, program: { by: "none", unread: true } } },
  });
  const agent = await page(view);
  const note = container.querySelector('[role="note"]');
  expect(note?.textContent).toContain("PATH");
  await press(note ?? container, "Dismiss PATH notice");
  expect(container.querySelector('[role="note"]')).toBeNull();
  await agent.show({ ...view });
  expect(container.querySelector('[role="note"]')).toBeNull();
});
