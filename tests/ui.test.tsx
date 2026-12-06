// @vitest-environment jsdom

import * as Schema from "effect/Schema";
import { act, type ReactElement, use, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AgentEvent } from "../src/agent/bridge.ts";
import type { AgentView, EngineView } from "../src/agent/view.ts";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { PICKER_PAGE } from "../src/renderer/gluon-host.tsx";
import { started } from "../src/renderer/window-area.ts";
import type { Appearance } from "../src/sdk/appearance.ts";
import type { BackgroundRef } from "../src/sdk/backgrounds.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge, QuarkChange } from "../src/sdk/desktop.ts";
import { NotListed } from "../src/sdk/failures.ts";
import type { PaletteIndex } from "../src/sdk/palette.ts";
import { scopeSelector } from "../src/sdk/quark-scope.ts";
import { serviceAddress } from "../src/sdk/routes.ts";
import { defineService } from "../src/sdk/service.ts";
import { defineSettings, Setting } from "../src/sdk/settings.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { useLive } from "../src/sdk/window/hooks.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { ConfirmModal } from "../src/ui/index.tsx";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { agentBridge, desktopBridge, matterConversation } from "./bridge-fixture.ts";
import { boxText, layoutStubs, messageBox, writeIn } from "./message-box-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";
import { waitingLines } from "./waiting-lines.ts";
import { quarkWindow } from "./window-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
// jsdom has no canvas, so the stage backdrop paints nothing here.
// Assigned rather than spied on: afterEach restores every spy.
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];
HTMLCanvasElement.prototype.toDataURL = () => "";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(async () => {}) },
  });
});

