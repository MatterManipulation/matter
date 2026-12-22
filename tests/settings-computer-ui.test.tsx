// @vitest-environment jsdom
// Settings at one of two computers a phone reaches: no page, sheet or form
// changes computer under the person. Each write reaches the computer it was
// made for, or nobody: never the other.
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as Effect from "effect/Effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import type { IntegrationsBridge } from "../src/contract/integrations.ts";
import { MatterWorkspace } from "../src/renderer/App.tsx";
import { backgroundCatalogue } from "../src/renderer/backgrounds.tsx";
import { deviceOf } from "../src/renderer/bridges.ts";
import { type Connection, connections, ownConnection } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import type { SettingsTarget } from "../src/renderer/SettingsView.tsx";
import { SettingsWindow } from "../src/renderer/SettingsWindow.tsx";
import { ConnectionContext } from "../src/renderer/shell/connection.tsx";
import { everyQuarkAtom } from "../src/renderer/shell/matter-state.ts";
import { changeOnboardingAtom } from "../src/renderer/shell/onboarding.ts";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import {
  openSettingsAtom,
  settingsChosenAtom,
  settingsTargetAtom,
} from "../src/renderer/shell/settings.ts";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { started } from "../src/renderer/window-area.ts";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { FIRST_OPEN, ONBOARDED } from "../src/sdk/onboarding.ts";
import type { Person } from "../src/sdk/person.ts";
import type { AgentPreferences } from "../src/sdk/preferences.ts";
import type { ScheduleDraft } from "../src/sdk/schedules.ts";
import { ComputerAwayContext } from "../src/ui/conversation/away.ts";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { WAIT_HELD_MS } from "../src/ui/shown-wait.ts";
import {
  agentBridge,
  desktopBridge,
  noBranching,
  noCopyBack,
  noTakeBack,
} from "./bridge-fixture.ts";
import { answering, computerNamed, pageStorage, scriptedPhone } from "./phone-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = computerNamed("studio", 1);
const MINI = computerNamed("mini", 2);

/** A board on a computer: the same quark ID on both, each its own installation. */
const board = (computer: string): QuarkDescriptor => ({
  manifest: {
    id: "board",
    title: `Board of ${computer}`,
    version: "1.0.0",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "A board.",
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    operations: [],
  },
  installation: `board-${computer}`,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: "/quarks/board" },
});

/** A computer the phone holds, and everything asked of it. */
function computer(reached: typeof STUDIO, person: string, agents: AgentPreferences = {}) {
  const asked = {
    person: [] as Person[],
    agents: [] as AgentPreferences[],
    restored: 0,
    schedules: [] as ScheduleDraft[],
  };
  const matter = desktopBridge({
    computer: { id: reached.id, name: reached.name, icon: "desktop" },
    state: async () => ({
      quarks: [board(reached.name)],
      permissions: { installations: {}, seeWindows: true },
      hostStatus: "ready",
    }),
    person: {
      snapshot: { name: person },
      save: async (next) => {
        asked.person.push(next);
        return next;
      },
    },
    agentPreferences: {
      snapshot: { ok: true, preferences: agents },
      save: async (next) => void asked.agents.push(next),
      restoreDefaults: async () => {
        asked.restored += 1;
        return { ok: true, preferences: {} };
      },
    },
  });
  const agent = {
    view: async () => null,
    subscribe: () => () => {},
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    ...noBranching,
    schedules: {
      snapshot: async () => ({ schedules: [] }),
      subscribe: () => () => {},
      add: async (_owner: unknown, draft: ScheduleDraft) => {
        asked.schedules.push(draft);
        return { ok: true };
      },
      update: async () => ({ ok: true }),
      remove: async () => ({ ok: true }),
      runNow: async () => ({ ok: true }),
      continueAt: async () => ({ ok: true }),
    },
  } as unknown as AgentBridge;
  const connection: Connection = {
    computer: matter.computer,
    matter,
    agent,
    base: `/computers/${reached.id}`,
    state: { kind: "live" },
  };
  return { connection, asked };
}

let container: HTMLDivElement;
let root: Root;
let registry: AtomRegistry.AtomRegistry;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  toast.dismiss();
  container.remove();
});

/** The page's registry, as the test drives it. */
function Registry() {
  registry = useContext(RegistryContext);
  return null;
}

/** A computer's parts drawn as Matter draws them (`ComputerScope`): its
 * connection, whether it is away, and its conversations' host carrying its agents. */
const scope = (connection: Connection, part: ReactNode) => (
  <ConnectionContext.Provider value={connection}>
    <ComputerAwayContext value={connection.state.kind === "away"}>
      <ConversationHostContext.Provider
        value={
          {
            connection: {
              agent: connection.agent,
              base: connection.base,
              confirmations: undefined,
            },
          } as ConversationHost
        }
      >
        {part}
      </ConversationHostContext.Provider>
    </ComputerAwayContext>
  </ConnectionContext.Provider>
);

/** Settings on a phone holding Studio and Mini, at Studio, on `target`. */
async function settingsAtStudio(target: SettingsTarget, agents: AgentPreferences = {}) {
  const studio = computer(STUDIO, "Ada", agents);
  const mini = computer(MINI, "Grace", agents);
  const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
  await act(async () =>
    root.render(
      <ShellAtoms
        device={phoneDevice(phone.bridge, pageStorage())}
        held={connections(null, [studio.connection, mini.connection])}
      >
        <Registry />
        <SettingsWindow
          scope={scope}
          shown
          appearance={DEFAULT_APPEARANCE}
          changeAppearance={() => {}}
          previewAppearance={() => {}}
          backgrounds={backgroundCatalogue([], {}, new Map(), () => {})}
          askToFix={() => {}}
          askMatter={() => {}}
          updating={{ applying: false, check: () => {}, review: () => {}, download: () => {} }}
          showConversation={() => {}}
        />
      </ShellAtoms>,
    ),
  );
  await act(async () => {
    // As the page does: every computer's state is read while it is held.
    registry.mount(everyQuarkAtom);
    registry.set(settingsChosenAtom, STUDIO.id);
    registry.set(settingsTargetAtom, target);
  });
  await act(async () => {});
  return { studio, mini };
}

/** Studio goes away: the phone keeps its connection, away, as its reach does
 * (K1); and back, over a connection that answers. */
const studioAway = (studio: { connection: Connection }, mini: { connection: Connection }) =>
  act(async () =>
    registry.set(
      connectionsAtom,
      connections(null, [{ ...studio.connection, state: { kind: "away" } }, mini.connection]),
    ),
  );
const studioBack = (studio: { connection: Connection }, mini: { connection: Connection }) =>
  act(async () =>
    registry.set(connectionsAtom, connections(null, [studio.connection, mini.connection])),
  );
const awayLine = () =>
  container.querySelector(".settings-head [data-away-status]:not([data-leaving])")?.textContent;
/** Past the two seconds a drop must last before its line shows. */
const twoSeconds = () => act(async () => void vi.advanceTimersByTime(2_000));

