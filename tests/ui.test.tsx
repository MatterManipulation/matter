// @vitest-environment jsdom
import { act, type ReactElement, use, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AgentView } from "../src/agent/view.ts";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { commandKey } from "../src/renderer/command-key.ts";
import { stageMark } from "../src/renderer/mark-place.ts";
import { Nucleus } from "../src/renderer/Nucleus.tsx";
import { started } from "../src/renderer/window-area.ts";
import type { Appearance, ThemePalette } from "../src/sdk/appearance.ts";
import type { BackgroundRef } from "../src/sdk/backgrounds.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { scopeSelector } from "../src/sdk/quark-scope.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { ConfirmModal } from "../src/ui/index.tsx";
import { tabStops } from "../src/ui/tab-stops.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { agentBridge, desktopBridge, matterConversation } from "./bridge-fixture.ts";
import { boxText, messageBox } from "./message-box-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";
import { container, root, rootPerTest } from "./page-root.ts";
import { quarkOf, quarkWindow, WITH_WINDOW } from "./window-fixture.ts";

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

afterEach(() => {
  delete window.matterAgent;
  forgetConversations();
  vi.restoreAllMocks();
});
rootPerTest();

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

function button(label: string) {
  return (
    [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(label)) ??
    null
  );
}

function exactButton(label: string) {
  return (
    [...container.querySelectorAll("button")].find((item) => item.textContent === label) ?? null
  );
}

/** Matter's mark, the nucleus's button; a conversation has menu buttons of its own. */
const MARK = 'button[aria-haspopup="dialog"][aria-label^="Matter"]';
/** Opens the nucleus's menu, where Settings, the quarks and Matter's status are. */
async function openMenu() {
  const mark = container.querySelector(MARK);
  if (mark?.getAttribute("aria-expanded") !== "true") await click(mark);
}
async function openSettings() {
  await openMenu();
  await click(container.querySelector('button[aria-label="Settings"]'));
  await vi.waitFor(
    () =>
      expect(
        container.querySelector<HTMLInputElement>('input[aria-label="Search settings"]'),
      ).toBeTruthy(),
    { timeout: 5_000 },
  );
}

/** The bar's field, while it is open. */
const paletteField = () =>
  document.querySelector<HTMLInputElement>('.palette input[role="combobox"]');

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