afterEach(async () => {
  delete window.matterAgent;
  forgetConversations();
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

/** Matter's agent on Claude, installed, signed in and connected. */
const INSTALLED: EngineView = {
  program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
  get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
  install: { state: "installed", version: "1" },
  signIn: { state: "idle" },
};
const READY: AgentView = {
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
    claude: INSTALLED,
    codex: INSTALLED,
  },
  session: {
    engine: "claude",
    auth: { state: "signedIn", label: "Claude Max" },
    connection: { state: "ready" },
    options: [],
    running: false,
    queued: [],
    approvals: [],
    questions: [],
    commands: [],
  },
};

/** Matter quit with these quarks' first windows open. */
const leftOpen = (...quarkIds: string[]) =>
  saveArea(started(quarkIds.map((quarkId) => quarkWindow(quarkId))));

async function render(element: ReactElement) {
  await act(async () => root.render(element));
}

async function click(button: Element | null) {
  if (!(button instanceof HTMLButtonElement)) throw new Error("button not found");
  await act(async () => button.click());
}

function radio(group: string, label: string) {
  const labels = container.querySelectorAll(`fieldset[aria-label="${group}"] label`);
  return [...labels].find((item) => item.textContent === label)?.querySelector("input") ?? null;
}

async function choose(group: string, label: string) {
  const input = radio(group, label);
  if (!input) throw new Error(`${group}: ${label} not found`);
  await act(async () => input.click());
}

function button(label: string) {
  return (
    [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(label)) ??
    null
  );
}

/** The menu named `label`: its button, which shows its value. */
const menu = (label: string) =>
  container.querySelector<HTMLButtonElement>(
    `button[aria-haspopup="listbox"][aria-label="${label}"]`,
  );
/** The open menu's options, by name. */
const menuNames = () =>
  [...container.querySelectorAll('[role="option"] .matter-menu-name')].map(
    (name) => name.textContent,
  );
/** Opens the menu named `label` and picks its option named `name`. */
async function pickFrom(label: string, name: string) {
  await click(menu(label));
  await click(
    [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (option) => option.querySelector(".matter-menu-name")?.textContent === name,
    ) ?? null,
  );
}

/** The button whose accessible name is `label`. */
function named(label: string) {
  return container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

function exactButton(label: string) {
  return (
    [...container.querySelectorAll("button")].find((item) => item.textContent === label) ?? null
  );
}

/** Matter's mark, the nucleus's button; a conversation has menu buttons of its own. */
const MARK = 'button[aria-haspopup="menu"][aria-label^="Matter"]';
/** Opens the nucleus's menu, where Settings, the quarks and Matter's status are. */
async function openMenu() {
  const mark = container.querySelector(MARK);
  if (mark?.getAttribute("aria-expanded") !== "true") await click(mark);
}
async function openSettings() {
  await openMenu();
  await click(container.querySelector('button[aria-label="Settings"]'));
}
async function status() {
  await openMenu();
  return container.querySelector<HTMLButtonElement>('button[aria-label^="Matter status:"]');
}

/** The palette's field, while it is open. */
const paletteField = () =>
  document.querySelector<HTMLInputElement>('.palette input[role="combobox"]');
/** The titles of a palette section's rows. */
const paletteOptions = (section: string) =>
  [...document.querySelectorAll('.palette [role="group"]')]
    .find((group) => group.querySelector(".palette-section-label")?.textContent === section)
    ?.querySelectorAll('[role="option"] .palette-title')
    .values()
    .map((title) => title.textContent)
    .toArray() ?? [];
const selectedOption = () =>
  document.querySelector('.palette [role="option"][aria-selected="true"] .palette-title')
    ?.textContent;
function press(target: Element | null, key: string) {
  target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}
/** The titles of the windows shown. */
const windowTitles = () =>
  [...container.querySelectorAll('[data-window-id] > [role="dialog"]')].map(
    (window) => window.getAttribute("aria-label") ?? "",
  );

/** The Settings sections the rail offers. */
const RAIL_BUTTONS = 'nav[aria-label="Settings sections"] button';
function railButton(label: string) {
  return (
    [...container.querySelectorAll<HTMLButtonElement>(RAIL_BUTTONS)].find(
      (item) => item.textContent === label,
    ) ?? null
  );
}

/** A quark's page in Settings, found by its name, as a person finds it now
 * the rail lists Matter's pages alone and Quarks lists each quark once. */
async function openQuarkPage(title: string) {
  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search settings"]');
  if (!search) throw new Error("Settings isn't open");
  await act(async () => change(search, title));
  await click(container.querySelector(`[role="option"][aria-label="${title} Quark"]`));
}

function tab(label: string) {
  return (
    [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (item) => item.textContent === label,
    ) ?? null
  );
}

/** A quark's tile in Matter's menu, by the name it shows. */
const tileOf = (name: string) =>
  [...container.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === name);

const selectedTab = () =>
  container.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? null;

function change(input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : input instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function bridge(
  initial: Omit<MatterState, "permissions"> & Partial<Pick<MatterState, "permissions">>,
  overrides: Parameters<typeof desktopBridge>[0] = {},
): DesktopBridge {
  return desktopBridge({
    // The app on a Mac: the device and the machine are one.
    platform: "darwin",
    machine: "darwin",
    state: async () => ({ permissions: { installations: {}, seeWindows: true }, ...initial }),
    setPermission: vi.fn(async () => {}),
    ...overrides,
  });
}

/** Matter losing every state a window follows: each watch is opened, then
 * lost once `refuse` lets it (at once unless a test holds it). */
function refusingWatches(desktop: DesktopBridge) {
  const listeners = new Set<Parameters<DesktopBridge["subscribeServices"]>[0]>();
  const refused = { watches: 0, refuse: async () => {} };
  desktop.subscribeServices = (listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  desktop.watch = async (quarkId, _service, _member, watch) => {
    refused.watches++;
    void (async () => {
      await refused.refuse();
      await new Promise((resolve) => setImmediate(resolve));
      for (const listener of listeners) listener({ quarkId, watch, lost: { message: "offline" } });
    })();
    return { ok: true };
  };
  return refused;
}

const workspace = () => defineService("workspace", { state: Schema.Struct({ n: Schema.Number }) });

function descriptor(): QuarkDescriptor {
  return {
    manifest: {
      id: "board",
      title: "Board",
      version: "0.1.0",
      kit: "2026.11.30.05",
      backend: { entry: "matter/backend.mjs" },
      renderer: "ui.js",
      window: { width: 980, height: 640 },
      views: ONE_SCREEN_VIEWS,
      icon: "icon.svg",
      description: "Inspect your status board.",
      operations: [],
    },
    installation: "board",
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: { kind: "folder", path: "/quarks/board" },
    rendererUrl: "app://matter/quarks/board/ui.js",
    iconUrl: "app://matter/quarks/board/icon.svg",
  };
}

/** A quark that draws two backgrounds and has no window, and Matter with it,
 * the saved background `backdrop`. */
function skiesDescriptor(): QuarkDescriptor {
  return {
    manifest: {
      id: "skies",
      title: "Skies",
      version: "0.1.0",
      kit: "2026.11.30.05",
      renderer: "ui.js",
      icon: "icon.svg",
      description: "Two skies.",
      backgrounds: [
        { name: "dawn", title: "Dawn" },
        { name: "night", title: "Night" },
      ],
      operations: [],
    },
    installation: "skies",
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: { kind: "folder", path: "/quarks/skies" },
    rendererUrl: "app://matter/quarks/skies/ui.js",
    iconUrl: "app://matter/quarks/skies/icon.svg",
  };
}
const skiesUi = async (): Promise<QuarkUiModule> => ({
  default: defineUi({
    backgrounds: {
      dawn: ({ clock }) => <p>{`dawn, a step every ${clock.ms} ms`}</p>,
      night: () => <p>night</p>,
    },
  }),
});
function backgroundBridge(backdrop: BackgroundRef): DesktopBridge {
  const { appearance } = appearanceSnapshot();
  return bridge(
    { quarks: [skiesDescriptor()], hostStatus: "ready" },
    { appearance: { snapshot: appearanceSnapshot({ appearance: { ...appearance, backdrop } }) } },
  );
}

describe("generic Matter shell", () => {
  it("keeps a second quark usable when one renderer fails and separates their settings and docs", async () => {
    const alpha = descriptor();
    alpha.manifest = {
      ...alpha.manifest,
      id: "alpha",
      title: "Alpha",
      window: { width: 980, height: 640 },
      views: ONE_SCREEN_VIEWS,
      description: "Alpha documentation",
      settingsPages: [{ id: "preferences", title: "Preferences" }],
    };
    alpha.rendererUrl = "app://matter/quarks/alpha/ui.js";
    alpha.installation = "alpha";
    const beta = descriptor();
    beta.manifest = {
      ...beta.manifest,
      id: "beta",
      title: "Beta",
      window: { width: 980, height: 640 },
      views: ONE_SCREEN_VIEWS,
      description: "Beta documentation",
    };
    beta.rendererUrl = "app://matter/quarks/beta/ui.js";
    const loadQuark = async (url: string): Promise<QuarkUiModule> => {
      if (url === beta.rendererUrl) throw new Error("Beta renderer failed");
      return {
        default: oneScreen({
          View: () => {
            const [count, setCount] = useState(0);
            return (
              <button type="button" onClick={() => setCount(count + 1)}>
                Alpha count {count}
              </button>
            );
          },
          settingsPages: { preferences: () => <div>Alpha preference form</div> },
        }),
      };
    };
    leftOpen("alpha");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [alpha, beta], hostStatus: "ready" })}
        loadQuark={loadQuark}
      />,
    );
    await act(async () => {});
    await click(button("Alpha count 0"));
    expect(container.textContent).toContain("Alpha count 1");
    await openSettings();
    await openQuarkPage("Beta");
    expect(container.textContent).toContain("Beta documentation");
    // A UI that didn't load says so on the quark's page, never what its code threw.
    expect(container.textContent).toContain("Beta's window doesn't work");
    expect(container.textContent).not.toContain("Beta renderer failed");
    await openQuarkPage("Alpha");
    expect(container.textContent).toContain("Alpha documentation");
    expect(container.textContent).not.toContain("Beta documentation");
    await click(tab("Settings"));
    expect(container.textContent).toContain("Alpha preference form");
  });

  it("a UI without a part quark.json names doesn't load: the quark's page says so, and its log says which", async () => {
    const quark = descriptor();
    quark.manifest = {
      ...quark.manifest,
      id: "alpha",
      title: "Alpha",
      window: { width: 980, height: 640 },
      views: ONE_SCREEN_VIEWS,
      settingsPages: [{ id: "account", title: "Account" }],
    };
    const shell = bridge({ quarks: [quark], hostStatus: "ready" });
    const logged: string[] = [];
    shell.quarkLogs.write = async (_quark, line) => {
      logged.push(line);
    };
    await render(
      <MatterApp
        bridge={shell}
        loadQuark={async () => ({ default: oneScreen({ View: () => <div>Alpha's window</div> }) })}
      />,
    );
    await act(async () => {});
    await openSettings();
    await openQuarkPage("Alpha");
    expect(container.textContent).toContain("Alpha's window doesn't work");
    expect(logged).toEqual([
      "Its UI failed: defineUi's settings pages are none, and quark.json names account",
    ]);
  });

  it("lists each quark once, on Quarks, the person's and Matter's own, and none in the rail beside Matter's pages", async () => {
    const own = { ...skiesDescriptor(), source: { kind: "matter" as const } };
    await render(
      <MatterApp bridge={bridge({ quarks: [descriptor(), own], hostStatus: "ready" })} />,
    );
    await openSettings();
    expect(
      [...container.querySelectorAll<HTMLButtonElement>(RAIL_BUTTONS)].map(
        (item) => item.textContent,
      ),
    ).toEqual([
      "You",
      "General",
      "Appearance",
      "Chat",
      "Dictation",
      "Connections",
      "Agent",
      "Schedules",
      "Allowed actions",
      "Quarks",
      "About",
    ]);
  });

  it("gives a quark without a UI no settings tab, since nothing could draw it", async () => {
    const headless = descriptor();
    const { renderer: _renderer, window: _window, ...manifest } = headless.manifest;
    headless.manifest = { ...manifest, id: "watcher", title: "Watcher" };
    delete headless.rendererUrl;
    await render(
      <MatterApp
        bridge={bridge({ quarks: [headless], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({ View: () => null }),
        })}
      />,
    );
    await act(async () => {});
    await openSettings();
    await openQuarkPage("Watcher");
    expect(
      [...container.querySelectorAll('[role="tab"]')].map((item) => item.textContent),
    ).not.toContain("Settings");
  });

  it("gives a quark with nothing to set no Settings tab, and one with a settings page that tab", async () => {
    const plain = descriptor();
    plain.manifest = {
      ...plain.manifest,
      id: "plain",
      title: "Plain",
      window: { width: 980, height: 640 },
      views: ONE_SCREEN_VIEWS,
    };
    plain.rendererUrl = "app://matter/quarks/plain/ui.js";
    const set = descriptor();
    set.manifest = {
      ...set.manifest,
      id: "set",
      title: "Set",
      window: { width: 980, height: 640 },
      views: ONE_SCREEN_VIEWS,
      settingsPages: [{ id: "form", title: "Form" }],
    };
    set.rendererUrl = "app://matter/quarks/set/ui.js";
    await render(
      <MatterApp
        bridge={bridge({ quarks: [plain, set], hostStatus: "ready" })}
        loadQuark={async (url) => ({
          default: url.includes("/plain/")
            ? oneScreen({ View: () => null })
            : oneScreen({ View: () => null, settingsPages: { form: () => <p>Set form</p> } }),
        })}
      />,
    );
    await act(async () => {});
    await openSettings();
    const tabs = () =>
      [...container.querySelectorAll('[role="tab"]')].map((item) => item.textContent);
    await openQuarkPage("Plain");
    expect(tabs()).toEqual(["Overview", "Log"]);
    await openQuarkPage("Set");
    await click(tab("Settings"));
    expect(container.textContent).toContain("Set form");
  });

  it("draws no tabs for a quark whose page is its Overview alone", async () => {
    const still = descriptor();
    const { backend: _backend, ...manifest } = still.manifest;
    still.manifest = { ...manifest, id: "still", title: "Still", description: "Quiet colours." };
    still.rendererUrl = "app://matter/quarks/still/ui.js";
    await render(
      <MatterApp
        bridge={bridge({ quarks: [still], hostStatus: "ready" })}
        loadQuark={async () => ({ default: oneScreen({ View: () => null }) })}
      />,
    );
    await act(async () => {});
    await openSettings();
    await openQuarkPage("Still");
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(container.textContent).toContain("Quiet colours.");
  });

  it("says on a quark's Overview what it is, in rows, and opens each guide in place, closed at first", async () => {
    const changed = descriptor();
    changed.manifest.guides = [
      { title: "Start a board", body: "Press **New board**." },
      { title: "Share it", body: "Send its link." },
    ];
    changed.source = {
      kind: "folder",
      path: "/quarks/board",
      upstream: {
        url: "https://example.com/quarks.git",
        ref: "main",
        commit: "c".repeat(40),
        tree: "t".repeat(40),
        version: "0.0.9",
        title: "Board",
      },
    };
    const shipped = descriptor();
    shipped.manifest = { ...shipped.manifest, id: "dial", title: "Dial", version: "2.1.0" };
    shipped.source = { kind: "matter" };
    await render(
      <MatterApp
        bridge={bridge({ quarks: [changed, shipped], hostStatus: "ready" })}
        loadQuark={async () => ({ default: oneScreen({ View: () => null }) })}
      />,
    );
    await act(async () => {});
    await openSettings();
    const value = (name: string) =>
      [...container.querySelectorAll("fieldset")]
        .find((each) => {
          const label = each.getAttribute("aria-labelledby");
          return label && document.getElementById(label)?.textContent === name;
        })
        ?.querySelector(".matter-setting-control")?.textContent;
    await openQuarkPage("Board");
    expect(value("Version")).toBe("0.1.0");
    expect(value("From")).toBe("Your version of Board 0.0.9");
    const guide = (title: string) =>
      [...container.querySelectorAll("button")].find((each) => each.textContent === title) ?? null;
    expect(guide("Start a board")?.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("Press New board.");
    await click(guide("Start a board"));
    expect(guide("Start a board")?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Press New board.");
    expect(container.textContent).not.toContain("Send its link.");
    await openQuarkPage("Dial");
    expect(value("Version")).toBe("2.1.0");
    expect(value("From")).toBe("Matter");
  });

  it("shows a quark's data folder on its Overview, which Show in Finder opens", async () => {
    const shown: string[] = [];
    const desktop = bridge({ quarks: [descriptor()], hostStatus: "ready" });
    const folder = "/Users/me/.matter/quarks/board";
    desktop.quarks.snapshot = async () => ({
      installed: [
        {
          id: "board",
          installation: "board",
          title: "Board",
          version: "0.1.0",
          summary: "Inspect your status board.",
          enabled: true,
          revision: "a".repeat(64),
          source: { kind: "folder", path: "/quarks/board" },
          dataFolder: folder,
        },
      ],
      building: [],
      failed: [],
    });
    desktop.showInFolder = async (path) => {
      shown.push(path);
    };
    await render(
      <MatterApp
        bridge={desktop}
        loadQuark={async () => ({ default: oneScreen({ View: () => null }) })}
      />,
    );
    await act(async () => {});
    await openSettings();
    await openQuarkPage("Board");
    await click(
      [...container.querySelectorAll("button")].find(
        (each) => each.textContent === "Show in Finder",
      ) ?? null,
    );
    expect(shown).toEqual([folder]);
  });

  it("gives each quark its own page, with its settings pages on its one Settings tab, each after the first under its title", async () => {
    const alpha = descriptor();
    alpha.manifest.settingsPages = [
      { id: "identity", title: "Identity" },
      { id: "board", title: "Catalog" },
    ];
    const beta = descriptor();
    beta.manifest = {
      ...beta.manifest,
      id: "aws",
      title: "AWS",
      window: { width: 980, height: 640 },
      views: ONE_SCREEN_VIEWS,
      settingsPages: [
        { id: "identity", title: "Identity" },
        { id: "aws", title: "Accounts" },
      ],
    };
    beta.rendererUrl = "app://matter/quarks/aws/ui.js";
    beta.installation = "aws";
    await render(
      <MatterApp
        bridge={bridge({ quarks: [alpha, beta], hostStatus: "ready" })}
        loadQuark={async (url) => {
          const name = url === beta.rendererUrl ? "AWS" : "Board";
          const fields = (page: string) => () => (
            <div>
              {name} {page} fields
            </div>
          );
          return {
            default: oneScreen({
              View: () => <div>{name} view</div>,
              settingsPages: Object.fromEntries(
                (name === "AWS" ? ["identity", "aws"] : ["identity", "board"]).map((page) => [
                  page,
                  fields(page),
                ]),
              ),
            }),
          };
        }}
      />,
    );
    await act(async () => {});
    await openSettings();
    // Each quark is listed once, on Quarks: the rail is Matter's pages.
    expect(
      [...container.querySelectorAll(RAIL_BUTTONS)].map((button) => button.textContent),
    ).toEqual([
      "You",
      "General",
      "Appearance",
      "Chat",
      "Dictation",
      "Connections",
      "Agent",
      "Schedules",
      "Allowed actions",
      "Quarks",
      "About",
    ]);
    await openQuarkPage("Board");
    expect([...container.querySelectorAll('[role="tab"]')].map((item) => item.textContent)).toEqual(
      ["Overview", "Settings", "Log"],
    );
    await click(tab("Settings"));
    expect(container.textContent).toContain("Board identity fields");
    expect(container.textContent).toContain("Board board fields");
    expect(container.textContent).not.toContain("AWS identity fields");
    const headings = () =>
      [...container.querySelectorAll('[role="tabpanel"] h3')].map((each) => each.textContent);
    // The first page goes on from the rows; the one after it is under its title.
    expect(headings()).toEqual(["Catalog"]);
    await openQuarkPage("AWS");
    await click(tab("Settings"));
    expect(container.textContent).toContain("AWS identity fields");
    expect(container.textContent).toContain("AWS aws fields");
    expect(headings()).toEqual(["Accounts"]);
  });

  it("a quark Matter ships, opened from the page it feeds, keeps Quarks chosen in the rail, where it is listed", async () => {
    const skies = descriptor();
    skies.source = { kind: "matter" };
    skies.manifest = {
      ...skies.manifest,
      id: "skies",
      title: "Skies",
      window: undefined,
      backgrounds: [{ name: "dawn", title: "Dawn" }],
    };
    await render(
      <MatterApp
        bridge={bridge({ quarks: [skies], hostStatus: "ready" })}
        loadQuark={async () => ({ default: defineUi({ backgrounds: { dawn: () => null } }) })}
      />,
    );
    await act(async () => {});
    await openSettings();
    await click(railButton("Appearance"));
    await click(container.querySelector('button[aria-label="Open Skies"]'));
    expect(container.querySelector(".settings-pane-title")?.textContent).toContain("Skies");
    expect(railButton("Quarks")?.getAttribute("aria-current")).toBe("page");
  });

  it("marks all a quark draws as its own, its dialogs included, and nothing of Matter's", async () => {
    const board = descriptor();
    board.manifest.settingsPages = [{ id: "catalog", title: "Catalog" }];
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [board], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => {
              const [asking, setAsking] = useState(false);
              return (
                <>
                  <button type="button" onClick={() => setAsking(true)}>
                    Forget the catalog
                  </button>
                  {asking && (
                    <ConfirmModal
                      title="Forget it?"
                      body="Board drops what it knows."
                      confirmLabel="Forget"
                      onConfirm={() => setAsking(false)}
                      onCancel={() => setAsking(false)}
                    />
                  )}
                </>
              );
            },
            settingsPages: { catalog: () => <p>Catalog fields</p> },
            Controller: () => <span>Board in the background</span>,
          }),
        })}
      />,
    );
    await act(async () => {});
    // The quark's CSS is scoped to this mark at build, so it reaches what is inside.
    const inside = (element: Element | null | undefined) => {
      if (!element) throw new Error("element not found");
      return element.closest(scopeSelector("board")) !== null;
    };
    const text = (words: string) =>
      [...document.body.querySelectorAll("*")].find(
        (element) => element.children.length === 0 && element.textContent === words,
      );
    expect(inside(button("Forget the catalog"))).toBe(true);
    expect(inside(text("Board in the background"))).toBe(true);
    await click(button("Forget the catalog"));
    expect(inside(text("Board drops what it knows."))).toBe(true);
    await click(
      [...document.body.querySelectorAll("button")].find((item) => item.textContent === "Cancel") ??
        null,
    );
    expect(inside(container.querySelector(MARK))).toBe(false);
    await openSettings();
    await openQuarkPage("Board");
    await click(tab("Settings"));
    expect(inside(text("Catalog fields"))).toBe(true);
    expect(inside(railButton("Quarks"))).toBe(false);
    expect(inside(tab("Settings"))).toBe(false);
  });

  it("draws a quark's dialog over its own window alone: the others stay usable, and Escape there leaves it", async () => {
    const quark = (id: string, title: string) => {
      const each = descriptor();
      each.manifest = { ...each.manifest, id, title, window: { width: 600, height: 400 } };
      each.installation = id;
      each.rendererUrl = `app://matter/quarks/${id}/ui.js`;
      return each;
    };
    const alpha = quark("alpha", "Alpha");
    const beta = quark("beta", "Beta");
    const AlphaView = () => {
      const [asking, setAsking] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setAsking(true)}>
            Forget Alpha
          </button>
          {asking && (
            <ConfirmModal
              title="Forget it?"
              body="Alpha drops what it knows."
              confirmLabel="Forget"
              onConfirm={() => setAsking(false)}
              onCancel={() => setAsking(false)}
            />
          )}
        </>
      );
    };
    const BetaView = () => {
      const [count, setCount] = useState(0);
      return (
        <button type="button" onClick={() => setCount(count + 1)}>
          Beta count {count}
        </button>
      );
    };
    leftOpen("alpha", "beta");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [alpha, beta], hostStatus: "ready" })}
        loadQuark={async (url) => ({
          default: oneScreen({
            View: url === alpha.rendererUrl ? AlphaView : BetaView,
          }),
        })}
      />,
    );
    await act(async () => {});
    await click(button("Forget Alpha"));
    const pressEscape = async (at: Element | null) =>
      act(async () => {
        at?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
    // Inert as Matter sets it: the attribute.
    const usable = (element: Element | null) => {
      if (!element) return false;
      return element.closest("[inert]") === null;
    };
    expect(container.textContent).toContain("Alpha drops what it knows.");
    // Alpha's own window waits on its dialog; Beta's, and Matter's mark, don't.
    expect(usable(button("Forget Alpha"))).toBe(false);
    expect(usable(button("Beta count 0"))).toBe(true);
    expect(usable(container.querySelector(MARK))).toBe(true);
    await click(button("Beta count 0"));
    expect(container.textContent).toContain("Beta count 1");
    await pressEscape(button("Beta count 1"));
    expect(container.textContent).toContain("Alpha drops what it knows.");
    await pressEscape(exactButton("Cancel"));
    expect(container.textContent).not.toContain("Alpha drops what it knows.");
    expect(usable(button("Forget Alpha"))).toBe(true);
  });

  it("leaves the focus in the window the person moved to when a quark's dialog closes in another", async () => {
    const quark = (id: string, title: string) => {
      const each = descriptor();
      each.manifest = { ...each.manifest, id, title, window: { width: 600, height: 400 } };
      each.installation = id;
      each.rendererUrl = `app://matter/quarks/${id}/ui.js`;
      return each;
    };
    const alpha = quark("alpha", "Alpha");
    const beta = quark("beta", "Beta");
    const AlphaView = () => {
      const [asks, setAsks] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setAsks(1)}>
            Ask Alpha
          </button>
          {asks > 0 && (
            <ConfirmModal
              title="First?"
              body="Alpha asks once."
              confirmLabel="Ask again"
              onConfirm={() => setAsks(2)}
              onCancel={() => setAsks(0)}
            />
          )}
          {asks > 1 && (
            <ConfirmModal
              title="Second?"
              body="Alpha asks twice."
              confirmLabel="Done"
              onConfirm={() => setAsks(1)}
              onCancel={() => setAsks(1)}
            />
          )}
        </>
      );
    };
    leftOpen("alpha", "beta");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [alpha, beta], hostStatus: "ready" })}
        loadQuark={async (url) => ({
          default: oneScreen({
            View:
              url === alpha.rendererUrl ? AlphaView : () => <button type="button">In Beta</button>,
          }),
        })}
      />,
    );
    await act(async () => {});
    // Clicking a button in Matter's window focuses it first, which jsdom's click doesn't.
    const press = async (target: HTMLButtonElement | null) => {
      await act(async () => target?.focus());
      await click(target);
    };
    await press(button("Ask Alpha"));
    await press(exactButton("Ask again"));
    expect(container.textContent).toContain("Alpha asks twice.");
    // The person goes to Beta while Alpha's second dialog closes on its own.
    const inBeta = exactButton("In Beta");
    await act(async () => inBeta?.focus());
    await click(exactButton("Done"));
    await act(async () => {});
    expect(container.textContent).not.toContain("Alpha asks twice.");
    expect(document.activeElement).toBe(inBeta);
  });

  it("opens a quark's page where the quark asks and marks the pages its backend says need setup", async () => {
    const board = descriptor();
    board.manifest.settingsPages = [
      { id: "identity", title: "Identity" },
      { id: "board", title: "Catalog" },
    ];
    board.setup = [{ page: "board", label: "No catalog yet", detail: "Board needs one." }];
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [board], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: ({ client }) => (
              <>
                <button type="button" onClick={() => client.openSettings("board")}>
                  Set up the catalog
                </button>
              </>
            ),
            settingsPages: {
              identity: () => <div>identity fields</div>,
              board: () => <div>board fields</div>,
            },
          }),
        })}
      />,
    );
    await act(async () => {});
    const scrolled: (string | null)[] = [];
    const scroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.getAttribute("aria-label"));
    };
    await click(button("Set up the catalog"));
    expect(selectedTab()).toBe("Settings");
    expect(container.textContent).toContain("board fields");
    // The tab opens at the page the quark asked for.
    expect(scrolled).toEqual(["Catalog"]);
    // A mark on the tab, which says why.
    const mark = (item: Element | null) =>
      item?.querySelector('[role="img"]')?.getAttribute("aria-label") ?? null;
    expect(mark(tab("Settings"))).toBe("No catalog yet");
    // The quark's window carries a card naming the quark and what its backend said.
    const card = exactButton("Set up")?.closest('[role="status"]');
    expect(card?.textContent).toContain("Board");
    expect(card?.textContent).toContain("No catalog yet");
    expect(card?.textContent).toContain("Board needs one.");
    await click(tab("Overview"));
    await click(exactButton("Set up"));
    expect(selectedTab()).toBe("Settings");
    expect(scrolled).toEqual(["Catalog", "Catalog"]);
    HTMLElement.prototype.scrollIntoView = scroll;
  });

  /** Board with Code's three settings pages, each waiting on a first state
   * of its own that the test sends (`arrive`); its window's buttons ask for
   * each page. Each scroll is recorded with whether Connections had drawn
   * its view then. */
  async function pagesThatWait() {
    const board = descriptor();
    board.manifest.settingsPages = [
      { id: "connections", title: "Connections" },
      { id: "guides", title: "Review guides" },
      { id: "storage", title: "Storage" },
    ];
    const arrivals = new Map<string, () => void>();
    const states = new Map(
      board.manifest.settingsPages.map(({ id }) => [
        id,
        new Promise<void>((resolve) => arrivals.set(id, resolve)),
      ]),
    );
    const Waits = ({ page }: { page: string }) => {
      use(states.get(page) ?? Promise.resolve());
      return <div>{page} fields</div>;
    };
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [board], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: ({ client }) => (
              <>
                {["connections", "guides", "storage"].map((page) => (
                  <button key={page} type="button" onClick={() => client.openSettings(page)}>
                    Open {page}
                  </button>
                ))}
              </>
            ),
            settingsPages: {
              connections: () => <Waits page="connections" />,
              guides: () => <Waits page="guides" />,
              storage: () => <Waits page="storage" />,
            },
          }),
        })}
      />,
    );
    await act(async () => {});
    const scrolled: { to: string | null; above: boolean }[] = [];
    const scroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push({
        to: this.getAttribute("aria-label"),
        above: container.textContent?.includes("connections fields") ?? false,
      });
    };
    onTestFinished(() => {
      HTMLElement.prototype.scrollIntoView = scroll;
    });
    /** Sends `pages` their first state, and waits for them to draw it. */
    const arrive = async (...pages: string[]) => {
      await act(async () => {
        for (const page of pages) arrivals.get(page)?.();
      });
      for (const page of pages)
        await vi.waitFor(() => expect(container.textContent).toContain(`${page} fields`));
    };
    return { scrolled, arrive };
  }

  it("keeps a page the quark asks for in view as the pages above it draw, once for pages drawn together", async () => {
    const { scrolled, arrive } = await pagesThatWait();
    await click(button("Open storage"));
    expect(scrolled).toEqual([{ to: "Storage", above: false }]);
    await arrive("connections", "guides", "storage");
    // Drawn, the pages above push Storage down: it is brought back into view, once.
    expect(scrolled).toEqual([
      { to: "Storage", above: false },
      { to: "Storage", above: true },
    ]);
  });

  it("brings in the first page when it is asked for, and a page asked for again", async () => {
    const { scrolled, arrive } = await pagesThatWait();
    await click(button("Open connections"));
    expect(scrolled.map(({ to }) => to)).toEqual(["Connections"]);
    await arrive("connections", "guides", "storage");
    scrolled.length = 0;
    // Asked again while Settings shows it, as after the person scrolled away.
    await click(button("Open connections"));
    expect(scrolled.map(({ to }) => to)).toEqual(["Connections"]);
    await click(button("Open storage"));
    await click(button("Open storage"));
    expect(scrolled.map(({ to }) => to)).toEqual(["Connections", "Storage", "Storage"]);
  });

  it("stops bringing a page in once the person scrolls or grabs the scrollbar, and a page below it never does", async () => {
    const { scrolled, arrive } = await pagesThatWait();
    await click(button("Open guides"));
    expect(scrolled.map(({ to }) => to)).toEqual(["Review guides"]);
    // Storage, below it, draws: Review guides doesn't move.
    await arrive("storage");
    expect(scrolled.map(({ to }) => to)).toEqual(["Review guides"]);
    // The person grabs the scrollbar, a press on the scrolling pane itself:
    // Connections drawing above leaves them where they are.
    await act(async () => {
      container
        .querySelector('[aria-label="Storage"]')
        ?.closest(".settings-content")
        ?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    await arrive("connections");
    expect(scrolled.map(({ to }) => to)).toEqual(["Review guides"]);
    // Asked again, it comes in; then the person scrolls with the wheel, and
    // the page drawing next leaves them where they are.
    await click(button("Open guides"));
    expect(scrolled.map(({ to }) => to)).toEqual(["Review guides", "Review guides"]);
    await act(async () => {
      container
        .querySelector('[aria-label="Storage"]')
        ?.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 120 }));
    });
    await arrive("guides");
    expect(scrolled.map(({ to }) => to)).toEqual(["Review guides", "Review guides"]);
  });

  it("a window and a setup need open the same settings row, and an unknown row is refused coded", async () => {
    const settings = defineSettings({
      server: Setting.text({ title: "Server", help: "Where Board reads.", default: "" }),
      other: Setting.text({ title: "Other", help: "Another row.", default: "" }),
      missing: Setting.text({ title: "Missing", help: "Not listed.", default: "" }),
    });
    const board = descriptor();
    board.manifest.settingRows = [
      { key: "server", kind: "text", title: "Server", help: "Where Board reads.", default: "" },
      { key: "other", kind: "text", title: "Other", help: "Another row.", default: "" },
    ];
    board.setup = [{ setting: "server", label: "Choose a server" }];
    let client: import("../src/sdk/contracts.ts").QuarkClient | undefined;
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [board], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: (props) => {
              client = props.client;
              return (
                <button
                  type="button"
                  onClick={() => props.client.openSettings({ setting: settings.server })}
                >
                  Choose server
                </button>
              );
            },
          }),
        })}
      />,
    );
    await act(async () => {});
    const card = exactButton("Set up")?.closest('[role="status"]');
    expect(card?.textContent).toContain("Choose a server");
    await click(exactButton("Choose server"));
    const rowNamed = (name: string) =>
      [...container.querySelectorAll("fieldset")].find((each) => {
        const label = each.getAttribute("aria-labelledby");
        return label && document.getElementById(label)?.textContent === name;
      });
    const row = () => rowNamed("Server");
    expect(row()).toBeDefined();
    expect(selectedTab()).toBe("Settings");
    expect(document.activeElement).toBe(row());
    await click(tab("Overview"));
    await click(exactButton("Set up"));
    expect(selectedTab()).toBe("Settings");
    expect(document.activeElement).toBe(row());
    expect(() => client?.openSettings({ setting: settings.missing })).toThrowError(NotListed);
    expect(selectedTab()).toBe("Settings");
    expect(document.activeElement).toBe(row());
    // A row with no need is marked where the person lands, as one with a need is.
    expect(row()?.getAttribute("aria-current")).toBe("true");
    await act(async () => client?.openSettings({ setting: settings.other }));
    expect(document.activeElement).toBe(rowNamed("Other"));
    expect(rowNamed("Other")?.getAttribute("aria-current")).toBe("true");
    expect(row()?.hasAttribute("aria-current")).toBe(false);
  });

  it("keeps what a quark's window holds while its setup card comes and goes", async () => {
    const board = descriptor();
    board.manifest.settingsPages = [{ id: "board", title: "Catalog" }];
    const shell = bridge({ quarks: [board], hostStatus: "ready" });
    let publish: (state: MatterState) => void = () => {};
    shell.subscribe = vi.fn((listener) => {
      publish = listener;
      return () => {};
    });
    /** Matter's state as the quark's backend changes what it needs. */
    const needing = (setup: QuarkDescriptor["setup"]) =>
      act(async () =>
        publish({
          quarks: [setup ? { ...board, setup } : board],
          hostStatus: "ready",
          permissions: { installations: {}, seeWindows: true },
        }),
      );
    leftOpen("board");
    await render(
      <MatterApp
        bridge={shell}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => {
              const [draft, setDraft] = useState("");
              return (
                <input
                  aria-label="Draft"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
              );
            },
            settingsPages: { board: () => null },
          }),
        })}
      />,
    );
    await act(async () => {});
    const draft = () => container.querySelector<HTMLInputElement>('input[aria-label="Draft"]');
    const field = draft();
    if (!field) throw new Error("No draft field");
    await act(async () => change(field, "half a thought"));
    await needing([{ page: "board", label: "No catalog yet" }]);
    expect(container.textContent).toContain("Finish setting up Board");
    expect(draft()?.value).toBe("half a thought");
    await needing(undefined);
    expect(container.textContent).not.toContain("Finish setting up Board");
    expect(draft()?.value).toBe("half a thought");
  });

  it("draws a quark's allowed actions on its page and in the whole list, held off until what they need is set", async () => {
    const board = descriptor();
    board.manifest.settingsPages = [{ id: "identity", title: "Identity" }];
    board.manifest.permissions = [
      { id: "tunnels", title: "Open tunnels" },
      { id: "pg-creds", title: "Get database credentials" },
    ];
    const operation = {
      description: "For agents",
      service: "board.agent",
      inputSchema: { type: "object" as const },
    };
    board.manifest.operations = [
      {
        ...operation,
        name: "open",
        member: "open",
        title: "Open a tunnel",
        effect: "write",
        permission: "tunnels",
      },
      { ...operation, name: "query", member: "query", title: "Query Postgres", effect: "write" },
      { ...operation, name: "list", member: "list", title: "Browse the catalog", effect: "read" },
    ];
    board.setup = [{ page: "identity", label: "Needs a Vault username", holds: ["pg-creds"] }];
    const desktop = bridge({
      quarks: [board],
      hostStatus: "ready",
      permissions: { installations: { board: { tunnels: true } }, seeWindows: true },
    });
    await render(
      <MatterApp
        bridge={desktop}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <div>board view</div>,
            settingsPages: { identity: () => <div>identity fields</div> },
          }),
        })}
      />,
    );
    await act(async () => {});
    await openSettings();
    await openQuarkPage("Board");
    // A need only an allowed action has shows on that action alone, not as the quark's Set up.
    expect(container.textContent).not.toContain("Needs a Vault username");
    await click(tab("Allowed actions"));
    const toggle = (label: string) =>
      container.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${label}"]`);
    expect(toggle("Open tunnels")?.getAttribute("aria-checked")).toBe("true");
    expect(toggle("Get database credentials")?.disabled).toBe(true);
    // A permission with one tool doesn't repeat that tool's name under itself.
    expect(container.textContent).not.toContain("Open a tunnel");
    expect(container.textContent).toContain("Needs a Vault username");
    await click(toggle("Open tunnels"));
    expect(desktop.setPermission).toHaveBeenCalledWith("board", "r1", "tunnels", false);
    await click(exactButton("Settings →"));
    expect(selectedTab()).toBe("Settings");
    // Its tools: those an allowed action covers under its name, said once,
    // with whether it is on, a press from its switch; one that can make
    // changes says so; one that only reads is its title alone.
    await click(tab("Tools"));
    const row = (name: string) =>
      [...container.querySelectorAll("fieldset")].find((each) => {
        const label = each.getAttribute("aria-labelledby");
        return label && document.getElementById(label)?.textContent === name;
      });
    const group = (name: string) =>
      container.querySelector(`section[aria-label="${name}"]`)?.textContent;
    expect(group("Always available")).toBe(
      "Always availableQuery PostgresCan make changesBrowse the catalog",
    );
    expect(group("Open tunnels")).toBe("Open tunnelsOnOpen a tunnelCan make changes");
    expect(row("Query Postgres")?.textContent).toBe("Query PostgresCan make changes");
    expect(row("Browse the catalog")?.textContent).toBe("Browse the catalog");
    expect(container.textContent?.match(/Open tunnels/g)).toHaveLength(1);
    await click(named("Open tunnels: on, in Allowed actions"));
    expect(selectedTab()).toBe("Allowed actions");
    expect(document.activeElement).toBe(row("Open tunnels"));
    // The whole list: Matter's own first, then the quark's, as on its page.
    await click(tab("Allowed actions"));
    await click(exactButton("All allowed actions →"));
    expect(toggle("Let agents see Matter's windows")?.getAttribute("aria-checked")).toBe("true");
    expect(toggle("Open tunnels")?.getAttribute("aria-checked")).toBe("true");
    expect(toggle("Get database credentials")?.disabled).toBe(true);
    await click(exactButton("Settings →"));
    expect(selectedTab()).toBe("Settings");
  });

  it("draws each quark's icon in Matter's menu from its own package", async () => {
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={vi.fn(() => new Promise<QuarkUiModule>(() => {}))}
      />,
    );
    await openMenu();
    // Its tile asks for the quark's own icon.
    const tile = [...container.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent === "Board",
    );
    expect(tile?.innerHTML).toContain("app://matter/quarks/board/icon.svg");
  });

  it.each([
    { platform: "darwin", key: "Meta", held: "metaKey", label: "⌘,", other: "Control" },
    { platform: "linux", key: "Control", held: "ctrlKey", label: "Ctrl+,", other: "Meta" },
    { platform: "win32", key: "Control", held: "ctrlKey", label: "Ctrl+,", other: "Meta" },
  ] as const)(
    "holds $key for its shortcuts on $platform",
    async ({ platform, key, held, label, other }) => {
      // A window is up: the menu opens and closes as the person asks.
      leftOpen("board");
      await render(
        <MatterApp
          bridge={{ ...bridge({ quarks: [descriptor()], hostStatus: "ready" }), platform }}
          loadQuark={async () => ({ default: oneScreen({ View: () => <div>board view</div> }) })}
        />,
      );
      const press = (type: "keydown" | "keyup", init: KeyboardEventInit) =>
        act(async () => {
          window.dispatchEvent(new KeyboardEvent(type, init));
        });
      const tapTwice = async (tapped: string) => {
        for (const _tap of [1, 2]) {
          await press("keydown", { key: tapped });
          await press("keyup", { key: tapped });
        }
      };
      // The other system's key does nothing.
      await press("keydown", {
        key: ",",
        metaKey: held !== "metaKey",
        ctrlKey: held !== "ctrlKey",
      });
      expect(railButton("Appearance")).toBeNull();
      await tapTwice(other);
      expect(container.querySelector('[role="menu"]')).toBeNull();
      // Its own key, tapped twice, opens the menu, whose Settings names its shortcut.
      await tapTwice(key);
      await act(async () => named("Settings")?.focus());
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(`Settings${label}`);
      expect(named("Settings")?.getAttribute("aria-keyshortcuts")).toBe(`${key}+,`);
      expect(named("Settings")?.title).toBe("");
      await press("keydown", { key: ",", [held]: true });
      expect(railButton("Appearance")).not.toBeNull();
    },
  );

  it("applies an appearance change to the whole window and saves it", async () => {
    const desktop = bridge({ quarks: [], hostStatus: "ready" });
    const save = vi.spyOn(desktop.appearance, "save");
    await render(<MatterApp bridge={desktop} />);
    await openSettings();
    await click(railButton("Appearance"));
    // Light chooses that side's first theme.
    await choose("Dark or light", "Light");
    expect(menu("Theme")?.textContent).toBe("Catppuccin Latte");
    await choose("Density", "Compact");
    const root = document.documentElement;
    expect(root.dataset.mode).toBe("light");
    expect(root.dataset.density).toBe("compact");
    expect(root.style.getPropertyValue("--matter-window")).toBe(
      desktop.appearance.snapshot.themes[1]?.palette.background,
    );
    expect(save).toHaveBeenLastCalledWith({
      ...appearanceSnapshot().appearance,
      theme: "catppuccin-latte",
      // Turned light, the dark theme it leaves is kept for turning back.
      otherTheme: "tokyo-night",
      density: "compact",
    });
  });

  it("says each look an agent chose, whose Undo saves the look from before that change", async () => {
    let told: ((before: Appearance) => void) | undefined;
    const desktop = bridge(
      { quarks: [], hostStatus: "ready" },
      {
        appearance: {
          onAgentChange: (listener) => {
            told = listener;
            return () => {};
          },
        },
      },
    );
    const save = vi.spyOn(desktop.appearance, "save");
    await render(<MatterApp bridge={desktop} />);
    const start = appearanceSnapshot().appearance;
    const lighter = { ...start, theme: "catppuccin-latte", otherTheme: "tokyo-night" };
    // Two quick changes: each says so, with its own Undo.
    await act(async () => {
      told?.(start);
      told?.(lighter);
      await new Promise((turn) => setTimeout(turn, 0));
    });
    const undos = () =>
      [...document.querySelectorAll<HTMLButtonElement>("[data-sonner-toast] button")].filter(
        (each) => each.textContent === "Undo",
      );
    expect(document.body.textContent).toContain("Look changed");
    expect(undos()).toHaveLength(2);
    // The newest goes back one; the oldest, to the look before both.
    await click(undos()[0] ?? null);
    expect(save).toHaveBeenLastCalledWith(lighter);
    await click(undos().at(-1) ?? null);
    expect(save).toHaveBeenLastCalledWith(start);
    await act(async () => {
      toast.dismiss();
    });
  });

  it("sets the glass from a preset or its sliders", async () => {
    const desktop = bridge({ quarks: [], hostStatus: "ready" });
    const save = vi.spyOn(desktop.appearance, "save");
    await render(<MatterApp bridge={desktop} />);
    await openSettings();
    await click(railButton("Appearance"));
    const root = document.documentElement;
    await pickFrom("Glass", "Soft wash");
    expect(root.style.getPropertyValue("--matter-glass-blur")).toBe("18px");
    expect(save).toHaveBeenLastCalledWith({
      ...appearanceSnapshot().appearance,
      glass: { blur: 18, brightness: 1, saturation: 1.25, density: 0.68 },
    });
    expect(root.style.getPropertyValue("--matter-glass-density")).toBe("68%");
    // A slider paints as it moves and saves once it rests; it makes the glass Custom.
    await click(button("Advanced"));
    vi.useFakeTimers();
    const blur = container.querySelector<HTMLInputElement>('input[aria-label="Blur"]');
    await act(async () => change(blur as HTMLInputElement, "3"));
    expect(root.style.getPropertyValue("--matter-glass-blur")).toBe("3px");
    expect(menu("Glass")?.textContent).toBe("Custom");
    const before = save.mock.calls.length;
    await act(async () => vi.advanceTimersByTime(300));
    expect(save).toHaveBeenCalledTimes(before + 1);
    vi.useRealTimers();
    const density = container.querySelector<HTMLInputElement>('input[aria-label="Tint"]');
    await act(async () => change(density as HTMLInputElement, "0.3"));
    expect(root.style.getPropertyValue("--matter-glass-density")).toBe("30%");
  });

  it("Solid glass is the window's full colour with no blur, so nothing behind shows", async () => {
    const desktop = bridge({ quarks: [], hostStatus: "ready" });
    const save = vi.spyOn(desktop.appearance, "save");
    await render(<MatterApp bridge={desktop} />);
    await openSettings();
    await click(railButton("Appearance"));
    const root = document.documentElement;
    expect(root.hasAttribute("data-glass")).toBe(true);
    await pickFrom("Glass", "Solid");
    expect(menu("Glass")?.textContent).toBe("Solid");
    expect(root.style.getPropertyValue("--matter-glass-density")).toBe("100%");
    expect(root.style.getPropertyValue("--matter-glass-blur")).toBe("0px");
    // Not glass: a quark's view keeps its solid colours too (glass.css).
    expect(root.hasAttribute("data-glass")).toBe(false);
    expect(save).toHaveBeenLastCalledWith({
      ...appearanceSnapshot().appearance,
      glass: { blur: 0, brightness: 1, saturation: 1, density: 1 },
    });
  });

  it("offers None and the backgrounds quarks draw, draws the chosen one in its quark's scope, and saves a pick", async () => {
    const desktop = backgroundBridge({ quark: "skies", name: "dawn" });
    const save = vi.spyOn(desktop.appearance, "save");
    await render(<MatterApp bridge={desktop} loadQuark={skiesUi} />);
    await act(async () => {});
    const stage = () => container.querySelector(`.matter-stage ${scopeSelector("skies")}`);
    expect(stage()?.textContent).toBe("dawn, a step every 125 ms");
    await openSettings();
    await click(railButton("Appearance"));
    expect(menu("Background")?.textContent).toBe("Dawn");
    await pickFrom("Background", "Night");
    expect(save).toHaveBeenLastCalledWith({
      ...appearanceSnapshot().appearance,
      backdrop: { quark: "skies", name: "night" },
    });
    expect(stage()?.textContent).toBe("night");
    await pickFrom("Background", "None");
    expect(save).toHaveBeenLastCalledWith({
      ...appearanceSnapshot().appearance,
      backdrop: null,
    });
    expect(stage()).toBeNull();
  });

  it("sizes the galaxy in the title bar on a slider among the other choices, drawn as it moves and saved once it rests", async () => {
    const desktop = bridge({ quarks: [], hostStatus: "ready" });
    const save = vi.spyOn(desktop.appearance, "save");
    await render(<MatterApp bridge={desktop} />);
    await openSettings();
    await click(railButton("Appearance"));
    const size = container.querySelector<HTMLInputElement>('input[aria-label="Galaxy size"]');
    expect([size?.min, size?.max, size?.value]).toEqual(["48", "90", "48"]);
    // The mark takes the pointer as wide as its shapes.
    const mark = () => container.querySelector<HTMLElement>(MARK)?.style.width;
    expect(mark()).toBe("51px");
    vi.useFakeTimers();
    const before = save.mock.calls.length;
    await act(async () => change(size as HTMLInputElement, "70"));
    expect(mark()).toBe("75px");
    expect(save).toHaveBeenCalledTimes(before);
    await act(async () => vi.advanceTimersByTime(300));
    vi.useRealTimers();
    expect(save).toHaveBeenLastCalledWith({
      ...appearanceSnapshot().appearance,
      mark: { size: 70 },
    });
  });

  it("leaves the stage plain, and says so, when no quark draws the saved background", async () => {
    await render(
      <MatterApp bridge={backgroundBridge({ quark: "gone", name: "sky" })} loadQuark={skiesUi} />,
    );
    await act(async () => {});
    expect(container.querySelector(`.matter-stage ${scopeSelector("skies")}`)).toBeNull();
    await openSettings();
    await click(railButton("Appearance"));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    // The menu shows what was chosen, which none of its options is.
    await click(menu("Background"));
    expect(container.querySelector('[role="option"][aria-selected="true"]')).toBeNull();
  });

  it("takes a background that throws down to the plain stage, and says so", async () => {
    const throwing: typeof skiesUi = async () => ({
      default: defineUi({
        backgrounds: {
          dawn: () => {
            throw new Error("no canvas here");
          },
          night: () => null,
        },
      }),
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await render(
      <MatterApp
        bridge={backgroundBridge({ quark: "skies", name: "dawn" })}
        loadQuark={throwing}
      />,
    );
    await act(async () => {});
    expect(container.querySelector(`.matter-stage ${scopeSelector("skies")}`)).toBeNull();
    await openSettings();
    await click(railButton("Appearance"));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "The background you chose isn't available.",
    );
  });

  it("takes a background that throws on a later step down to the plain stage, and says so", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const stepping: typeof skiesUi = async () => ({
      default: defineUi({
        backgrounds: {
          dawn: ({ clock }) => {
            useEffect(
              () =>
                clock.subscribe(() => {
                  throw new Error("lost a step");
                }),
              [clock],
            );
            return <p>dawn</p>;
          },
          night: () => null,
        },
      }),
    });
    await render(
      <MatterApp
        bridge={backgroundBridge({ quark: "skies", name: "dawn" })}
        loadQuark={stepping}
      />,
    );
    await act(async () => {});
    const stage = () => container.querySelector(`.matter-stage ${scopeSelector("skies")}`);
    expect(stage()?.textContent).toBe("dawn");
    await act(async () => vi.advanceTimersByTime(300));
    vi.useRealTimers();
    expect(stage()).toBeNull();
    await openSettings();
    await click(railButton("Appearance"));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "The background you chose isn't available.",
    );
  });

  it("shows on Appearance the quark Matter comes with that brings its backgrounds, with its switch", async () => {
    const own = { ...skiesDescriptor(), source: { kind: "matter" as const } };
    const desktop = bridge({ quarks: [own], hostStatus: "ready" });
    const turned: [string, boolean][] = [];
    desktop.quarks = {
      ...desktop.quarks,
      setEnabled: async (id, enabled) => {
        turned.push([id, enabled]);
        return { ok: true, quarks: { installed: [], building: [], failed: [] } };
      },
    };
    await render(<MatterApp bridge={desktop} loadQuark={skiesUi} />);
    await openSettings();
    await click(railButton("Appearance"));
    await click(container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Skies"]'));
    expect(turned).toEqual([["skies", false]]);
    await click(named("Open Skies"));
    expect(container.textContent).toContain("Two skies.");
  });

  it("names each background's quark once more than one quark offers backgrounds", async () => {
    const other = skiesDescriptor();
    other.manifest = {
      ...other.manifest,
      id: "auroras",
      title: "Auroras",
      backgrounds: [{ name: "green", title: "Green" }],
    };
    other.installation = "auroras";
    const desktop = backgroundBridge({ quark: "skies", name: "dawn" });
    desktop.state = async () => ({
      quarks: [skiesDescriptor(), other],
      hostStatus: "ready",
      permissions: { installations: {}, seeWindows: true },
    });
    await render(<MatterApp bridge={desktop} loadQuark={skiesUi} />);
    await openSettings();
    await click(railButton("Appearance"));
    expect(menu("Background")?.textContent).toBe("Dawn · Skies");
    await click(menu("Background"));
    expect(menuNames()).toContain("Green · Auroras");
  });

  it("picks a font with titles of its own", async () => {
    await render(<MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} />);
    await openSettings();
    await click(railButton("Appearance"));
    await click(menu("Font"));
    // Each font in its group, in its own face.
    const pixel = container.querySelector('[role="group"][aria-label="Pixel titles"]');
    const option = [...(pixel?.querySelectorAll<HTMLElement>(".matter-menu-name") ?? [])].find(
      (name) => name.textContent === "Pixelify Sans titles",
    );
    expect(option?.style.fontFamily).toContain("Pixelify Sans");
    await click(option?.closest("button") ?? null);
    const root = document.documentElement;
    expect(root.style.getPropertyValue("--matter-font")).toContain('"Space Grotesk"');
    expect(root.style.getPropertyValue("--matter-font-display")).toContain('"Pixelify Sans"');
    expect(root.style.getPropertyValue("--matter-font-mono")).toContain('"Space Mono"');
  });

  it("lists Appearance's themes one side at a time, and keeps the open page", async () => {
    await render(<MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} />);
    await openSettings();
    await click(railButton("Appearance"));
    // The chosen theme is dark, so its menu has the dark ones.
    await click(menu("Theme"));
    expect(menuNames()).toEqual(["Tokyo Night"]);
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    await choose("Dark or light", "Light");
    await click(menu("Theme"));
    expect(menuNames()).toEqual(["Catppuccin Latte"]);
    await click(container.querySelector('button[aria-label="Close Settings"]'));
    await openSettings();
    expect(railButton("Appearance")?.getAttribute("aria-current")).toBe("page");
  });

  it("keeps windows out of sight while the first open runs", async () => {
    leftOpen("board");
    const first = bridge(
      { quarks: [descriptor()], hostStatus: "ready" },
      { onboarding: { snapshot: { step: "agent", greeted: false } } },
    );
    await render(<MatterApp bridge={first} />);
    await act(async () => {});
    const board = container.querySelector('[role="dialog"][aria-label="Board"]');
    expect(board).not.toBeNull();
    expect(board?.closest("[hidden]")).not.toBeNull();
  });

  it("keeps pending install notices and toasts until the welcome is over", async () => {
    const first = bridge(
      { quarks: [], hostStatus: "ready" },
      { onboarding: { snapshot: { step: "agent", greeted: true } } },
    );
    first.quarks = {
      ...first.quarks,
      snapshot: async () => ({
        installed: [],
        building: [],
        failed: [
          {
            id: "old-install",
            source: { kind: "folder", path: "/work/old" },
            quark: "old",
            title: "Old quark",
            kind: "install",
            by: "agent",
            reason: "Needs changes for this Matter",
            problem: { code: "QUARK_NEEDS_UPDATE", message: "Needs changes for this Matter" },
          },
        ],
      }),
    };
    await render(<MatterApp bridge={first} />);
    await act(async () => {
      toast.error("Pending failure", { duration: Infinity });
    });
    expect(document.body.textContent).not.toContain("Old quark");
    expect(container.querySelector('section[aria-label^="Notifications"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Pending failure");
    await click(exactButton("Later"));
    expect(document.body.textContent).toContain("Old quark");
    // The toaster shows a toast made before it was drawn one timer turn after
    // it mounts (sonner's own `setTimeout`), which the click's `act` may end before.
    await act(async () => new Promise((turn) => setTimeout(turn, 0)));
    expect(document.body.textContent).toContain("Pending failure");
    await act(async () => {
      toast.dismiss();
    });
  });

  it("keeps Settings usable with no installed quarks", async () => {
    await render(<MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} />);
    await act(async () => {});

    await openMenu();
    expect(container.querySelector('button[aria-label="Settings"]')).not.toBeNull();
    expect(button("Ask Matter to make a quark")).not.toBeNull();
  });

  it("shows a contained renderer failure without losing shell navigation", async () => {
    const loadQuark = vi.fn<() => Promise<QuarkUiModule>>(async () => {
      throw new Error("renderer module rejected");
    });
    leftOpen("board");
    const shell = bridge({ quarks: [descriptor()], hostStatus: "ready" });
    const logged: [string, string][] = [];
    shell.quarkLogs.write = async (quark, line) => {
      logged.push([quark, line]);
    };
    await render(<MatterApp bridge={shell} loadQuark={loadQuark} />);
    await act(async () => {});

    expect(container.textContent).not.toContain("renderer module rejected");
    // Why it didn't load is its quark's log's, where agents read it.
    expect(logged).toContainEqual([
      descriptor().manifest.id,
      expect.stringContaining("renderer module rejected"),
    ]);
    expect(container.textContent).toContain("couldn't load");
    // The status says which window something is wrong with.
    expect((await status())?.textContent).toContain("Board");
    expect(container.querySelector('button[aria-label="Settings"]')).not.toBeNull();
  });

  it("reports a renderer that has not hydrated as changing", async () => {
    const loadQuark = vi.fn<() => Promise<QuarkUiModule>>(() => new Promise(() => {}));
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={loadQuark}
      />,
    );

    // A status line shows, while the quark's tile says nothing is wrong with it.
    expect(await status()).not.toBeNull();
    expect(container.querySelector('[role="menuitem"][aria-label="Board"]')).not.toBeNull();
  });

  it("reports a contribution render exception as a renderer failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => {
              throw new Error("render exploded");
            },
          }),
        })}
      />,
    );
    await act(async () => {});

    expect(container.textContent).not.toContain("render exploded");
    expect(container.textContent).toContain("Board's window stopped working");
    // The status says which window something is wrong with.
    expect((await status())?.textContent).toContain("Board");
  });

  it("fails a quark's part in place whatever it throws, null included", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => {
              throw null;
            },
          }),
        })}
      />,
    );
    await act(async () => {});
    expect(container.textContent).toContain("Board's window stopped working");
  });

  it("keeps a settings page's render exception on that page, its quark's window drawn", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const board = descriptor();
    board.manifest.settingsPages = [{ id: "catalog", title: "Catalog" }];
    leftOpen("board");
    const shell = bridge({ quarks: [board], hostStatus: "ready" });
    const logged: [string, string][] = [];
    shell.quarkLogs.write = async (quark, line) => {
      logged.push([quark, line]);
    };
    await render(
      <MatterApp
        bridge={shell}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <p>Board view</p>,
            settingsPages: {
              catalog: () => {
                throw new Error("settings exploded");
              },
            },
            Controller: () => <span>Board in the background</span>,
          }),
        })}
      />,
    );
    await act(async () => {});
    await openSettings();
    await openQuarkPage("Board");
    await click(tab("Settings"));
    expect(container.textContent).toContain("Board stopped working");
    expect(container.textContent).not.toContain("settings exploded");
    // What it threw is its quark's log's, where agents read it.
    expect(logged).toContainEqual([
      board.manifest.id,
      expect.stringContaining("settings exploded"),
    ]);
    expect(container.textContent).toContain("Board view");
    expect(container.textContent).toContain("Board in the background");
  });

  it("lists a quark's agent tools on its page by their titles, and nothing written for agents", async () => {
    const board = descriptor();
    board.manifest.operations = [
      {
        name: "matter_board_list",
        title: "Browse the catalog",
        effect: "read",
        description: "List status board environments and fixed targets.",
        service: "board.agent",
        member: "getCatalog",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      },
      {
        name: "matter_board_status",
        title: "Read the status",
        effect: "read",
        description: "Read the complete status board lifecycle snapshot.",
        service: "board.agent",
        member: "getState",
        inputSchema: {
          type: "object",
          properties: { detail: { type: "string" } },
          additionalProperties: false,
        },
      },
    ];
    await render(
      <MatterApp
        bridge={bridge({ quarks: [board], hostStatus: "ready" })}
        loadQuark={async () => {
          throw new Error("renderer not needed for docs");
        }}
      />,
    );
    await act(async () => {});
    await openSettings();
    await openQuarkPage("Board");
    await click(tab("Tools"));

    const panel = container.querySelector('[role="tabpanel"]')?.textContent ?? "";
    // The tab names what it lists; no line under it says it again.
    expect(panel).not.toContain("What agents can do");
    expect(panel).toContain("Browse the catalog");
    expect(panel).toContain("Read the status");
    // What agents read of each tool stays theirs: no names, descriptions or schemas.
    for (const forAgents of ["matter_board_list", "lifecycle snapshot", '"detail"'])
      expect(panel).not.toContain(forAgents);
    expect(panel).not.toContain("isn't running");
  });
  it("says when a quark's agent tools can't be used because it isn't running", async () => {
    const board = descriptor();
    board.status = "failed";
    board.manifest.operations = [
      {
        name: "matter_board_list",
        title: "Browse the catalog",
        effect: "read",
        description: "List status board environments and fixed targets.",
        service: "board.agent",
        member: "getCatalog",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      },
    ];
    await render(<MatterApp bridge={bridge({ quarks: [board], hostStatus: "ready" })} />);
    await act(async () => {});
    await openSettings();
    await openQuarkPage("Board");
    await click(tab("Tools"));

    expect(container.textContent).toContain("Browse the catalog");
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toContain(
      "Agents can't use these until Board starts.",
    );
  });

  it("opens Matter's status in its menu with host and quark failure details", async () => {
    const failed = descriptor();
    failed.status = "failed";
    failed.error = "quark worker exited";
    await render(
      <MatterApp
        bridge={bridge({
          quarks: [failed],
          hostStatus: "failed",
          hostError: "host worker exited",
        })}
        loadQuark={async () => {
          throw new Error("renderer unavailable");
        }}
      />,
    );
    await act(async () => {});

    const line = await status();
    await click(line);
    const popover = container.querySelector<HTMLElement>('fieldset[aria-label="Matter status"]');
    // Each row is an item of the menu; the arrows reach every one.
    expect(popover?.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    expect(popover?.textContent).toContain("Matter");
    expect(popover?.textContent).toContain("host worker exited");
    expect(popover?.textContent).toContain("Restart quarks");
    expect(popover?.textContent).toContain("Board");
    expect(popover?.textContent).toContain("quark worker exited");

    await click(line);
    expect(container.querySelector('[aria-label="Matter status"]')).toBeNull();
  });

  it("keeps a change heard before Matter's first state arrives, rather than that older state", async () => {
    const shell = bridge({ quarks: [], hostStatus: "ready" });
    let publish: (state: MatterState) => void = () => {};
    shell.subscribe = vi.fn((listener) => {
      publish = listener;
      return () => {};
    });
    let first: (state: MatterState) => void = () => {};
    shell.state = vi.fn(
      () =>
        new Promise<MatterState>((resolve) => {
          first = resolve;
        }),
    );
    await render(<MatterApp bridge={shell} />);
    await act(async () =>
      publish({
        quarks: [],
        hostStatus: "ready",
        permissions: { installations: {}, seeWindows: true },
      }),
    );
    await act(async () =>
      first({
        quarks: [],
        hostStatus: "failed",
        hostError: "old",
        permissions: { installations: {}, seeWindows: true },
      }),
    );
    // All is well: the menu has no status line.
    await openMenu();
    expect(container.querySelector('button[aria-label^="Matter status:"]')).toBeNull();
  });

  it("opens Matter's menu from the nucleus, opens a quark from it, and closes on Escape", async () => {
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <div>board view</div>,
          }),
        })}
      />,
    );
    await act(async () => {});
    const nucleus = container.querySelector<HTMLButtonElement>(MARK);
    await openMenu();
    expect(nucleus?.getAttribute("aria-expanded")).toBe("true");
    const board = exactButton("Board");
    expect(board?.getAttribute("role")).toBe("menuitem");
    await click(board);
    expect(container.querySelector('[role="menu"]')).toBeNull();
    await openMenu();
    const menu = container.querySelector<HTMLElement>('[role="menu"]');
    await act(async () =>
      menu?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(nucleus);
    // A press on the mark while it is open closes it, focus passing to the mark first.
    await openMenu();
    await act(async () => nucleus?.focus());
    await click(nucleus);
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it("marks the nucleus and its menu when a quark needs setup, and Set up opens that page", async () => {
    const board = descriptor();
    board.manifest.settingsPages = [{ id: "catalog", title: "Catalog" }];
    board.setup = [{ page: "catalog", label: "No catalog yet" }];
    await render(
      <MatterApp
        bridge={bridge({ quarks: [board], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <div>board view</div>,
            settingsPages: { catalog: () => <div>catalog fields</div> },
          }),
        })}
      />,
    );
    await act(async () => {});
    // The mark and the menu's status line name the quark.
    expect(container.querySelector(MARK)?.getAttribute("aria-label")).toContain("Board");
    expect((await status())?.textContent).toContain("Board");
    // Its tile says what it needs.
    expect(
      container.querySelector('[role="menuitem"][aria-label="Board, No catalog yet"]'),
    ).not.toBeNull();
    await click(container.querySelector('button[aria-label="Set up Board"]'));
    expect(selectedTab()).toBe("Settings");
    expect(container.textContent).toContain("catalog fields");
  });

  it("runs the Controller of a quark with no window, which has no tile but can be set up", async () => {
    const reminders = descriptor();
    reminders.manifest.settingsPages = [{ id: "catalog", title: "Catalog" }];
    delete reminders.manifest.window;
    delete reminders.manifest.views;
    reminders.setup = [{ page: "catalog", label: "No catalog yet" }];
    await render(
      <MatterApp
        bridge={bridge({ quarks: [reminders], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: defineUi({
            settingsPages: { catalog: () => <div>catalog fields</div> },
            Controller: () => <span>Reminders in the background</span>,
          }),
        })}
      />,
    );
    await act(async () => {});
    expect(container.textContent).toContain("Reminders in the background");
    expect((await status())?.textContent).toContain("Board");
    expect(container.querySelector('[role="menuitem"][aria-label^="Board"]')).toBeNull();
    await click(container.querySelector('button[aria-label="Set up Board"]'));
    expect(selectedTab()).toBe("Settings");
    expect(container.textContent).toContain("catalog fields");
  });

  it("says nothing of Matter's state in its menu while all is well, and lights an open quark", async () => {
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <div>board view</div>,
          }),
        })}
      />,
    );
    await act(async () => {});
    await openMenu();
    expect(container.querySelector('button[aria-label^="Matter status:"]')).toBeNull();
    // Its tile says more than the quark's name: that its window is open.
    expect(tileOf("Board")?.getAttribute("aria-label")).not.toBe("Board");
  });

  it("offers to ask Matter's agent to fix a quark that doesn't run, from its window and its page", async () => {
    let listener: ((event: AgentEvent) => void) | undefined;
    const conversation = matterConversation();
    const agent = agentBridge({
      conversation: conversation.group,
      subscribe(next) {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    });
    window.matterAgent = agent;
    const failed = descriptor();
    failed.status = "failed";
    failed.error = "quark worker exited";
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [failed], hostStatus: "ready" })}
        agentBridge={agent}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <div>board</div>,
          }),
        })}
      />,
    );
    await act(async () => {
      conversation.view(READY);
      listener?.({ type: "view", view: READY });
    });
    const message = async () => boxText(await messageBox(container, "Message Matter"));

    await click(exactButton("Ask Matter to fix it"));
    const asked = await message();
    expect(asked).toContain("quark worker exited");

    await openMenu();
    await click(container.querySelector('button[aria-label="Settings"]'));
    await openQuarkPage("Board");
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("quark worker exited");
    const ask = [...(alert?.querySelectorAll("button") ?? [])].find(
      (item) => item.textContent === "Ask Matter to fix it",
    );
    // Asked again, it goes after what the message box already holds.
    await click(ask ?? null);
    const again = await message();
    expect(again.startsWith(asked)).toBe(true);
    expect(again.slice(asked.length)).toContain("quark worker exited");
  });

  it("steps the install card aside while the conversation Ask Matter opened is in front, and brings it back after", async () => {
    const conversation = matterConversation();
    const agent = agentBridge({ conversation: conversation.group });
    window.matterAgent = agent;
    const failed = descriptor();
    failed.status = "unavailable";
    failed.error = "Needs changes for this Matter";
    const problem = { code: "QUARK_NEEDS_UPDATE", message: "Needs changes for this Matter" };
    failed.rebuild = { failed: problem };
    leftOpen("board");
    const desktop = bridge({ quarks: [failed], hostStatus: "ready" });
    const failures = {
      installed: [],
      building: [],
      failed: [
        {
          id: "failure-board",
          source: failed.source,
          quark: "board",
          title: "Board",
          kind: "rebuild" as const,
          by: "matter" as const,
          reason: problem.message,
          problem,
        },
      ],
    };
    desktop.quarks = { ...desktop.quarks, snapshot: async () => failures };
    await render(
      <MatterApp
        bridge={desktop}
        agentBridge={agent}
        loadQuark={async () => ({ default: oneScreen({ View: () => <div>board</div> }) })}
      />,
    );
    await act(async () => {
      conversation.view(READY);
    });
    const card = () =>
      document.body.querySelector(
        '[role="status"][aria-label="Updating your quarks for this Matter"]',
      );
    expect(card()).not.toBeNull();
    await click(document.body.querySelector('button[aria-label="Ask Matter to fix Board"]'));
    expect(card()).toBeNull();
    // Another window in front: the card is back.
    await openMenu();
    await click(tileOf("Board") as HTMLButtonElement);
    expect(card()).not.toBeNull();
  });

  it("offers Start again on a quark whose build failed, which reads as building from the press", async () => {
    const failed = descriptor();
    failed.status = "unavailable";
    failed.error = "It doesn't build";
    failed.rebuild = { failed: { code: "QUARK_BUILD_FAILED", message: "It doesn't build" } };
    const asked: string[] = [];
    const desktop = bridge({ quarks: [failed], hostStatus: "ready" });
    desktop.quarks = {
      ...desktop.quarks,
      startAgain: (quarkId) => {
        asked.push(quarkId);
        return new Promise(() => {});
      },
    };
    leftOpen("board");
    await render(
      <MatterApp
        bridge={desktop}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <div>board</div>,
          }),
        })}
      />,
    );
    await act(async () => {});
    await click(exactButton("Start again"));
    expect(asked).toEqual(["board"]);
    expect(exactButton("Start again")).toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="Board"]')?.textContent).toContain(
      "Getting Board ready",
    );
  });

  it("starts a quark whose process failed again, from its window, its page and Matter's status, waiting from the press", async () => {
    const failed = descriptor();
    failed.status = "failed";
    failed.error = "quark worker exited";
    const asked: string[] = [];
    let answer: (change: QuarkChange) => void = () => {};
    const desktop = bridge({ quarks: [failed], hostStatus: "ready" });
    desktop.quarks = {
      ...desktop.quarks,
      startAgain: (quarkId) => {
        asked.push(quarkId);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    };
    leftOpen("board");
    await render(
      <MatterApp
        bridge={desktop}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <div>board</div>,
          }),
        })}
      />,
    );
    await act(async () => {});
    const waits = () =>
      container.querySelector('[role="dialog"][aria-label="Board"] [role="status"]');
    expect(waits()).toBeNull();

    await click(exactButton("Start again"));
    expect(asked).toEqual(["board"]);
    expect(exactButton("Start again")).toBeNull();
    expect(waits()).not.toBeNull();
    // It failed again: main's state still says so, and the window offers it again.
    await act(async () => answer({ ok: false, problem: { message: "It failed again" } }));
    expect(waits()).toBeNull();
    expect(exactButton("Start again")).not.toBeNull();

    await openSettings();
    await openQuarkPage("Board");
    const notice = () => container.querySelector('[role="tabpanel"] [role="alert"]');
    await click(
      [...(notice()?.querySelectorAll("button") ?? [])].find(
        (item) => item.textContent === "Start again",
      ) ?? null,
    );
    expect(asked).toEqual(["board", "board"]);
    expect(notice()).toBeNull();
    expect(container.querySelector('[role="tabpanel"] [role="status"]')).not.toBeNull();
    await act(async () =>
      answer({ ok: true, quarks: { installed: [], building: [], failed: [] } }),
    );

    await openMenu();
    await click(named("Start again"));
    expect(asked).toEqual(["board", "board", "board"]);
  });

  it("says on its page why a quark can't run until it is installed again", async () => {
    const unfit = descriptor();
    unfit.status = "unavailable";
    unfit.error = "It was built against tally as it was";
    await render(
      <MatterApp
        bridge={bridge({ quarks: [unfit], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <div>board</div>,
          }),
        })}
      />,
    );
    await openMenu();
    await click(container.querySelector('button[aria-label="Settings"]'));
    await openQuarkPage("Board");
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("built against tally");
    expect(alert?.querySelector("button")?.textContent).toBe("Ask Matter to fix it");
  });

  it("finds a running quark's gluons through main for the + menu's picker, and Matter's next message carries the one picked", async () => {
    let listener: ((event: AgentEvent) => void) | undefined;
    const board = descriptor();
    board.manifest = {
      ...board.manifest,
      gluons: { report: { title: "Report", place: "main", param: "id" } },
    };
    const report = {
      quark: { id: "board", installation: board.installation, title: "Board" },
      kind: "report",
      id: "r-1",
      title: "Weekly report",
    };
    const searched: unknown[] = [];
    const watched: unknown[] = [];
    const desktop = bridge({ quarks: [board], hostStatus: "ready" });
    desktop.gluons = {
      search: async (quarkId, asked) => {
        searched.push([quarkId, asked]);
        return { ok: true, page: { items: [report], more: false } };
      },
      watch: async (gluons) => void watched.push(gluons),
      retry: async () => {},
      onChange: () => () => {},
    };
    const conversation = matterConversation();
    const agent = agentBridge({
      conversation: conversation.group,
      subscribe(next) {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    });
    window.matterAgent = agent;
    await render(
      <MatterApp
        bridge={desktop}
        agentBridge={agent}
        loadQuark={async () => ({ default: oneScreen({ View: () => <div>board</div> }) })}
      />,
    );
    await act(async () => {
      conversation.view(READY);
      listener?.({ type: "view", view: READY });
    });
    await openMenu();
    await click(container.querySelector('[role="menuitem"][aria-label="Ask Matter"]'));
    await messageBox(container, "Message Matter");
    await click(named("Add to the message"));
    await click(
      [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) =>
        item.textContent?.startsWith("Add from a quark"),
      ) ?? null,
    );
    // The picker's first look asks each running quark that offers gluons, as it opens.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(searched).toEqual([["board", { limit: PICKER_PAGE }]]);
    await act(async () =>
      [...container.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((item) => item.textContent?.includes("Weekly report"))
        ?.click(),
    );
    expect(named("Remove Weekly report")).not.toBeNull();
    await click(named("Send"));
    expect(conversation.asked.at(-1)).toMatchObject({ op: "send", gluons: [report] });
  });

  it("finds a quark from a letter typed in the menu, and in Settings' search", async () => {
    const names = ["Expenses", "Contacts", "Invoices", "Studio", "Page Watch", "Timer", "Notes"];
    const quarks = names.map((title) => {
      const quark = descriptor();
      const id = title.toLowerCase().replace(" ", "-");
      quark.manifest = { ...quark.manifest, id, title, window: { width: 600, height: 400 } };
      return quark;
    });
    // A window is up: the menu opens and closes as the person asks.
    leftOpen(quarks[0]?.manifest.id ?? "");
    await render(
      <MatterApp
        bridge={bridge({ quarks, hostStatus: "ready" })}
        loadQuark={async () => ({ default: oneScreen({ View: () => <div>board view</div> }) })}
      />,
    );
    await act(async () => {});
    await openMenu();
    expect(container.querySelectorAll(".nucleus-tile-name")).toHaveLength(7);
    // A letter typed on a tile closes the menu and starts a search with it.
    await act(async () =>
      container
        .querySelector(".nucleus-tile")
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true })),
    );
    expect(container.querySelector('[role="menu"]')).toBeNull();
    const field = paletteField();
    expect(document.activeElement).toBe(field);
    expect(field?.value).toBe("i");
    await act(async () => change(field as HTMLInputElement, "invo"));
    // The quark, then its Settings page, which says so.
    expect(paletteOptions("Matches")).toEqual(["Invoices", "Invoices"]);
    expect(
      [...document.querySelectorAll('.palette [role="option"]')].map(
        (option) => option.querySelector(".palette-detail")?.textContent ?? null,
      ),
    ).toEqual([null, "Settings"]);
    // The match's letters are lit.
    expect(
      [...document.querySelectorAll('[role="option"][aria-selected="true"] mark')].map(
        (mark) => mark.textContent,
      ),
    ).toEqual(["Invo"]);
    await act(async () => press(field, "Enter"));
    expect(paletteField()).toBeNull();
    expect(windowTitles()).toContain("Invoices");

    await openSettings();
    const find = () =>
      container.querySelector<HTMLInputElement>('input[aria-label="Search settings"]');
    const found = () =>
      [...container.querySelectorAll('[aria-label="Settings found"] [role="option"]')].map(
        (option) => option.querySelector(".settings-hit-name")?.textContent,
      );
    await act(async () => change(find() as HTMLInputElement, "page"));
    expect(found()[0]).toBe("Page Watch");
    expect(found()).not.toContain("Timer");
    await act(async () => press(find(), "Enter"));
    expect(
      container.querySelector(".settings-pane-title, .quark-page-header")?.textContent,
    ).toContain("Page Watch");
  });

  it("opens the palette on its key, offers a row's other actions, and gives the focus back", async () => {
    const quark = descriptor();
    await render(<MatterApp bridge={bridge({ quarks: [quark], hostStatus: "ready" })} />);
    await act(async () => {});
    const before = document.createElement("button");
    container.append(before);
    before.focus();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    });
    const field = paletteField() as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    // Sections in their order, nothing typed.
    expect(
      [...document.querySelectorAll(".palette-section-label")].map((label) => label.textContent),
    ).toEqual(["Actions", "Items", "Quarks", "Settings"]);
    await act(async () => change(field, "board"));
    expect(selectedOption()).toBe("Board");
    // Its other actions, with Tab; Escape goes back to it, then closes.
    await act(async () => press(field, "Tab"));
    expect(paletteOptions("Actions")).toEqual(["Open", "Open its settings"]);
    await act(async () => press(field, "ArrowDown"));
    expect(selectedOption()).toBe("Open its settings");
    await act(async () => press(field, "Escape"));
    expect(selectedOption()).toBe("Board");
    // An input method's Escape ends its composition, never the palette.
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
          isComposing: true,
        }),
      );
    });
    expect(paletteField()).not.toBeNull();
    await act(async () => press(field, "Escape"));
    expect(paletteField()).toBeNull();
    expect(document.activeElement).toBe(before);
    // Nothing matches: it says so, with what was typed.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    });
    await act(async () => change(paletteField() as HTMLInputElement, "zzzz"));
    expect(document.querySelector('.palette [role="status"]')?.textContent).toBe(
      "Nothing matches “zzzz”",
    );
    before.remove();
  });

  it("lists what quarks publish, runs an action by its entry, and dims a stopped quark's", async () => {
    const quark = descriptor();
    const runs: unknown[] = [];
    let ran = () => {};
    const index = (): PaletteIndex => ({
      quark: "board",
      installation: quark.installation,
      revision: "r1",
      generation: 3,
      search: { view: "main", param: "q" },
      entries: [
        {
          id: "s1",
          title: "Fix the flaky test",
          kind: "Session",
          detail: "matter",
          target: { kind: "place", view: "main" },
        },
        {
          id: "new",
          title: "New session",
          kind: "Action",
          target: { kind: "operation", operation: "new_session" },
        },
      ],
    });
    let publish: (state: MatterState) => void = () => {};
    const desktop = {
      ...bridge({ quarks: [quark], hostStatus: "ready" }),
      subscribe: (listener: (state: MatterState) => void) => {
        publish = listener;
        return () => {};
      },
      palette: {
        snapshot: async () => [index()],
        subscribe: () => () => {},
        run: (run: unknown) => {
          runs.push(run);
          return new Promise<{ ok: true }>((resolve) => {
            ran = () => resolve({ ok: true });
          });
        },
      },
    };
    await render(<MatterApp bridge={desktop} />);
    await act(async () => {});
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    });
    const field = paletteField() as HTMLInputElement;
    await act(async () => change(field, "session"));
    // One list, the title's match first; what the index leaves out, the
    // quark's own search finds, last.
    expect(paletteOptions("Matches")).toEqual([
      "New session",
      "Fix the flaky test",
      "Search Board for “session”",
    ]);
    // Whose it is and what tells it apart; never what its section already says.
    const item = [...document.querySelectorAll('.palette [role="option"]')].find((option) =>
      option.textContent?.includes("Fix the flaky test"),
    );
    expect(item?.querySelector(".palette-detail")?.textContent).toBe("matter");
    expect(item?.querySelector(".palette-owner")?.textContent).toBe("Board");
    expect(
      [...document.querySelectorAll('.palette [role="option"]')]
        .find((option) => option.textContent?.includes("Ask Matter"))
        ?.querySelector(".palette-owner"),
    ).toBeUndefined();
    // A kind chosen keeps only its entries.
    const filter = () =>
      document.querySelector<HTMLButtonElement>('.palette button[aria-haspopup="menu"]');
    expect(filter()?.getAttribute("aria-label")).toBe("Show: all kinds");
    await act(async () => filter()?.click());
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
        .find((choice) => choice.textContent === "Session")
        ?.click(),
    );
    expect(filter()?.getAttribute("aria-label")).toBe("Show: Session");
    // One section left: its name would only say the filter again.
    expect(
      [...document.querySelectorAll<HTMLElement>(".palette-section-label")].filter(
        (label) => !label.hidden,
      ),
    ).toEqual([]);
    expect(paletteOptions("Matches")).toEqual(["Fix the flaky test"]);
    await act(async () => filter()?.click());
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
        .find((choice) => choice.textContent === "All")
        ?.click(),
    );
    // The best match leads: Enter runs it, by its entry and its index's generation.
    expect(selectedOption()).toBe("New session");
    await act(async () => press(field, "Enter"));
    expect(runs).toEqual([{ quark: "board", generation: 3, entry: "new" }]);
    // It shows at once that it runs, then that it's done: the toaster draws
    // each change on a task it queues once told.
    const nextTask = () => new Promise((resolve) => setTimeout(resolve));
    await act(nextTask);
    expect(container.textContent).toContain("New session…");
    await act(async () => {
      ran();
      // The answer reaches the toaster, which then queues its task.
      await Promise.resolve();
      await nextTask();
    });
    expect(container.textContent).toContain("New session: done");
    expect(container.textContent).not.toContain("New session…");
    // A place it opens takes the focus there, from where the palette was opened.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    });
    await act(async () => change(paletteField() as HTMLInputElement, "flaky"));
    await act(async () => press(paletteField(), "Enter"));
    expect(document.activeElement?.closest('[role="dialog"]')?.getAttribute("aria-label")).toBe(
      "Board",
    );
    // Its quark stopped: its rows stay, dimmed with why, as the window has its status.
    await act(async () =>
      publish({
        quarks: [{ ...quark, status: "failed" }],
        hostStatus: "ready",
        permissions: { installations: {}, seeWindows: true },
      }),
    );
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    });
    await act(async () => change(paletteField() as HTMLInputElement, "flaky"));
    const row = document.querySelector('.palette [role="option"][aria-selected="true"]');
    expect(row?.hasAttribute("data-unavailable")).toBe(true);
    expect(row?.querySelector(".palette-owner")?.textContent).toBe("Couldn't start");
  });

  it.each([
    ["data-matter-keeps-keys", true],
    // The name before, which no quark sets any more.
    ["data-matter-terminal", false],
  ] as const)(
    "an element marked %s that has the focus off a Mac keeps Ctrl+K: %s",
    async (mark, keeps) => {
      await render(
        <MatterApp
          bridge={{ ...bridge({ quarks: [], hostStatus: "ready" }), platform: "linux" }}
        />,
      );
      const terminal = document.createElement("div");
      terminal.setAttribute(mark, "");
      terminal.tabIndex = 0;
      container.append(terminal);
      terminal.focus();
      const ctrlK = () =>
        act(async () => {
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
          );
        });
      await ctrlK();
      if (keeps) {
        expect(paletteField()).toBeNull();
        terminal.blur();
        await ctrlK();
      }
      expect(paletteField()).not.toBeNull();
      terminal.remove();
    },
  );

  it("marks the nucleus when a quark fails, and says why on its row in the menu", async () => {
    const failed = descriptor();
    failed.status = "failed";
    failed.error = "quark worker exited";
    await render(<MatterApp bridge={bridge({ quarks: [failed], hostStatus: "ready" })} />);
    await act(async () => {});
    expect(container.querySelector(MARK)?.getAttribute("aria-label")).toContain("Board");
    await openMenu();
    // Its tile says more than the quark's name, and the status line names it.
    expect(tileOf("Board")?.getAttribute("aria-label")).not.toBe("Board");
    expect(container.querySelector('button[aria-label^="Matter status:"]')?.textContent).toContain(
      "Board",
    );
  });

  it("puts a window's sidebar away from its header, and keeps it away when Matter starts again", async () => {
    const start = () => render(<MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} />);
    const sections = () => container.querySelector('nav[aria-label="Settings sections"]');
    const control = (label: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    await start();
    // A window without a sidebar has nothing to put away.
    expect(control("Hide sidebar")).toBeNull();
    await openSettings();
    expect(sections()?.closest("[inert]")).toBeNull();
    await click(control("Hide sidebar"));
    // Away, it can't be reached, and the header offers it back.
    expect(sections()?.closest("[inert]")).not.toBeNull();
    expect(control("Show sidebar")).not.toBeNull();

    await act(async () => root.unmount());
    root = createRoot(container);
    await start();
    expect(sections()?.closest("[inert]")).not.toBeNull();
    await click(control("Show sidebar"));
    expect(sections()?.closest("[inert]")).toBeNull();
  });

  it("opens Settings with ⌘,", async () => {
    await render(<MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} />);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", metaKey: true }));
    });
    expect(container.querySelector('[role="dialog"][aria-label="Settings"]')).not.toBeNull();
  });

  it("opens the nucleus's menu with ⌘ tapped twice, but not on ⌘ shortcuts", async () => {
    // A window is up: the menu opens and closes as the person asks.
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({ default: oneScreen({ View: () => <div>board view</div> }) })}
      />,
    );
    // Key events take their time from the clock: held still, every tap is quick.
    vi.useFakeTimers({ toFake: ["Date"] });
    const menu = () => container.querySelector('[role="menu"][aria-label="Matter"]');
    const key = (type: "keydown" | "keyup", key: string) =>
      act(async () => {
        window.dispatchEvent(new KeyboardEvent(type, { key, metaKey: key !== "Meta" }));
      });
    const tap = async () => {
      await key("keydown", "Meta");
      await key("keyup", "Meta");
    };
    // ⌘C, then one tap: no double tap yet.
    await key("keydown", "Meta");
    await key("keydown", "c");
    await key("keyup", "c");
    await key("keyup", "Meta");
    await tap();
    expect(menu()).toBeNull();
    await tap();
    expect(menu()).not.toBeNull();
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
    await tap();
    await tap();
    expect(menu()).toBeNull();
    vi.useRealTimers();
  });

  it("opens Matter's conversation in its own window from the nucleus's menu, ready to type", async () => {
    let listener: ((event: AgentEvent) => void) | undefined;
    const conversation = matterConversation();
    const agent = agentBridge({
      conversation: conversation.group,
      subscribe(next) {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    });
    window.matterAgent = agent;
    await render(
      <MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} agentBridge={agent} />,
    );
    await act(async () => {
      conversation.view(READY);
      listener?.({ type: "view", view: READY });
    });
    await openMenu();
    await click(container.querySelector('[role="menuitem"][aria-label="Ask Matter"]'));
    expect(container.querySelector('[role="menu"]')).toBeNull();
    const frame = container.querySelector('[role="dialog"][aria-label="Matter"]');
    if (!frame) throw new Error("No Matter window");
    const input = await messageBox(frame, "Message Matter");
    expect(document.activeElement).toBe(input);
  });

  it("redraws the conversation, and no quark's view, for each word the agent says or the person types", async () => {
    let listener: ((event: AgentEvent) => void) | undefined;
    const conversation = matterConversation();
    const agent = agentBridge({
      conversation: conversation.group,
      subscribe(next) {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    });
    window.matterAgent = agent;
    let drawn = 0;
    function View() {
      drawn += 1;
      return <div>board view</div>;
    }
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        agentBridge={agent}
        loadQuark={async () => ({
          default: oneScreen({ View }),
        })}
      />,
    );
    await act(async () => {
      conversation.view(READY);
      listener?.({ type: "view", view: READY });
    });
    await openMenu();
    await click(container.querySelector('[role="menuitem"][aria-label="Ask Matter"]'));
    const before = drawn;
    expect(before).toBeGreaterThan(0);
    const say = (text: string) =>
      act(async () =>
        conversation.entries([
          { kind: "agent", engine: "claude", id: "said", at: 1, turn: null, text },
        ]),
      );
    await say("Hello");
    await say("Hello there");
    const input = await messageBox(container, "Message Matter");
    await writeIn(input, "Hi");
    expect(container.textContent).toContain("Hello there");
    expect(boxText(input)).toBe("Hi");
    expect(drawn).toBe(before);
  });

  it("moves through Matter's menu with the arrow keys, and closes when focus leaves it", async () => {
    // A window is up: the menu opens and closes as the person asks.
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({ default: oneScreen({ View: () => <div>board view</div> }) })}
      />,
    );
    await openMenu();
    const menu = container.querySelector<HTMLElement>('[role="menu"]');
    const items = [...(menu?.querySelectorAll<HTMLElement>("button") ?? [])];
    expect(document.activeElement).toBe(items[0]);
    const key = (target: Element | null, name: string) =>
      act(async () => {
        target?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
      });
    // Add quarks, then the foot's row, landing on the arrangement that is on.
    const on = () =>
      menu?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]');
    await key(document.activeElement, "ArrowDown");
    expect(document.activeElement).toBe(on());
    await key(document.activeElement, "ArrowUp");
    expect(document.activeElement).toBe(items[0]);
    // Up from the first row wraps round to the last.
    await key(document.activeElement, "ArrowUp");
    expect(document.activeElement).toBe(on());
    // Tabbing out of it closes it.
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }),
      );
    });
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it("offers the tiled arrangements and Floating in one row of Matter's menu", async () => {
    await render(<MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} />);
    await openMenu();
    const choice = (label: string) =>
      container.querySelector<HTMLButtonElement>(
        `button[role="menuitemradio"][aria-label="${label}"]`,
      );
    const TILED = container.querySelectorAll('[role="menuitemradio"]');
    expect(choice("Main + stack")?.getAttribute("aria-checked")).toBe("true");
    // Every arrow moves: along the row of arrangements, and to the rows around it.
    const key = (name: string) =>
      act(async () => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: name, bubbles: true }),
        );
      });
    choice("Main + stack")?.focus();
    await key("ArrowRight");
    expect(document.activeElement).toBe(choice("Two columns"));
    await key("ArrowLeft");
    expect(document.activeElement).toBe(choice("Main + stack"));
    // The conversation and Settings close the same row.
    for (const _ of TILED) await key("ArrowRight");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Ask Matter");
    await key("ArrowDown");
    expect(document.activeElement?.textContent).toBe("Ask Matter to make a quark");
    await key("ArrowUp");
    expect(document.activeElement).toBe(choice("Main + stack"));
    await click(choice("Two columns"));
    expect(choice("Two columns")?.getAttribute("aria-checked")).toBe("true");
    // Picking Floating is the whole choice, and the row stays to pick a tiling again.
    await click(choice("Floating"));
    expect(choice("Floating")?.getAttribute("aria-checked")).toBe("true");
    expect(choice("Two columns")?.getAttribute("aria-checked")).toBe("false");
  });

  it("shows the bottom bar only while a window is minimized", async () => {
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <div>board view</div>,
          }),
        })}
      />,
    );
    await act(async () => {});
    const tray = () => container.querySelector('nav[aria-label="Minimized windows"]');
    expect(tray()).toBeNull();
    await click(container.querySelector('button[aria-label="Minimize Board"]'));
    expect(tray()?.textContent).toBe("Board");
    await click(tray()?.querySelector("button") ?? null);
    expect(tray()).toBeNull();
  });

  it("starts again as it was left: the same windows, minimized as they were, in the same arrangement", async () => {
    const start = async () => {
      await render(
        <MatterApp
          bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
          loadQuark={async () => ({
            default: oneScreen({
              View: () => <div>board view</div>,
            }),
          })}
        />,
      );
      await act(async () => {});
    };
    const windowNamed = (title: string) =>
      container.querySelector(`[role="dialog"][aria-label="${title}"]`);
    const tray = () => container.querySelector('nav[aria-label="Minimized windows"]');
    const arrangement = (label: string) =>
      container.querySelector(`button[role="menuitemradio"][aria-label="${label}"]`);
    await start();
    // Left nothing, Matter opens no window of its own.
    expect(windowNamed("Board")).toBeNull();
    await openMenu();
    await click(arrangement("Two columns"));
    await click(exactButton("Board"));
    await openMenu();
    await click(container.querySelector('button[aria-label="Settings"]'));
    await click(container.querySelector('button[aria-label="Minimize Board"]'));

    // Matter quits and starts again.
    await act(async () => root.unmount());
    root = createRoot(container);
    await start();
    expect(windowNamed("Settings")).not.toBeNull();
    expect(tray()?.textContent).toBe("Board");
    await openMenu();
    expect(arrangement("Two columns")?.getAttribute("aria-checked")).toBe("true");
  });

  it("with no window up, opens its menu once; the mark, Escape and a press beside close it", async () => {
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({ default: oneScreen({ View: () => <div>board view</div> }) })}
      />,
    );
    await act(async () => {});
    const menu = () => container.querySelector('[role="menu"][aria-label="Matter"]');
    expect(menu()).not.toBeNull();
    expect(container.querySelector(MARK)?.getAttribute("aria-expanded")).toBe("true");
    await click(container.querySelector(MARK));
    expect(menu()).toBeNull();
    await click(container.querySelector(MARK));
    expect(menu()).not.toBeNull();
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(menu()).toBeNull();
    await click(container.querySelector(MARK));
    await act(async () =>
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
    );
    expect(menu()).toBeNull();
    // The command key twice brings it back on an empty screen too.
    await act(async () => {
      for (let tap = 0; tap < 2; tap++) {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Meta" }));
        window.dispatchEvent(new KeyboardEvent("keyup", { key: "Meta" }));
      }
    });
    expect(menu()).not.toBeNull();
    // A quark's tile opens its window, which puts the menu away; closing it shows the menu again.
    await click(container.querySelector('[role="menuitem"][aria-label="Board"]'));
    expect(container.querySelector('[role="dialog"][aria-label="Board"]')).not.toBeNull();
    expect(menu()).toBeNull();
    // Its Close names the window for a screen reader; the label beside it is the word alone.
    await act(async () =>
      container.querySelector<HTMLElement>('button[aria-label="Close Board"]')?.focus(),
    );
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Close");
    await click(container.querySelector('button[aria-label="Close Board"]'));
    expect(menu()).not.toBeNull();
  });

  it("reveals the remaining tiled window after minimizing the focused window", async () => {
    const loadQuark = vi.fn<() => Promise<QuarkUiModule>>(async () => ({
      default: oneScreen({
        View: () => <div>board view</div>,
      }),
    }));
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={loadQuark}
      />,
    );
    await act(async () => {});
    await openSettings();
    await click(container.querySelector('button[aria-label="Focus Board"]'));
    await openSettings();

    const focusedSettings = container.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Settings"]',
    );
    expect(focusedSettings?.hidden).toBe(false);
    expect(container.querySelector('button[aria-label="Restore Settings"]')).not.toBeNull();
    await click(container.querySelector('button[aria-label="Minimize Settings"]'));

    const boardWindow = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Board"]');
    expect(boardWindow?.hidden).toBe(false);
  });

  it("ends Focus as the focused window closes: the rest are placed as a close out of Focus places them", async () => {
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({ default: oneScreen({ View: () => <div>board view</div> }) })}
      />,
    );
    await act(async () => {});
    await openSettings();
    const place = (title: string) => {
      const style = container.querySelector<HTMLElement>(
        `[role="dialog"][aria-label="${title}"]`,
      )?.style;
      return style && [style.left, style.top, style.width, style.height].join(" ");
    };
    // Where Board goes as Settings closes out of Focus.
    await click(container.querySelector('button[aria-label="Close Settings"]'));
    const unfocused = place("Board");
    await openSettings();
    await click(container.querySelector('button[aria-label="Focus Settings"]'));
    await click(container.querySelector('button[aria-label="Close Settings"]'));
    expect(container.querySelector('button[aria-label="Restore Board"]')).toBeNull();
    expect(place("Board")).toBe(unfocused);
  });

  it("ends Focus as the focused window is minimized, and doesn't bring it back with the window", async () => {
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({ default: oneScreen({ View: () => <div>board view</div> }) })}
      />,
    );
    await act(async () => {});
    await openSettings();
    const place = (title: string) => {
      const style = container.querySelector<HTMLElement>(
        `[role="dialog"][aria-label="${title}"]`,
      )?.style;
      return style && [style.left, style.top, style.width, style.height].join(" ");
    };
    const tray = () => container.querySelector('nav[aria-label="Minimized windows"]');
    // Where Board goes as Settings is minimized out of Focus.
    await click(container.querySelector('button[aria-label="Minimize Settings"]'));
    const unfocused = place("Board");
    await click(tray()?.querySelector("button") ?? null);
    await click(container.querySelector('button[aria-label="Focus Settings"]'));
    await click(container.querySelector('button[aria-label="Minimize Settings"]'));
    expect(container.querySelector('button[aria-label="Restore Board"]')).toBeNull();
    expect(place("Board")).toBe(unfocused);
    // Back from the tray, Settings is laid out beside Board, out of Focus.
    await click(tray()?.querySelector("button") ?? null);
    expect(container.querySelector('button[aria-label="Restore Settings"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Focus Settings"]')).not.toBeNull();
  });

  it("brings a window forward when focus enters it from the keyboard", async () => {
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({
          default: oneScreen({
            View: () => <button type="button">Refresh</button>,
          }),
        })}
      />,
    );
    await act(async () => {});
    await openSettings();
    const board = () => container.querySelector('[role="dialog"][aria-label="Board"]');
    expect(board()?.getAttribute("aria-current")).toBeNull();

    await act(async () => {
      // jsdom does not move focus for Tab; send the key before moving it.
      press(document.activeElement, "Tab");
      exactButton("Refresh")?.focus();
    });
    expect(board()?.getAttribute("aria-current")).toBe("true");
  });

  it("keeps a quark settings draft mounted across minimize and restore", async () => {
    function DraftSettings() {
      const [draft, setDraft] = useState("");
      return (
        <input
          aria-label="Catalog draft"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      );
    }
    const loadQuark = vi.fn<() => Promise<QuarkUiModule>>(async () => ({
      default: oneScreen({
        View: () => <div>board view</div>,
        settingsPages: { catalog: DraftSettings },
      }),
    }));
    const board = descriptor();
    board.manifest.settingsPages = [{ id: "catalog", title: "Catalog" }];
    await render(
      <MatterApp bridge={bridge({ quarks: [board], hostStatus: "ready" })} loadQuark={loadQuark} />,
    );
    await act(async () => {});
    await openSettings();
    await openQuarkPage("Board");
    await click(tab("Settings"));
    const draft = container.querySelector<HTMLInputElement>('input[aria-label="Catalog draft"]');
    await act(async () => change(draft as HTMLInputElement, "unsaved yaml"));
    await click(container.querySelector('button[aria-label="Minimize Settings"]'));
    await click(button("Settings"));

    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="Catalog draft"]')?.value,
    ).toBe("unsaved yaml");
  });

  it("treats a focused Floating window as tiled until focus is restored", async () => {
    const loadQuark = vi.fn<() => Promise<QuarkUiModule>>(async () => ({
      default: oneScreen({
        View: () => <div>board view</div>,
      }),
    }));
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={loadQuark}
      />,
    );
    await act(async () => {});
    await openSettings();
    await openMenu();
    await click(container.querySelector('button[role="menuitemradio"][aria-label="Floating"]'));
    await click(container.querySelector('button[aria-label="Focus Board"]'));

    const boardWindow = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Board"]');
    const settingsWindow = container.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Settings"]',
    );
    expect(boardWindow?.hasAttribute("data-tiled")).toBe(true);
    expect(settingsWindow?.hidden).toBe(true);
  });
});