/** Studio goes to sleep: the phone holds Mini alone, Studio still on its roster. */
const studioSleeps = (mini: { connection: Connection }) =>
  act(async () => registry.set(connectionsAtom, connections(null, [mini.connection])));

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((each) => each.textContent?.trim() === name);
const press = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}: ${document.body.textContent}`);
    found.click();
  });
const type = (field: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(async () => {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const nameField = () =>
  container.querySelector<HTMLInputElement>('input[autocomplete="given-name"]');
/** Picks `name` in the computers' menu after the page's title. */
const choose = async (from: string, name: string) => {
  await act(async () =>
    container.querySelector<HTMLElement>(`[aria-label="Computer: ${from}"]`)?.click(),
  );
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find((each) => each.textContent?.startsWith(name))
      ?.click(),
  );
};

test("Integrations reuses completed tabs, drops pending reads and refreshes the selected account", async () => {
  const { studio, mini } = await settingsAtStudio({ page: "general" });
  const reads: { engine: string; signal: AbortSignal }[] = [];
  let account = "work";
  for (const { connection } of [studio, mini]) {
    const integrations: IntegrationsBridge = {
      icon: async () => null,
      list: async (engine, signal) => {
        reads.push({ engine, signal });
        if (
          (engine === "codex" && connection === studio.connection) ||
          engine === "codex-directory"
        )
          return new Promise((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
          );
        if (engine === "claude")
          return {
            accountEmail: `${account}@${connection.computer.name}.example`,
            items: [
              { id: "needs", name: "Needs login", state: "needs-auth" },
              { id: account, name: `${account} files`, state: "ready" },
              { id: "issues", name: "Issues", state: "available", description: "Search Jira." },
            ],
          };
        const name = `${engine} on ${connection.computer.name}`;
        return { items: [{ id: name, name, state: "enabled" }] };
      },
      change: async () => {
        throw new Error("Unexpected connector change");
      },
    };
    Object.assign(connection.matter, { integrations });
  }
  expect(reads).toEqual([]);
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  await press("Claude");
  expect(reads.map((read) => read.engine)).toEqual(["codex", "claude"]);
  expect(reads[0]?.signal.aborted).toBe(true);
  expect(container.textContent).toContain("work@studio.example");
  expect(container.textContent).toContain("work files");
  expect(
    container.querySelector(".integrations-panel .matter-setting-name")?.textContent,
  ).toContain("work files");
  expect(container.textContent).toContain("Issues");
  await act(async () => registry.set(settingsTargetAtom, { page: "general" }));
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  expect(container.textContent).toContain("work files");
  expect(container.textContent).toContain("Issues");
  await press("Antigravity");
  await press("Claude");
  expect(reads.map((read) => read.engine)).toEqual(["codex", "claude", "antigravity"]);
  account = "personal";
  await act(async () =>
    container.querySelector<HTMLElement>('[aria-label="Refresh Claude connectors"]')?.click(),
  );
  expect(container.textContent).toContain("personal@studio.example");
  expect(container.textContent).toContain("personal files");
  expect(container.textContent).not.toContain("work@studio.example");
  expect(container.textContent).not.toContain("work files");
  await choose("studio", "mini");
  expect(container.textContent).not.toContain("personal@studio.example");
  // The tab stays, now of the other computer's engine.
  expect(container.textContent).toContain("personal@mini.example");
  await press("Codex");
  expect(container.textContent).toContain("on mini");
  expect(reads.at(-1)?.engine).toBe("codex-directory");
  const panel = container.querySelector(".integrations-panel");
  expect(panel?.textContent).toMatch(/codex on mini.*Loading available connectors.*Cancel/);
  await press("Cancel");
  expect(reads.at(-1)?.signal.aborted).toBe(true);
  expect(panel?.textContent).toMatch(/codex on mini.*Load available connectors/);
  const cancelled = reads.length;
  await act(async () => registry.set(settingsTargetAtom, { page: "general" }));
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  expect(reads).toHaveLength(cancelled);
  await press("Load available connectors");
  expect(reads.at(-1)?.engine).toBe("codex-directory");
  expect(reads.at(-1)?.signal.aborted).toBe(false);
  await press("Claude");
  expect(container.textContent).toContain("personal@mini.example");
});

test("Codex keeps the directory after setup only for the same account and searches descriptions", async () => {
  const { studio } = await settingsAtStudio({ page: "general" });
  const reads: string[] = [];
  let accountEmail = "test@example.com";
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    change: async () => {},
    list: async (source) => {
      reads.push(source);
      return {
        accountEmail,
        items:
          source.startsWith("codex-directory") && accountEmail === "test@example.com"
            ? [
                {
                  id: "issues",
                  name: "Atlassian",
                  state: "available",
                  description: "Search Jira issues.",
                },
                { id: "docs", name: "Notes", state: "available" },
              ]
            : [{ id: "docs", name: "Notes", state: "ready" }],
      };
    },
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  const refresh = () =>
    act(async () =>
      container.querySelector<HTMLElement>('[aria-label="Refresh Codex connectors"]')?.click(),
    );
  await refresh();
  expect(reads).toEqual(["codex", "codex-directory", "codex", "codex-directory-again"]);
  expect(container.querySelectorAll(".integrations .matter-setting")).toHaveLength(2);
  const search = container.querySelector<HTMLInputElement>(".integrations .matter-search input");
  if (!search) throw new Error("Missing search");
  const results = container.querySelector<HTMLDivElement>(".integrations-results");
  if (!results) throw new Error("Missing scrollable results");
  expect(results.querySelectorAll(".matter-setting")).toHaveLength(2);
  expect(results.contains(search)).toBe(false);
  expect(results.contains(container.querySelector(".integrations-tabs"))).toBe(false);
  expect(results.contains(container.querySelector(".integrations-account"))).toBe(false);
  results.scrollTop = 500;
  await type(search, "jira");
  expect(results.scrollTop).toBe(0);
  expect(container.textContent).toContain("Atlassian");
  expect(container.textContent).not.toContain("Notes");
  accountEmail = "another@example.com";
  await refresh();
  expect(container.textContent).not.toContain("Atlassian");
  expect(container.textContent).toContain("Notes");
});

test("Antigravity shows its plugins as they are and changes none", async () => {
  const { studio } = await settingsAtStudio({ page: "general" });
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    list: async (source) => ({
      items:
        source === "antigravity"
          ? [
              { id: "gdocs", name: "Google Docs", description: "Edit files.", state: "disabled" },
              { id: "maps", name: "Maps", state: "enabled" },
            ]
          : [],
    }),
    change: async () => {},
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  await press("Antigravity");
  const rows = [...container.querySelectorAll(".integrations .matter-setting")];
  expect(rows.map((row) => row.querySelector(".matter-setting-control")?.textContent)).toEqual([
    "",
    "Disabled",
  ]);
  expect(rows[1]?.textContent).toContain("Edit files.");
  expect(rows.flatMap((row) => [...row.querySelectorAll('[role="switch"]')])).toEqual([]);
});

test("successive Codex switches move immediately, write in order and recover a failed row", async () => {
  const { studio } = await settingsAtStudio({ page: "general" });
  const reads: string[] = [];
  const writes: string[] = [];
  const jobs = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
  const off = new Set<string>();
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    list: async (source) => {
      reads.push(source);
      return {
        accountEmail: "work@example.com",
        items: ["Notes", "Files", "Chat"].map((id) => ({
          id,
          name: id,
          state: off.has(id) ? "disabled" : "ready",
          switchable: true,
        })),
      };
    },
    change: async (action) => {
      const job = jobs[writes.length];
      writes.push(action.name);
      await job?.promise;
      off.add(action.name);
    },
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  const toggle = (name: string) => {
    const control = container.querySelector<HTMLButtonElement>(
      `[role="switch"][aria-label="${name}"]`,
    );
    if (!control) throw new Error(`Missing switch ${name}`);
    return control;
  };
  const flip = (name: string) => act(async () => toggle(name).click());
  const checked = (name: string) => toggle(name).getAttribute("aria-checked");
  await flip("Notes");
  expect(checked("Notes")).toBe("false");
  expect(toggle("Notes").getAttribute("aria-disabled")).toBe("true");
  expect(toggle("Files").matches(":disabled")).toBe(false);
  await flip("Notes");
  await flip("Files");
  await flip("Chat");
  expect(checked("Files")).toBe("false");
  expect(checked("Chat")).toBe("false");
  expect(writes).toEqual(["Notes"]);
  await act(async () => registry.set(settingsTargetAtom, { page: "general" }));
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  expect(container.querySelectorAll('[role="status"][aria-label^="Saving "]')).toHaveLength(3);
  await act(async () => jobs[0]?.resolve());
  expect(writes).toEqual(["Notes", "Files"]);
  expect(container.querySelector('[role="switch"]')).toBe(toggle("Notes"));
  await act(async () => jobs[1]?.reject(new Error("Files couldn’t be changed.")));
  expect(writes).toEqual(["Notes", "Files", "Chat"]);
  expect(checked("Notes")).toBe("false");
  expect(checked("Files")).toBe("true");
  expect(checked("Chat")).toBe("false");
  expect(reads).toEqual(["codex", "codex-directory"]);
  await act(async () => jobs[2]?.resolve());
  expect(reads).toEqual(["codex", "codex-directory", "codex"]);
  expect(
    toggle("Files").closest(".matter-setting")?.querySelector("[role=alert]")?.textContent,
  ).toContain("Files couldn’t be changed.");
  expect(container.querySelectorAll("[role=alert]")).toHaveLength(1);
  await flip("Files");
  expect(container.querySelector("[role=alert]")).toBeNull();
  await act(async () => jobs[3]?.resolve());
  expect(checked("Files")).toBe("false");
  expect(writes).toEqual(["Notes", "Files", "Chat", "Files"]);
});

test("a disconnected computer drops plugin changes that have not started", async () => {
  const { studio, mini } = await settingsAtStudio({ page: "general" });
  const first = Promise.withResolvers<void>();
  const change = vi.fn(() => first.promise);
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    list: async () => ({
      items: ["docs", "sheets"].map((id) => ({
        id,
        name: id,
        marketplace: "studio",
        state: "enabled",
        switchable: true,
      })),
    }),
    change,
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  await press("Claude");
  await act(async () =>
    container.querySelector<HTMLInputElement>('.integrations input[value="plugins"]')?.click(),
  );
  for (const id of ["docs", "sheets"]) {
    await act(async () =>
      container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${id}"]`)?.click(),
    );
  }
  expect(container.querySelectorAll('[role="status"][aria-label^="Saving "]')).toHaveLength(2);
  await studioAway(studio, mini);
  await studioBack(studio, mini);
  await act(async () => first.resolve());
  expect(change).toHaveBeenCalledTimes(1);
  expect(container.querySelectorAll('[role="switch"][aria-checked="true"]')).toHaveLength(2);
});