const descriptor = () =>
  quarkOf(
    "board",
    {
      ...WITH_WINDOW,
      title: "Board",
      backend: { entry: "matter/backend.mjs" },
      window: { width: 980, height: 640 },
      views: ONE_SCREEN_VIEWS,
    },
    {
      run: 1,
      rendererUrl: "app://matter/quarks/board/ui.js",
      iconUrl: "app://matter/quarks/board/icon.svg",
    },
  );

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

  it("distinguishes saved and empty secrets and opens the right card", async () => {
    const board = descriptor();
    board.manifest.settingRows = [
      {
        key: "service",
        kind: "secret",
        title: "Service token",
        help: "Read traffic.",
        secret: "analytics",
      },
      {
        key: "cost",
        kind: "secret",
        title: "Billing token",
        help: "Read costs.",
        secret: "billing",
      },
    ];
    board.savedSecretRows = ["service"];
    const requestSettingSecret = vi.fn(async () => ({ ok: true as const, set: "analytics" }));
    await render(
      <MatterApp
        bridge={bridge({ quarks: [board], hostStatus: "ready" }, { requestSettingSecret })}
        loadQuark={async () => ({ default: oneScreen({ View: () => null }) })}
      />,
    );
    await openSettings();
    await openQuarkPage("Board");
    await click(tab("Settings"));
    const replace = container.querySelector('[aria-label="Replace Service token"]');
    expect(replace?.closest("fieldset")?.textContent).toContain("Saved");
    const empty = container.querySelector('[aria-label="Set Billing token"]');
    expect(empty?.textContent).toBe("Set…");
    expect(empty?.closest("fieldset")?.textContent).not.toContain("Saved");
    await click(replace);
    expect(requestSettingSecret).toHaveBeenCalledWith(
      { id: "board", installation: board.installation, revision: board.revision },
      "analytics",
    );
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
    await vi.waitFor(() => expect(scrolled).toEqual([{ to: "Storage", above: false }]));
    await arrive("connections", "guides", "storage");
    // Drawn, the pages above push Storage down: it is brought back into view, once.
    expect(scrolled).toEqual([
      { to: "Storage", above: false },
      { to: "Storage", above: true },
    ]);
  });

  it("draws a quark's allowed actions on its page and in the whole list, held off until what they need is set", async () => {
    const board = descriptor();
    board.manifest.settingsPages = [{ id: "identity", title: "Identity" }];
    board.manifest.permissions = [
      { id: "tunnels", title: "Open tunnels" },
      { id: "pg-creds", title: "Get database credentials" },
    ];
    board.manifest.operations = [
      {
        description: "For agents",
        service: "board.agent",
        inputSchema: { type: "object" as const },
        name: "open",
        member: "open",
        title: "Open a tunnel",
        effect: "write",
        permission: "tunnels",
      },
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
    expect(container.textContent).toContain("Needs a Vault username");
    await click(toggle("Open tunnels"));
    expect(desktop.setPermission).toHaveBeenCalledWith("board", "r1", "tunnels", false);
    await click(exactButton("Settings →"));
    expect(selectedTab()).toBe("Settings");
    // The whole list: Matter's own first, then the quark's, as on its page.
    await click(tab("Allowed actions"));
    await click(exactButton("All allowed actions →"));
    expect(toggle("Let agents see Matter's windows")?.getAttribute("aria-checked")).toBe("true");
    expect(toggle("Open tunnels")?.getAttribute("aria-checked")).toBe("true");
    expect(toggle("Get database credentials")?.disabled).toBe(true);
    await click(exactButton("Settings →"));
    expect(selectedTab()).toBe("Settings");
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
    // Undo starts Sonner's delayed removal. Finish both callbacks before
    // jsdom closes the window they update.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    // The newest goes back one; the oldest, to the look before both.
    await click(undos()[0] ?? null);
    expect(save).toHaveBeenLastCalledWith(lighter);
    await click(undos().at(-1) ?? null);
    expect(save).toHaveBeenLastCalledWith(start);
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    expect(undos()).toHaveLength(0);
  });

  it("takes a background that throws down to the plain stage, and says so", async () => {
    const throwing = async (): Promise<QuarkUiModule> => ({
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

  it("Tab in the bar with words sends them to Matter, its window opens and its box has the focus, empty", async () => {
    const conversation = matterConversation();
    const view = {
      engines: {},
      session: {
        engine: "claude",
        auth: { state: "signedIn", label: "Claude" },
        connection: { state: "ready" },
        options: [],
        running: false,
        queued: [],
        approvals: [],
        questions: [],
        commands: [],
      },
    } as unknown as AgentView;
    conversation.view(view);
    const agent = agentBridge({ conversation: conversation.group, view: async () => view });
    window.matterAgent = agent;
    // Opened from a field in a quark's window, which must not get the focus back.
    leftOpen("board");
    await render(
      <MatterApp
        bridge={{ ...bridge({ quarks: [descriptor()], hostStatus: "ready" }), platform: "linux" }}
        agentBridge={agent}
        loadQuark={async () => ({
          default: oneScreen({ View: () => <input aria-label="Note" /> }),
        })}
      />,
    );
    const note = await vi.waitFor(() => {
      const found = container.querySelector<HTMLInputElement>('input[aria-label="Note"]');
      if (!found) throw new Error("No note yet");
      return found;
    });
    note.focus();
    await act(async () => {
      note.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    });
    const field = paletteField();
    if (!field) throw new Error("No bar");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        field,
        "Why did the build fail?",
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    });
    await vi.waitFor(() =>
      expect(conversation.asked).toEqual([
        { op: "send", id: expect.any(String), text: "Why did the build fail?" },
      ]),
    );
    const box = await vi.waitFor(() => messageBox(container, "Message Matter"));
    await vi.waitFor(() => expect(document.activeElement).toBe(box));
    expect(boxText(box)).toBe("");
  });

  it("Command K opens the bar and closes it again, the focus back where it was", async () => {
    leftOpen("board");
    await render(
      <MatterApp
        bridge={{ ...bridge({ quarks: [descriptor()], hostStatus: "ready" }), platform: "linux" }}
        loadQuark={async () => ({
          default: oneScreen({ View: () => <input aria-label="Note" /> }),
        })}
      />,
    );
    const note = await vi.waitFor(() => {
      const found = container.querySelector<HTMLInputElement>('input[aria-label="Note"]');
      if (!found) throw new Error("No note yet");
      return found;
    });
    note.focus();
    const ctrlK = () =>
      act(async () => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
        );
      });
    await ctrlK();
    expect(document.activeElement).toBe(paletteField());
    await ctrlK();
    expect(paletteField()).toBeNull();
    expect(document.activeElement).toBe(note);
  });

  it("neither Command K nor the command key twice opens the bar behind another dialog over Matter", async () => {
    leftOpen("board");
    await render(
      <MatterApp
        bridge={{ ...bridge({ quarks: [descriptor()], hostStatus: "ready" }), platform: "linux" }}
      />,
    );
    const over = document.createElement("div");
    over.setAttribute("role", "dialog");
    over.setAttribute("aria-modal", "true");
    const inside = document.createElement("button");
    over.append(inside);
    document.body.append(over);
    onTestFinished(() => over.remove());
    inside.focus();
    const key = (init: KeyboardEventInit, type = "keydown") =>
      act(async () => {
        inside.dispatchEvent(new KeyboardEvent(type, { bubbles: true, ...init }));
      });
    await key({ key: "k", ctrlKey: true });
    for (const _ of [1, 2]) {
      await key({ key: "Control", ctrlKey: true });
      await key({ key: "Control" }, "keyup");
    }
    expect(paletteField()).toBeNull();
  });

  it("Tab in the bar with nothing typed opens Matter's window, and the bar closes", async () => {
    await render(<MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} />);
    // The empty stage's bar is open by itself, its field holding the focus.
    const field = paletteField();
    expect(field).not.toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="Matter"]')).toBeNull();
    await act(async () => {
      field?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    });
    expect(paletteField()).toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="Matter"]')).not.toBeNull();
  });

  it("with nothing matching, Return in the bar sends nothing, and a press on what takes no focus in it leaves it open", async () => {
    await render(<MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} />);
    const field = paletteField();
    if (!field) throw new Error("No bar");
    // Shift+Tab from the empty field goes round to the bar's last stop, not out of it.
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
      );
    });
    const bar = document.querySelector("[data-matter-bar]");
    expect(document.activeElement).toBe(tabStops(bar as HTMLElement).at(-1));
    field.focus();
    await act(async () => change(field, "zzqx"));
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"][aria-label="Matter"]')).toBeNull();
    // The focus goes nowhere, as a press on the bar's padding sends it.
    await act(async () => field.blur());
    expect(paletteField()?.value).toBe("zzqx");
    await vi.waitFor(() => expect(document.activeElement).toBe(paletteField()));
  });

  it("the empty stage's bar goes as a window comes while untouched, and stays once typed in or opened by hand", async () => {
    const mark = (empty: boolean) => (
      <Nucleus
        fills={false}
        palette={appearanceSnapshot().themes[0]?.palette as ThemePalette}
        label="Matter"
        working={false}
        waiting={false}
        notified={false}
        trouble={undefined}
        place={stageMark()}
        empty={empty}
        command={commandKey("linux")}
        dictation={undefined}
        voice={() => 0}
      >
        {() => <input aria-label="Words" />}
      </Nucleus>
    );
    const words = () => document.querySelector<HTMLInputElement>('input[aria-label="Words"]');
    await render(mark(true));
    await render(mark(false));
    expect(words()).toBeNull();
    await render(mark(true));
    const typed = words();
    if (!typed) throw new Error("No bar");
    await act(async () => change(typed, "half a thought"));
    await render(mark(false));
    expect(words()?.value).toBe("half a thought");
    // Put away, then opened by hand: a window coming leaves it too.
    await click(container.querySelector(MARK));
    await render(mark(true));
    if (words()) await click(container.querySelector(MARK));
    await click(container.querySelector(MARK));
    await render(mark(false));
    expect(words()).not.toBeNull();
  });

  it("⇧⌘D puts the windows away and brings them back, over the bar the empty stage opens and over one opened by hand", async () => {
    leftOpen("board");
    await render(
      <MatterApp
        bridge={bridge({ quarks: [descriptor()], hostStatus: "ready" })}
        loadQuark={async () => ({ default: oneScreen({ View: () => <p>Board view</p> }) })}
      />,
    );
    const shown = () => container.querySelector(".floating-window:not([hidden])") !== null;
    const press = () =>
      act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", { key: "d", metaKey: true, shiftKey: true, bubbles: true }),
        );
      });
    await vi.waitFor(() => expect(shown()).toBe(true));
    await press();
    expect(shown()).toBe(false);
    expect(paletteField()).not.toBeNull();
    await press();
    expect(shown()).toBe(true);
    expect(paletteField()).toBeNull();
    // Nothing in it had the focus: the window in front takes it.
    const inWindow = () =>
      vi.waitFor(() => expect(document.activeElement?.closest("[data-window-id]")).not.toBeNull());
    await inWindow();
    // Away again, the bar put away and opened by hand: it goes as they come back.
    await press();
    await click(container.querySelector(MARK));
    container.querySelector<HTMLElement>(MARK)?.focus();
    await click(container.querySelector(MARK));
    expect(paletteField()).not.toBeNull();
    await press();
    expect(shown()).toBe(true);
    expect(paletteField()).toBeNull();
    // The mark had the focus before the bar: the window takes it all the same.
    await inWindow();
    // A field outside the windows, as a card's note, keeps it.
    const note = document.createElement("input");
    container.append(note);
    note.focus();
    await press();
    await press();
    expect(shown()).toBe(true);
    await act(async () => new Promise((drawn) => requestAnimationFrame(() => drawn())));
    expect(document.activeElement).toBe(note);
    note.remove();
  });

  it("⇧⌘D with no window to bring back leaves the empty stage's bar open", async () => {
    await render(<MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} />);
    expect(paletteField()).not.toBeNull();
    await act(async () => {
      paletteField()?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "d", metaKey: true, shiftKey: true, bubbles: true }),
      );
    });
    expect(paletteField()).not.toBeNull();
  });

  it("⌘, opens Settings over the bar, the empty stage's and one opened by hand, and Settings has the focus", async () => {
    await render(<MatterApp bridge={bridge({ quarks: [], hostStatus: "ready" })} />);
    const settings = () =>
      container.querySelector('[data-window-id="settings"] .floating-window:not([hidden])');
    const press = () =>
      act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", { key: ",", code: "Comma", metaKey: true, bubbles: true }),
        );
      });
    const opened = () =>
      vi.waitFor(() => {
        expect(settings()?.contains(document.activeElement)).toBe(true);
        expect(paletteField()).toBeNull();
      });
    expect(paletteField()).not.toBeNull();
    await press();
    await opened();
    await click(container.querySelector(MARK));
    expect(paletteField()).not.toBeNull();
    await press();
    await opened();
  });

  it("an element that says it keeps its keys keeps Ctrl+K off a Mac while it has the focus", async () => {
    await render(
      <MatterApp bridge={{ ...bridge({ quarks: [], hostStatus: "ready" }), platform: "linux" }} />,
    );
    // The empty stage's bar, open by itself, is put away first.
    if (paletteField()) await click(container.querySelector(MARK));
    const terminal = document.createElement("div");
    terminal.setAttribute("data-matter-keeps-keys", "");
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
    expect(paletteField()).toBeNull();
    terminal.blur();
    await ctrlK();
    expect(paletteField()).not.toBeNull();
    terminal.remove();
  });
});