it("the shell waits for start, shows the wait in the view's place through a restart, and mounts the view and Controller afresh once the quark is back", async () => {
  let report: ((state: MatterState) => void) | undefined;
  const quark = descriptor();
  quark.status = "starting";
  const state: MatterState = {
    quarks: [quark],
    hostStatus: "ready",
    permissions: { installations: {}, seeWindows: true },
  };
  let mounts = 0;
  let controllers = 0;
  function Controller() {
    useEffect(() => {
      controllers++;
    }, []);
    return null;
  }
  function View() {
    const [draft, setDraft] = useState("");
    useEffect(() => {
      mounts++;
    }, []);
    return (
      <label>
        Draft
        <input
          aria-label="Draft"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
    );
  }
  leftOpen("board");
  await render(
    <MatterApp
      bridge={desktopBridge({
        state: async () => state,
        subscribe: (next) => {
          report = next;
          return () => {};
        },
      })}
      loadQuark={async () => ({ default: oneScreen({ View, Controller }) })}
    />,
  );
  expect(container.querySelector('input[aria-label="Draft"]')).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toContain("Starting");
  await act(async () => report?.({ ...state, quarks: [{ ...quark, status: "ready", run: 1 }] }));
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Draft"]');
  if (!input) throw new Error("The started view did not mount");
  await act(async () => change(input, "Typed before"));
  expect(mounts).toBe(1);
  // The restart goes stopping, then starting: the window waits through both.
  for (const status of ["stopping", "starting"] as const) {
    await act(async () => report?.({ ...state, quarks: [{ ...quark, status }] }));
    expect(container.querySelector('input[aria-label="Draft"]')).toBeNull();
    // In the view's place, through the timing rule's delay: nobody pressed for it.
    expect(waitingLines(container)).toContainEqual({
      text: `Starting ${quark.manifest.title}`,
      shown: false,
    });
    expect(container.textContent).not.toContain("unavailable");
  }
  await act(async () => report?.({ ...state, quarks: [{ ...quark, status: "ready", run: 2 }] }));
  // Its effects run again, and what was typed went with the view before.
  expect(mounts).toBe(2);
  expect(controllers).toBe(2);
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Draft"]')?.value).toBe("");
  // So too when its stop and start reach Matter's page as one report.
  await act(async () => report?.({ ...state, quarks: [{ ...quark, status: "ready", run: 3 }] }));
  expect(mounts).toBe(3);
  expect(controllers).toBe(3);
});