test("Codex and Claude keep installed plugins usable during slow or failed marketplace reads", async () => {
  const { studio } = await settingsAtStudio({ page: "general" });
  const slow = Promise.withResolvers<Awaited<ReturnType<IntegrationsBridge["list"]>>>();
  const calls: string[] = [];
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    list: async (source) => {
      calls.push(source);
      if (source.endsWith("-installed"))
        return {
          items: [
            {
              id: "notes",
              marketplace: "studio",
              name: "Notes",
              state: "enabled",
              switchable: true,
            },
          ],
        };
      if (source === "codex-plugins") {
        if (calls.filter((s) => s === source).length === 1) return slow.promise;
        return {
          items: [
            {
              id: "tasks",
              name: "Tasks",
              marketplace: "online",
              state: "available",
              accountInstall: true,
            },
          ],
        };
      }
      if (source === "claude-plugins") throw new Error("Offline");
      return { items: [] };
    },
    change: vi.fn(async () => {}),
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  const plugins = () =>
    act(async () =>
      container.querySelector<HTMLInputElement>('.integrations input[value="plugins"]')?.click(),
    );
  const controls = container.querySelector(".integrations-kinds");
  expect(controls?.textContent).toContain("Connectors");
  expect(controls?.textContent).toContain("Plugins");
  await plugins();
  expect(calls.slice(-2)).toEqual(["codex-plugins-installed", "codex-plugins"]);
  const results = () => container.querySelector(".integrations-results");
  expect(results()?.textContent).toMatch(/Notes.*Loading available plugins.*Cancel/);
  const notes = () =>
    results()?.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Notes"]');
  expect(notes()?.disabled).toBe(false);
  await press("Cancel");
  await act(async () => slow.resolve({ items: [] }));
  expect(notes()).toBeTruthy();
  await press("Load available plugins");
  expect(results()?.textContent).toMatch(/Notes.*Available plugins.*Tasks/);
  await act(async () =>
    results()?.querySelector<HTMLButtonElement>('[aria-label="Install Tasks"]')?.click(),
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("other devices");
  await press("Cancel");
  expect(integrations.change).not.toHaveBeenCalled();
  const before = calls.length;
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Refresh Codex plugins"]')?.click(),
  );
  expect(calls.slice(before)).toEqual(["codex-plugins-installed", "codex-plugins"]);
  await press("Claude");
  await plugins();
  expect(calls.slice(-2)).toEqual(["claude-plugins-installed", "claude-plugins"]);
  expect(notes()?.disabled).toBe(false);
  // The failure is said once, where the available plugins would be.
  const failures = () => [...container.querySelectorAll('.integrations [role="alert"]')];
  expect(failures().map((said) => said.textContent)).toEqual(["Couldn’t load available plugins."]);
  expect(results()?.contains(failures()[0] ?? null)).toBe(true);
  const failed = calls.length;
  await press("Try again");
  expect(calls.slice(failed)).toEqual(["claude-plugins"]);
});