it("a quark whose binding lost its state draws neither its window nor its Controller, and its window says so with Reload window", async () => {
  const counter = workspace();
  const quark = descriptor();
  quark.manifest.services = { [serviceAddress("board", { name: "workspace" })]: {} };
  let controllers = 0;
  function Controller() {
    useLive(counter.state);
    useEffect(() => {
      controllers++;
      return () => void controllers--;
    }, []);
    return null;
  }
  leftOpen("board");
  // Matter refuses every state the Controller follows.
  const desktop = bridge({ quarks: [quark], hostStatus: "ready" });
  refusingWatches(desktop);
  await render(
    <MatterApp
      bridge={desktop}
      loadQuark={async () => ({
        default: oneScreen({ View: () => <p>board view</p>, Controller }),
      })}
    />,
  );
  await vi.waitFor(() =>
    expect(container.textContent).toContain(`${quark.manifest.title} stopped updating`),
  );
  expect(container.textContent).not.toContain("board view");
  expect(controllers).toBe(0);
  expect(exactButton("Reload window")).toBeDefined();
});

it("a quark that only runs a Controller, whose Controller fails, says its work in the background stopped", async () => {
  const quark = descriptor();
  delete quark.manifest.window;
  delete quark.manifest.views;
  function Controller(): never {
    throw new Error("The worker broke");
  }
  const quiet = console.error;
  console.error = () => {};
  try {
    await render(
      <MatterApp
        bridge={bridge({ quarks: [quark], hostStatus: "ready" })}
        loadQuark={async () => ({ default: defineUi({ Controller }) })}
      />,
    );
    await act(async () => {});
  } finally {
    console.error = quiet;
  }
  await openSettings();
  await openQuarkPage(quark.manifest.title);
  const alerts = [...container.querySelectorAll('[role="alert"]')].map((each) => each.textContent);
  expect(alerts).toContain(
    `${quark.manifest.title}'s work in the background stoppedAsk Matter to fix it`,
  );
  expect(container.textContent).not.toContain("window doesn't work");
});