test("a new plugin switch interrupts a stale refresh and targets its own marketplace", async () => {
  const { studio } = await settingsAtStudio({ page: "general" });
  const stale = Promise.withResolvers<Awaited<ReturnType<IntegrationsBridge["list"]>>>();
  const writes: string[] = [];
  const checks: AbortSignal[] = [];
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    list: async (source, signal) => {
      if (!source.startsWith("claude-plugins")) return { items: [] };
      checks.push(signal);
      if (checks.length === 3) return stale.promise;
      return {
        items: ["work", "personal"].map((marketplace) => ({
          id: "notes",
          name: "Notes",
          marketplace,
          switchable: true,
          state: writes.includes(marketplace) ? "disabled" : "enabled",
        })),
      };
    },
    change: async (action) => {
      if ("marketplace" in action) writes.push(action.marketplace);
    },
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  await press("Claude");
  await act(async () =>
    container.querySelector<HTMLInputElement>('.integrations input[value="plugins"]')?.click(),
  );
  const switches = () =>
    container.querySelectorAll<HTMLButtonElement>('[role="switch"][aria-label="Notes"]');
  await act(async () => switches()[0]?.click());
  expect(checks).toHaveLength(3);
  expect(switches()[1]?.getAttribute("aria-checked")).toBe("true");
  await act(async () => switches()[1]?.click());
  expect(checks[2]?.aborted).toBe(true);
  expect(writes).toEqual(["work", "personal"]);
  await act(async () => stale.resolve({ items: [] }));
  expect([...switches()].map((item) => item.getAttribute("aria-checked"))).toEqual([
    "false",
    "false",
  ]);
});

test("plugin removal names the computer, waits for confirmation and reloads that marketplace", async () => {
  const { studio } = await settingsAtStudio({ page: "general" });
  const change = vi.fn(async () => {});
  const reads: string[] = [];
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    list: async (source) => {
      reads.push(source);
      if (source !== "claude-plugins") return { items: [] };
      const notes = { id: "notes", name: "Notes", marketplace: "studio-plugins" };
      return {
        items: [
          change.mock.calls.length
            ? { ...notes, state: "available" }
            : { ...notes, state: "enabled", switchable: true, removable: true },
          { id: "managed", name: "Managed", marketplace: "builtin", state: "enabled" },
        ],
      };
    },
    change,
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  await press("Claude");
  await act(async () =>
    container.querySelector<HTMLInputElement>('.integrations input[value="plugins"]')?.click(),
  );
  const ask = () =>
    act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Uninstall Notes"]')?.click(),
    );
  expect(container.querySelector('[aria-label="Uninstall Managed"]')).toBeNull();
  await ask();
  const confirm = document.querySelector("[role=dialog]")?.textContent;
  expect(confirm).toContain("notes@studio-plugins");
  expect(confirm).toContain("from studio");
  expect(confirm).toContain("saved settings and sign-ins");
  await press("Cancel");
  expect(change).not.toHaveBeenCalled();
  await ask();
  await press("Uninstall");
  expect(change).toHaveBeenCalledWith({
    engine: "claude",
    kind: "uninstall",
    name: "notes",
    marketplace: "studio-plugins",
  });
  expect(reads.slice(-2)).toEqual(["claude-plugins", "claude-plugins"]);
  expect(container.querySelector('[aria-label="Install Notes"]')).toBeTruthy();
});

test("plugin installs show progress through a page change, a queued install and a failure", async () => {
  const { studio } = await settingsAtStudio({ page: "general" });
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    list: async () => ({
      items: ["Notes", "Files"].map((name) => ({
        id: name.toLowerCase(),
        name,
        marketplace: "example",
        state: "available",
      })),
    }),
    change: (action) => (action.name === "notes" ? first.promise : second.promise),
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  await press("Claude");
  await act(async () =>
    container.querySelector<HTMLInputElement>('.integrations input[value="plugins"]')?.click(),
  );
  const ask = (name: string) =>
    act(async () =>
      container.querySelector<HTMLButtonElement>(`[aria-label="Install ${name}"]`)?.click(),
    );
  const notices = () => toast.getToasts().map((entry) => "title" in entry && entry.title);
  const confirm = () =>
    act(async () => {
      const button = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
      ].find((item) => item.textContent === "Install");
      if (!button) throw new Error("Missing install confirmation");
      button.click();
    });
  try {
    await ask("Notes");
    await press("Cancel");
    expect(notices()).not.toContain("Installing Notes on studio…");
    await ask("Notes");
    await confirm();
    expect(notices()).toContain("Installing Notes on studio…");
    await ask("Files");
    await confirm();
    expect(container.textContent).toContain("Queued");
    await press("Codex");
    await act(async () => first.resolve());
    expect(notices()).toContain("Installed Notes on studio");
    expect(notices()).toContain("Installing Files on studio…");
    await act(async () => second.reject(new Error("Couldn’t install this plugin.")));
    expect(notices()).toContain("Couldn’t install Files on studio");
    expect(notices()).not.toContain("Installing Files on studio…");
    await press("Claude");
    expect(container.querySelector("[role=alert]")?.textContent).toContain(
      "Couldn’t install this plugin.",
    );
  } finally {
    toast.dismiss();
  }
});

test("a kept Codex directory shows at once and is asked again behind it, its rows in place", async () => {
  const { studio } = await settingsAtStudio({ page: "general" });
  const again = [
    Promise.withResolvers<Awaited<ReturnType<IntegrationsBridge["list"]>>>(),
    Promise.withResolvers<Awaited<ReturnType<IntegrationsBridge["list"]>>>(),
  ];
  let asked = 0;
  const account = { accountEmail: "test@example.com", account: "work" };
  const app = (name: string) => ({ id: name, name, state: "available" as const });
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    list: async (source) => {
      if (source === "codex-directory-again") {
        const answer = again[asked++];
        if (!answer) throw new Error("Asked too often");
        return answer.promise;
      }
      return source === "codex-directory"
        ? { ...account, stale: true, items: ["Asana", "Box", "Linear"].map(app) }
        : { ...account, items: [{ id: "Linear", name: "Linear", state: "ready" }] };
    },
    change: async () => {},
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  const names = () =>
    [...container.querySelectorAll(".integrations .matter-setting-name")].map(
      (name) => name.lastChild?.textContent,
    );
  // The connected one is Codex's live word, whatever was kept.
  expect(names()).toEqual(["Linear", "Asana", "Box"]);
  expect(container.textContent).not.toContain("Loading available connectors");
  await act(async () => again[0]?.reject(new Error("internal")));
  expect(names()).toEqual(["Linear", "Asana", "Box"]);
  expect(container.querySelector(".integrations [role=alert]")?.textContent).toBe(
    "Couldn’t refresh available connectors.",
  );
  await press("Try again");
  await act(async () =>
    again[1]?.resolve({ ...account, items: ["Canva", "Box", "Asana", "Linear"].map(app) }),
  );
  expect(names()).toEqual(["Linear", "Asana", "Box", "Canva"]);
  expect(container.querySelector(".integrations [role=alert]")).toBeNull();
});

test("a check after setting up a connector shows itself, and says when it is still not connected", async () => {
  const { studio } = await settingsAtStudio({ page: "general" });
  type Answer = Awaited<ReturnType<IntegrationsBridge["list"]>>;
  const checks: PromiseWithResolvers<Answer>[] = [];
  const account = { accountEmail: "test@example.com", account: "work" };
  const cloudflare = { id: "cloudflare", name: "Cloudflare", state: "available" as const };
  let installed = 0;
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    change: async () => {},
    list: async (source) => {
      if (source.startsWith("codex-directory")) return { ...account, items: [cloudflare] };
      if (installed++ === 0) return { ...account, items: [] };
      const answer = Promise.withResolvers<Answer>();
      checks.push(answer);
      return answer.promise;
    },
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  const row = () =>
    [...container.querySelectorAll(".integrations .matter-setting")].find((each) =>
      each.textContent?.includes("Cloudflare"),
    );
  await act(async () =>
    container.querySelector<HTMLElement>('[aria-label="Set up Cloudflare in ChatGPT"]')?.click(),
  );
  expect(row()?.textContent).toContain("Finish setting up Cloudflare in ChatGPT");
  // Back from the browser: Matter checks, and says so where the person looks.
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(checks).toHaveLength(1);
  expect(row()?.querySelector("button[aria-busy=true]")?.textContent).toContain("Checking");
  expect(
    container.querySelector('[aria-label="Refresh Codex connectors"]')?.getAttribute("aria-busy"),
  ).toBe("true");
  await act(async () => checks[0]?.resolve({ ...account, items: [] }));
  expect(row()?.querySelector("[role=status]")?.textContent).toBe(
    "Not connected yet. Check the account and workspace in ChatGPT.",
  );
  await press("Check again");
  expect(row()?.textContent).toContain("Checking");
  await act(async () =>
    checks[1]?.resolve({ ...account, items: [{ ...cloudflare, state: "ready" }] }),
  );
  expect(row()?.textContent).not.toContain("Not connected");
  expect(button("Check again")).toBeUndefined();
});

test("search stays usable while Codex loads the directory and shows the first page of matches", async () => {
  const { studio } = await settingsAtStudio({ page: "general" });
  const directory = Promise.withResolvers<Awaited<ReturnType<IntegrationsBridge["list"]>>>();
  const integrations: IntegrationsBridge = {
    icon: async () => null,
    list: async (source) =>
      source === "codex-directory"
        ? directory.promise
        : { items: [], accountEmail: "test@example.com" },
    change: async () => {},
  };
  Object.assign(studio.connection.matter, { integrations });
  await act(async () => registry.set(settingsTargetAtom, { page: "agent" }));
  const field = container.querySelector<HTMLInputElement>(".integrations input[type=search]");
  if (!field) throw new Error("Missing search");
  await type(field, "jira");
  expect(container.textContent).not.toContain("No matching");
  await act(async () =>
    directory.resolve({
      accountEmail: "test@example.com",
      items: [
        ...Array.from({ length: 130 }, (_, i) => ({
          id: String(i),
          name: `App ${i}`,
          state: "available" as const,
        })),
        { id: "issues", name: "Atlassian", description: "Search Jira issues.", state: "available" },
      ],
    }),
  );
  expect(field.value).toBe("jira");
  expect(container.textContent).toContain("Atlassian");
  expect(container.textContent).not.toContain("App 0");
  await type(field, "");
  expect(container.querySelectorAll(".integrations .matter-setting")).toHaveLength(12);
  await press("Show more connectors");
  expect(container.querySelectorAll(".integrations .matter-setting")).toHaveLength(72);
});