it("a quark that only runs a Controller, whose binding lost its state, says so on its Overview, with Reload, which binds it again", async () => {
  const counter = workspace();
  const quark = descriptor();
  delete quark.manifest.window;
  delete quark.manifest.views;
  quark.manifest.services = { [serviceAddress("board", { name: "workspace" })]: {} };
  function Controller() {
    useLive(counter.state);
    return null;
  }
  const desktop = bridge({ quarks: [quark], hostStatus: "ready" });
  // Matter refuses every state the Controller follows; while `held`, its
  // refusal waits for the test.
  const refused = refusingWatches(desktop);
  await render(
    <MatterApp bridge={desktop} loadQuark={async () => ({ default: defineUi({ Controller }) })} />,
  );
  await openSettings();
  await openQuarkPage(quark.manifest.title);
  const alerts = () =>
    [...container.querySelectorAll('[role="alert"]')].map((each) => each.textContent);
  await vi.waitFor(() =>
    expect(alerts()).toContain(`${quark.manifest.title} stopped updatingReload`),
  );
  const before = refused.watches;
  const waiting: (() => void)[] = [];
  refused.refuse = () => new Promise<void>((resolve) => waiting.push(resolve));
  await click(exactButton("Reload"));
  // Reload binds again at once: the loss goes while the new binding follows its state.
  await vi.waitFor(() => expect(refused.watches).toBeGreaterThan(before));
  await vi.waitFor(() =>
    expect(alerts()).not.toContain(`${quark.manifest.title} stopped updatingReload`),
  );
  // Refused again, it stands lost again, with Reload.
  await act(async () => {
    for (const release of waiting.splice(0)) release();
  });
  await vi.waitFor(() =>
    expect(alerts()).toContain(`${quark.manifest.title} stopped updatingReload`),
  );
});