test("a New schedule sheet opened on Studio goes with Studio as it sleeps: its draft is saved nowhere, never on Mini", async () => {
  const { studio, mini } = await settingsAtStudio({ page: "schedules" });
  await press("New schedule");
  const message = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
  if (!message) throw new Error("No schedule sheet");
  await type(message, "Plan my day");
  await studioSleeps(mini);
  // Whatever is left to press is pressed: nothing reaches Mini.
  await act(async () =>
    document.querySelector<HTMLElement>('[role="dialog"] button[type="submit"]')?.click(),
  );
  expect(mini.asked.schedules).toEqual([]);
  expect(studio.asked.schedules).toEqual([]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(container.textContent).toContain("Connecting to studio");
});

test("Restore defaults asked on Studio, confirmed once Studio sleeps, resets nothing of Mini's, which changed the same", async () => {
  const { mini } = await settingsAtStudio({ page: "general" }, { resume: false });
  await press("Restore defaults…");
  await studioSleeps(mini);
  await act(async () =>
    document.querySelector<HTMLElement>('[role="dialog"] .matter-confirm-action')?.click(),
  );
  expect(mini.asked.restored).toBe(0);
  expect(mini.asked.agents).toEqual([]);
});

test("Studio's quark page, Studio asleep, says where Studio stands: never Mini's quark of the same ID, nor that it was removed", async () => {
  const { mini } = await settingsAtStudio({ quark: "board" });
  expect(container.textContent).toContain("Board of studio");
  await studioSleeps(mini);
  expect(container.textContent).toContain("Connecting to studio");
  expect(container.textContent).not.toContain("Board of mini");
  expect(container.textContent).not.toContain("This quark was removed.");
});

test("a name typed on Studio's You, the computer then changed, is never written to Mini, which shows its own", async () => {
  const { studio, mini } = await settingsAtStudio({ page: "you" });
  const typed = nameField();
  if (!typed) throw new Error("No name field");
  await type(typed, "Ada");
  await choose("studio", "mini");
  expect(nameField()?.value).toBe("Grace");
  // Its field left on Mini, as a press elsewhere leaves it.
  await act(async () => nameField()?.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await act(async () => nameField()?.blur());
  expect(mini.asked.person.map((person) => person.name)).not.toContain("Ada");
  expect(studio.asked.person.map((person) => person.name)).not.toContain("Grace");
});

test("Settings asked on Studio while it sleeps opens at Studio and says where it stands: nothing falls back to Mini", async () => {
  const { mini } = await settingsAtStudio({ page: "you" });
  await choose("studio", "mini");
  await studioSleeps(mini);
  expect(nameField()?.value).toBe("Grace");
  await act(async () =>
    registry.set(openSettingsAtom, { target: { quark: "board" }, on: { computer: STUDIO.id } }),
  );
  expect(container.textContent).toContain("Connecting to studio");
  expect(container.textContent).not.toContain("Board of mini");
});

test("an open skill leaves the Settings sidebar as it is, and its files are held while away", async () => {
  const { studio, mini } = await settingsAtStudio({ page: "you" });
  Object.assign(studio.connection.matter, {
    skills: {
      yours: async () => [{ name: "garden", state: "ready", body: "Herbs", revision: "1" }],
      tree: async () =>
        ["SKILL.md", "herbs.md"].map((path) => ({ kind: "file", path, revision: "1", size: 5 })),
      file: async () => ({ kind: "markdown", content: "Herbs", revision: "1" }),
      quarks: async () => [],
      sync: async () => ({ ok: true, enabled: false, unshared: [], heldBack: [] }),
      onSync: () => () => {},
    },
  });
  await act(async () =>
    registry.set(settingsTargetAtom, { page: "skills", skill: { kind: "yours", name: "garden" } }),
  );
  expect(container.querySelector('nav[aria-label="Settings sections"]')).toBeTruthy();
  const file = container.querySelector<HTMLButtonElement>('button[data-path="herbs.md"]');
  expect(file?.matches(":enabled")).toBe(true);
  await studioAway(studio, mini);
  expect(file?.matches(":disabled")).toBe(true);
});

test("Settings Connections on an away computer shows the away badge in its heading and holds Remote access and Pair a phone", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { studio, mini } = await settingsAtStudio({ page: "connections" });
    await act(async () => {});
    expect(awayLine()).toBeUndefined();
    const heldFieldsets = () => [
      ...container.querySelectorAll<HTMLFieldSetElement>("fieldset.settings-held"),
    ];
    expect(heldFieldsets().length).toBeGreaterThanOrEqual(2);
    expect(heldFieldsets().every((f) => !f.disabled)).toBe(true);

    await studioAway(studio, mini);
    await twoSeconds();
    expect(awayLine()).toBe("Connecting");
    expect(heldFieldsets().every((f) => f.disabled)).toBe(true);
    // Remote access toggle and Pair a phone live inside disabled fieldsets while away.
    const pairBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Pair a phone"),
    );
    expect(pairBtn?.matches(":disabled")).toBe(true);

    await studioBack(studio, mini);
    await act(async () => void vi.advanceTimersByTime(WAIT_HELD_MS));
    expect(awayLine()).toBeUndefined();
    expect(heldFieldsets().every((f) => !f.disabled)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("offline roster computers stay selectable in SettingsComputer and Settings stays visible while a computer's state loads", async () => {
  const { mini } = await settingsAtStudio({ page: "you" });
  await choose("studio", "mini");
  await studioSleeps(mini);
  // Switching to Mini while Studio is offline still keeps Studio in the switcher, marked Not connected.
  await act(async () =>
    container.querySelector<HTMLElement>('[aria-label="Computer: mini"]')?.click(),
  );
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map((el) =>
    el.textContent?.trim(),
  );
  expect(items.some((text) => text?.includes("studio") && text?.includes("Not connected"))).toBe(
    true,
  );
  // Pending remote state never blanks the Settings window or device pages.
  const slowMatter = desktopBridge({
    computer: { id: STUDIO.id, name: STUDIO.name, icon: "desktop" },
    state: () => new Promise(() => {}),
  });
  const slowConn: Connection = {
    computer: slowMatter.computer,
    matter: slowMatter,
    agent: undefined,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" },
  };
  await act(async () => {
    registry.set(connectionsAtom, connections(null, [slowConn, mini.connection]));
    registry.set(settingsChosenAtom, STUDIO.id);
    registry.set(settingsTargetAtom, { page: "appearance" });
  });
  expect(container.querySelector('[aria-label="Settings sections"]')).not.toBeNull();
  expect(container.textContent).toContain("Appearance");
});

const UNCONFIRMED_STUDIO =
  "studio didn't confirm, so whether it still lists this device in its Settings → Connections isn't known: look there.";
const UNCONFIRMED_MINI =
  "mini didn't confirm, so whether it still lists this device in its Settings → Connections isn't known: look there.";

let run = 0;

interface PendingRemove {
  readonly id: string;
  readonly resolve: (said: unknown) => void;
  readonly reject: (cause: unknown) => void;
}

/** Triggers Remove on computer `name` from its card menu and confirms the dialog. */
async function confirmRemove(name: string) {
  await act(async () => {
    const more = container.querySelector<HTMLButtonElement>(
      `button[aria-label="More for ${name}"]`,
    );
    if (!more) throw new Error(`No More for ${name}: ${container.textContent}`);
    more.click();
  });
  await act(async () => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (each) => each.textContent?.trim() === "Remove",
    );
    if (!item) throw new Error("No Remove menu item");
    item.click();
  });
  await act(async () => {
    const confirm = document.querySelector<HTMLElement>('[role="dialog"] .matter-confirm-action');
    if (!confirm) throw new Error("No Remove confirmation button");
    confirm.click();
  });
  await act(async () => {});
}

/** A phone whose Remove drops the computer from the roster and connections at
 * once, then waits for the test to deliver its answer or failure. */
function delayedPhoneRemove(
  computers: readonly (typeof STUDIO)[],
  heldConnections: readonly Connection[],
) {
  const phone = scriptedPhone(computers.map(answering));
  const pending: PendingRemove[] = [];
  let remaining = computers.map(answering);
  let activeConnections = [...heldConnections];
  const device = phoneDevice(
    {
      ...phone.bridge,
      computers: {
        ...phone.bridge.computers,
        remove: (id) => {
          remaining = remaining.filter((each) => each.computer.id !== id);
          activeConnections = activeConnections.filter((each) => each.computer.id !== id);
          phone.change(remaining);
          registry.set(connectionsAtom, connections(null, activeConnections));
          return new Promise((resolve, reject) => void pending.push({ id, resolve, reject }));
        },
      },
    },
    pageStorage(),
  );
  const take = () => {
    const next = pending.shift();
    if (!next) throw new Error("No pending Remove");
    return next;
  };
  const answer = async (said: unknown) => {
    const { resolve } = take();
    await act(async () => {
      resolve(said);
      await Promise.resolve();
    });
  };
  const fail = async (cause: unknown) => {
    const { reject } = take();
    await act(async () => {
      reject(cause);
      await Promise.resolve();
    });
  };
  return { device, currentConnections: () => activeConnections, answer, fail };
}

/** Settings → Connections on a phone with delayed Remove answers. */
async function phoneConnectionsWithDelayedRemove(computers: readonly (typeof STUDIO)[]) {
  const mountKey = ++run;
  const held = computers.map((each) => computer(each, each.name));
  const { device, currentConnections, answer, fail } = delayedPhoneRemove(
    computers,
    held.map((each) => each.connection),
  );
  const draw = (shown: boolean) =>
    act(async () =>
      root.render(
        <ShellAtoms key={mountKey} device={device} held={connections(null, currentConnections())}>
          <Registry />
          <SettingsWindow
            scope={scope}
            shown={shown}
            appearance={DEFAULT_APPEARANCE}
            changeAppearance={() => {}}
            previewAppearance={() => {}}
            backgrounds={backgroundCatalogue([], {}, new Map(), () => {})}
            askToFix={() => {}}
            askMatter={() => {}}
            updating={{ applying: false, review: () => {}, check: () => {}, download: () => {} }}
            showConversation={() => {}}
          />
        </ShellAtoms>,
      ),
    );
  await draw(true);
  await act(async () => {
    registry.mount(everyQuarkAtom);
    registry.set(settingsChosenAtom, computers[0]?.id ?? null);
    registry.set(settingsTargetAtom, { page: "connections" });
  });
  await act(async () => {});
  return { draw, remove: confirmRemove, answer, fail };
}

const shownToasts = () =>
  toast.getToasts().map((shown) => ({
    title: "title" in shown ? shown.title : "",
    type: "type" in shown ? shown.type : undefined,
    duration: "duration" in shown ? shown.duration : undefined,
    action:
      "action" in shown &&
      shown.action &&
      typeof shown.action === "object" &&
      "label" in shown.action
        ? shown.action.label
        : undefined,
  }));

test("a phone Remove whose roster change remounts Connections raises one warning toast and shows nothing inline", async () => {
  const { remove, answer } = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
  await remove("studio");
  // Roster already dropped Studio and Settings switched to Mini before Remove answered.
  expect(container.textContent).toContain("Use Matter on mini");
  expect(container.textContent).not.toContain("Use Matter on studio");
  expect(container.textContent).not.toContain(UNCONFIRMED_STUDIO);

  await answer({ there: "unconfirmed" });
  expect(shownToasts()).toEqual([
    {
      title: UNCONFIRMED_STUDIO,
      type: undefined,
      duration: Number.POSITIVE_INFINITY,
      action: "OK",
    },
  ]);
  expect(container.textContent).not.toContain(UNCONFIRMED_STUDIO);
});

test("removing a phone's last computer keeps Connections open, raises one warning toast, and shows nothing inline", async () => {
  const { remove, answer } = await phoneConnectionsWithDelayedRemove([STUDIO]);
  await remove("studio");
  expect(container.textContent).toContain("No computers yet.");

  await answer({ there: "unconfirmed" });
  expect(shownToasts()).toEqual([
    {
      title: UNCONFIRMED_STUDIO,
      type: undefined,
      duration: Number.POSITIVE_INFINITY,
      action: "OK",
    },
  ]);
  expect(container.textContent).not.toContain(UNCONFIRMED_STUDIO);
});

test("leaving Connections before a phone Remove answers unconfirmed raises one warning toast and shows nothing on return", async () => {
  const { remove, answer } = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
  await remove("studio");
  // Leave Connections for another Settings page before the answer arrives.
  await act(async () => registry.set(settingsTargetAtom, { page: "you" }));

  await answer({ there: "unconfirmed" });
  expect(shownToasts()).toEqual([
    {
      title: UNCONFIRMED_STUDIO,
      type: undefined,
      duration: Number.POSITIVE_INFINITY,
      action: "OK",
    },
  ]);

  // Coming back to Connections shows nothing inline.
  await act(async () => registry.set(settingsTargetAtom, { page: "connections" }));
  expect(container.textContent).not.toContain(UNCONFIRMED_STUDIO);
});

test("hiding Settings before a phone Remove answers unconfirmed raises one warning toast and shows nothing on return", async () => {
  const { draw, remove, answer } = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
  await remove("studio");
  await draw(false);

  await answer({ there: "unconfirmed" });
  expect(shownToasts()).toEqual([
    {
      title: UNCONFIRMED_STUDIO,
      type: undefined,
      duration: Number.POSITIVE_INFINITY,
      action: "OK",
    },
  ]);

  await draw(true);
  expect(container.textContent).not.toContain(UNCONFIRMED_STUDIO);
});

test("opening Home over Settings on a phone before Remove answers unconfirmed still raises one warning toast above Home", async () => {
  const previousWidth = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  onTestFinished(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: previousWidth });
  });
  const heldConnections = [STUDIO, MINI].map((each): Connection => {
    const matter = desktopBridge({
      computer: { id: each.id, name: each.name, icon: "desktop" },
    });
    return {
      computer: matter.computer,
      matter,
      agent: agentBridge(),
      base: `/computers/${each.id}`,
      state: { kind: "live" },
    };
  });
  const { device, currentConnections, answer } = delayedPhoneRemove(
    [STUDIO, MINI],
    heldConnections,
  );
  await act(async () =>
    root.render(
      <ShellAtoms
        key={++run}
        device={device}
        held={connections(null, currentConnections())}
        starting={[[windowAreaAtom, started(["settings"])]]}
      >
        <Registry />
        <MatterWorkspace device={device} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {
    registry.set(settingsChosenAtom, STUDIO.id);
    registry.set(settingsTargetAtom, { page: "connections" });
  });
  // Settings loads its pages lazily inside MatterWorkspace: wait until Studio's card is on screen.
  for (
    let tries = 0;
    tries < 100 && !container.querySelector('button[aria-label="More for studio"]');
    tries++
  )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

  await confirmRemove("studio");
  // Tap the mark to open Home over Settings before Remove answers.
  const mark = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Matter"][aria-haspopup="menu"]',
  );
  if (!mark) throw new Error("No mark button to open Home");
  await act(async () => mark.click());
  expect(document.querySelector('[role="menu"][data-home]')).not.toBeNull();
  expect(container.querySelector(".matter-workspace")?.hasAttribute("data-home")).toBe(true);

  await answer({ there: "unconfirmed" });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(shownToasts()).toEqual([
    {
      title: UNCONFIRMED_STUDIO,
      type: undefined,
      duration: Number.POSITIVE_INFINITY,
      action: "OK",
    },
  ]);
  expect(document.querySelector("[data-sonner-toast]")?.textContent).toContain(UNCONFIRMED_STUDIO);
  expect(container.querySelector(".settings-body")?.textContent ?? "").not.toContain(
    UNCONFIRMED_STUDIO,
  );

  // Pressing the toast's OK button dismisses it cleanly.
  const okButton = [
    ...document.querySelectorAll<HTMLButtonElement>("[data-sonner-toast] button"),
  ].find((each) => each.textContent?.trim() === "OK");
  expect(okButton).toBeDefined();
  await act(async () => okButton?.click());
  for (let tries = 0; tries < 100 && document.querySelector("[data-sonner-toast]"); tries++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
});

test("two Removes under way that each answer unconfirmed raise two toasts, each naming its own computer", async () => {
  const { remove, answer } = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
  await remove("studio");
  await remove("mini");
  expect(container.textContent).toContain("No computers yet.");

  await answer({ there: "unconfirmed" });
  await answer({ there: "unconfirmed" });
  expect(shownToasts()).toEqual([
    {
      title: UNCONFIRMED_STUDIO,
      type: undefined,
      duration: Number.POSITIVE_INFINITY,
      action: "OK",
    },
    {
      title: UNCONFIRMED_MINI,
      type: undefined,
      duration: Number.POSITIVE_INFINITY,
      action: "OK",
    },
  ]);
  expect(container.textContent).not.toContain(UNCONFIRMED_STUDIO);
  expect(container.textContent).not.toContain(UNCONFIRMED_MINI);
});

test("a Remove that fails raises one persistent error toast with OK and shows nothing inline", async () => {
  const { remove, fail } = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
  await remove("studio");

  await fail({ code: "HOME_FILE_WRITE_FAILED" });
  expect(shownToasts()).toEqual([
    {
      title:
        "This phone couldn't keep its computers. Check that the phone has free space, then try again.",
      type: "error",
      duration: Number.POSITIVE_INFINITY,
      action: "OK",
    },
  ]);
  expect(container.textContent).not.toContain("This phone couldn't keep its computers.");
});

test("phone Remove answering unpaired or already raises no toast and shows nothing inline", async () => {
  for (const there of ["unpaired", "already"] as const) {
    // Staying on Connections across the remount.
    const stayed = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
    await stayed.remove("studio");
    await stayed.answer({ there });
    expect(container.textContent).not.toContain("didn't confirm");
    expect(shownToasts()).toEqual([]);

    // Leaving Connections before the answer arrives.
    const left = await phoneConnectionsWithDelayedRemove([STUDIO, MINI]);
    await left.remove("studio");
    await act(async () => registry.set(settingsTargetAtom, { page: "you" }));
    await left.answer({ there });
    expect(shownToasts()).toEqual([]);
    await act(async () => registry.set(settingsTargetAtom, { page: "connections" }));
    expect(container.textContent).not.toContain("didn't confirm");
  }
});