it("a quark's settings page shows Matter's state while the quark doesn't run: off with Turn on, failed with Start again", async () => {
  let report: ((state: MatterState) => void) | undefined;
  const quark = descriptor();
  quark.manifest.settingsPages = [{ id: "catalog", title: "Catalog" }];
  const state: MatterState = {
    quarks: [quark],
    hostStatus: "ready",
    permissions: { installations: {}, seeWindows: true },
  };
  const asked: string[] = [];
  let taken = () => {};
  const desktop = desktopBridge({
    state: async () => state,
    subscribe: (next) => {
      report = next;
      return () => {};
    },
  });
  desktop.quarks = {
    ...desktop.quarks,
    setEnabled: (id, enabled) => {
      asked.push(`${id} ${enabled ? "on" : "off"}`);
      return new Promise((resolve) => {
        taken = () => resolve({ ok: true, quarks: { installed: [], building: [], failed: [] } });
      });
    },
    startAgain: async (id) => {
      asked.push(`${id} again`);
      return { ok: true, quarks: { installed: [], building: [], failed: [] } };
    },
  };
  await render(
    <MatterApp
      bridge={desktop}
      loadQuark={async () => ({
        default: oneScreen({
          View: () => <p>board view</p>,
          settingsPages: { catalog: () => <div>catalog fields</div> },
        }),
      })}
    />,
  );
  await openSettings();
  await openQuarkPage("Board");
  await click(tab("Settings"));
  expect(container.textContent).toContain("catalog fields");

  // Turned off while its page is open: Settings says so, with the way back.
  await act(async () =>
    report?.({ ...state, quarks: [{ ...quark, enabled: false, status: "disabled" }] }),
  );
  expect(container.textContent).not.toContain("catalog fields");
  expect(container.textContent).toContain("Board is off.");
  // Quarks, where its page is, stays the one chosen in the rail.
  expect(railButton("Quarks")?.getAttribute("aria-current")).toBe("page");
  await click(exactButton("Turn on"));
  // The press's own wait, said at once where the button was.
  expect(waitingLines(container)).toEqual([{ text: "Turning on Board", shown: true }]);
  await act(async () => taken());
  expect(asked).toEqual(["board on"]);

  // On, but its process failed: its page says why in its place, with Start again.
  await act(async () =>
    report?.({
      ...state,
      quarks: [{ ...quark, status: "failed", error: "It ran out of memory." }],
    }),
  );
  await click(tab("Settings"));
  expect(container.textContent).not.toContain("catalog fields");
  expect(container.textContent).toContain("It ran out of memory.");
  await click(exactButton("Start again"));
  expect(asked).toEqual(["board on", "board again"]);
});

it("a quark overview redraws notifications and consent as main pushes them", async () => {
  const board = descriptor();
  const desktop = bridge({ quarks: [board], hostStatus: "ready" });
  let push = (_: import("../src/sdk/notifications.ts").NotificationsView) => {};
  desktop.notifications = {
    ...desktop.notifications,
    subscribe: (listener) => {
      push = listener;
      return () => {};
    },
  };
  await render(
    <MatterApp
      bridge={desktop}
      loadQuark={async () => ({ default: oneScreen({ View: () => <div>board view</div> }) })}
    />,
  );
  await openSettings();
  await openQuarkPage("Board");
  await act(async () =>
    push({
      allowed: { [board.installation]: true },
      unseen: [
        {
          id: "fresh",
          at: 1,
          quark: {
            id: board.manifest.id,
            title: board.manifest.title,
            installation: board.installation,
          },
          notification: { title: "Report arrived" },
        },
      ],
    }),
  );
  expect(container.querySelector('[aria-label="Dismiss Report arrived"]')?.textContent).toBe(
    "Dismiss",
  );
  const toggle = () =>
    container.querySelector('[role="switch"][aria-label="Let Board notify you"]');
  expect(toggle()?.getAttribute("aria-checked")).toBe("true");
  await act(async () => push({ allowed: { [board.installation]: false }, unseen: [] }));
  expect(container.querySelector('[aria-label="Dismiss Report arrived"]')).toBeNull();
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
});