/** Waits until `predicate` holds or times out after a short poll window. */
async function waitUntil(predicate: () => boolean, label: string) {
  for (let tries = 0; tries < 100 && !predicate(); tries++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  expect(predicate(), label).toBe(true);
}

/** Dismisses every Sonner toast and waits for its exit timer to clear the DOM. */
async function clearToasts() {
  await act(async () => {
    toast.dismiss();
  });
  await waitUntil(() => document.querySelector("[data-sonner-toast]") === null, "toasts cleared");
}

test("compact pages expand stacked toasts so both read, while desktop keeps them collapsed", async () => {
  const previousWidth = window.innerWidth;
  onTestFinished(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: previousWidth });
  });
  const renderAt = async (width: number) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const matter = desktopBridge();
    const device = deviceOf(matter, agentBridge());
    await act(async () =>
      root.render(
        <ShellAtoms
          key={++run}
          device={device}
          held={connections(ownConnection(matter, agentBridge()))}
        >
          <Registry />
          <MatterWorkspace device={device} />
        </ShellAtoms>,
      ),
    );
    await waitUntil(
      () => document.querySelector('section[aria-label^="Notifications"]') !== null,
      `toaster mounted at ${width}`,
    );
  };

  await renderAt(390);
  await act(async () => {
    toast("First compact notice");
    toast("Second compact notice");
  });
  await waitUntil(
    () => document.querySelectorAll("[data-sonner-toast]").length === 2,
    "two compact toasts",
  );
  const compactToasts = [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]")];
  expect(compactToasts.map((each) => each.dataset.expanded)).toEqual(["true", "true"]);
  await clearToasts();

  await renderAt(1280);
  await act(async () => {
    toast("First desktop notice");
    toast("Second desktop notice");
  });
  await waitUntil(
    () => document.querySelectorAll("[data-sonner-toast]").length === 2,
    "two desktop toasts",
  );
  const desktopToasts = [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]")];
  expect(desktopToasts.every((each) => each.dataset.expanded === "false")).toBe(true);
  await clearToasts();
});

test("Appearance → Replay keeps the toast host mounted so nothing waits or replays, while cold first run stays quiet", async () => {
  // Cold first run: no toast host mounts until onboarding finishes.
  const coldMatter = desktopBridge({ onboarding: { snapshot: FIRST_OPEN } });
  const coldDevice = deviceOf(coldMatter, agentBridge());
  await act(async () =>
    root.render(
      <ShellAtoms
        key={++run}
        device={coldDevice}
        held={connections(ownConnection(coldMatter, agentBridge()))}
      >
        <Registry />
        <MatterWorkspace device={coldDevice} />
      </ShellAtoms>,
    ),
  );
  await waitUntil(() => container.querySelector(".app-root") !== null, "cold workspace mounted");
  expect(document.querySelector('section[aria-label^="Notifications"]')).toBeNull();

  // Normal run followed by Appearance → Replay: the same toast host stays mounted.
  const matter = desktopBridge({ onboarding: { snapshot: ONBOARDED } });
  const device = deviceOf(matter, agentBridge());
  await act(async () =>
    root.render(
      <ShellAtoms
        key={++run}
        device={device}
        held={connections(ownConnection(matter, agentBridge()))}
        starting={[[windowAreaAtom, started(["settings"])]]}
      >
        <Registry />
        <MatterWorkspace device={device} />
      </ShellAtoms>,
    ),
  );
  await waitUntil(
    () => document.querySelector('section[aria-label^="Notifications"]') !== null,
    "toaster mounted",
  );
  const hostBefore = document.querySelector('section[aria-label^="Notifications"]');
  await act(async () => {
    toast("Before replay", { duration: 12_000 });
  });
  await waitUntil(
    () =>
      document.querySelector("[data-sonner-toast]")?.textContent?.includes("Before replay") ===
      true,
    "pre-replay toast drawn",
  );
  const preReplayNode = document.querySelector("[data-sonner-toast]");

  // Open Appearance and press Replay (or trigger the same replay change).
  await act(async () => {
    registry.set(settingsTargetAtom, { page: "appearance" });
  });
  await waitUntil(
    () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].some(
        (each) => each.textContent?.trim() === "Replay",
      ),
    "Replay button drawn",
  );
  const replayButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.textContent?.trim() === "Replay",
  );
  if (!replayButton) throw new Error("No Replay button");
  await act(async () => replayButton.click());

  // During Replay, the workspace hides while the exact same toaster and pre-replay toast stay
  // mounted (no unmount/remount), and a new toast raised during Replay shows at once.
  expect(container.querySelector(".title-row-beside")?.hasAttribute("hidden")).toBe(true);
  expect(document.querySelector('section[aria-label^="Notifications"]')).toBe(hostBefore);
  expect(document.querySelector("[data-sonner-toast]")).toBe(preReplayNode);
  await act(async () => {
    toast("During replay", { duration: 12_000 });
  });
  await waitUntil(
    () =>
      [...document.querySelectorAll("[data-sonner-toast]")].some((each) =>
        each.textContent?.includes("During replay"),
      ),
    "during-replay toast drawn immediately",
  );

  // Finish Replay: workspace returns, the same toaster stays mounted, and nothing is drawn twice.
  const advance = registry.get(changeOnboardingAtom(matter.computer.id));
  await act(async () => {
    await Effect.runPromise(advance({ advance: true }));
    await Effect.runPromise(advance({ advance: true }));
  });
  expect(container.querySelector(".title-row-beside")?.hasAttribute("hidden")).toBe(false);
  expect(document.querySelector('section[aria-label^="Notifications"]')).toBe(hostBefore);
  const texts = [...document.querySelectorAll("[data-sonner-toast]")].map((each) =>
    each.textContent?.trim(),
  );
  expect(texts).toEqual(["During replay", "Before replay"]);
  await clearToasts();
});

test("an away skill draft releases Settings, holds it again on return, and reopens unsaved", async () => {
  const { studio, mini } = await settingsAtStudio({ page: "you" });
  Object.assign(studio.connection.matter, {
    skills: {
      yours: async () => [{ name: "garden", state: "ready", revision: "1" }],
      tree: async () => [{ kind: "file", path: "SKILL.md", revision: "1", size: 5 }],
      file: async () => ({ kind: "markdown", content: "Herbs", revision: "1" }),
      save: async () => {
        throw new Error("Couldn’t save");
      },
      quarks: async () => [],
      sync: async () => ({ ok: true, enabled: false, unshared: [], heldBack: [] }),
      onSync: () => () => {},
    },
  });
  const garden = { page: "skills", skill: { kind: "yours", name: "garden" } } as const;
  const navigate = (target: SettingsTarget) =>
    act(async () => registry.set(settingsTargetAtom, target));
  const draft = () => container.querySelector<HTMLTextAreaElement>(".skill-draft");
  await navigate(garden);
  await press("Edit");
  const editor = draft();
  if (!editor) throw new Error("no skill draft");
  await type(editor, "Herbs and flowers");
  await studioAway(studio, mini);
  await studioBack(studio, mini);
  await navigate({ page: "skills" });
  expect(registry.get(settingsTargetAtom)).toEqual(garden);
  await studioAway(studio, mini);
  expect(registry.get(settingsTargetAtom)).toEqual({ page: "skills" });
  await studioBack(studio, mini);
  await navigate({ page: "you" });
  expect(registry.get(settingsTargetAtom)).toEqual({ page: "you" });
  await navigate(garden);
  expect(draft()?.value).toBe("Herbs and flowers");
  expect(container.textContent).toContain("Unsaved");
});
