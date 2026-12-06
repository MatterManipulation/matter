// @vitest-environment jsdom
import { useAtomValue } from "@effect/atom-react/Hooks";

import { act, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { AgentView } from "../src/agent/view.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import type { SettingValues } from "../src/renderer/settings/catalog.ts";
import { GeneralSettings } from "../src/renderer/settings/GeneralSettings.tsx";
import { SettingsStateContext } from "../src/renderer/settings/Setting.tsx";
import { SettingsSearch } from "../src/renderer/settings/SettingsSearch.tsx";
import { keepViewPreferencesAtom, viewPreferencesAtom } from "../src/renderer/shell/preferences.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { useRequest } from "../src/renderer/shell/use-request.ts";
import { type Appearance, DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { Problem } from "../src/sdk/errors.ts";
import type { AgentPreferences, ViewPreferences } from "../src/sdk/preferences.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { viewOf } from "./agent-store-fixture.tsx";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { agentBridge, desktopBridge, refused } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
});
afterEach(async () => {
  forgetConversations();
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

/** Matter with no quarks, its view's preferences (or why both halves can't
 * be read) and agents' sight of its windows as given, saving what Settings saves. */
async function open(
  preferences: ViewPreferences | { problem: Problem } = {},
  { seeWindows = true, agent }: { seeWindows?: boolean; agent?: AgentView } = {},
) {
  const saved = {
    appearance: [] as Appearance[],
    preferences: [] as (ViewPreferences | AgentPreferences)[],
    defaultsWritten: 0,
    seeWindows: [] as boolean[],
  };
  const bridge: DesktopBridge = desktopBridge({
    platform: "darwin",
    state: async () => ({
      quarks: [],
      hostStatus: "ready",
      permissions: { installations: {}, seeWindows },
    }),
    windows: {
      setSeeWindows: async (on) => void saved.seeWindows.push(on),
    },
    appearance: {
      snapshot: appearanceSnapshot(),
      save: async (next) => void saved.appearance.push(next),
    },
    viewPreferences: {
      snapshot:
        "problem" in preferences
          ? { ok: false, problem: preferences.problem }
          : { ok: true, preferences },
      save: async (next) => void saved.preferences.push(next),
      restoreDefaults: async () => {
        saved.defaultsWritten += 1;
        return { ok: true, preferences: {} };
      },
    },
    agentPreferences: {
      snapshot:
        "problem" in preferences
          ? { ok: false, problem: preferences.problem }
          : { ok: true, preferences: {} },
      save: async (next) => void saved.preferences.push(next),
      restoreDefaults: async () => {
        saved.defaultsWritten += 1;
        return { ok: true, preferences: {} };
      },
    },
  });
  await act(async () =>
    root.render(
      <MatterApp bridge={bridge} agentBridge={agent && agentBridge({ view: async () => agent })} />,
    ),
  );
  await act(async () => {});
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        'button[aria-haspopup="menu"][aria-label^="Matter"][aria-expanded="false"]',
      )
      ?.click(),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')?.click(),
  );
  return { saved };
}

/** General's rows with their real state boundary, without the desktop shell. */
async function openGeneral(preferences: ViewPreferences = {}) {
  const saved: ViewPreferences[] = [];
  function General() {
    const [values, setValues] = useState<SettingValues>({
      view: preferences,
      agents: {},
      appearance: DEFAULT_APPEARANCE,
      dictationKey: "either",
      seeWindows: true,
      changeLook: true,
    });
    return (
      <SettingsStateContext.Provider
        value={{
          values,
          found: undefined,
          apply: (next) => {
            saved.push(next.view ?? {});
            setValues(next);
          },
        }}
      >
        <GeneralSettings onSound={() => {}} />
      </SettingsStateContext.Provider>
    );
  }
  await act(async () => root.render(<General />));
  return { saved: { preferences: saved } };
}

const field = () =>
  container.querySelector<HTMLInputElement>('input[aria-label="Search settings"]');
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
/** A row's menu: the button showing its value. */
const menuOf = (at: Element | null | undefined) =>
  at?.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]') ?? null;
const optionNames = () =>
  [...container.querySelectorAll('[role="option"]')].map((option) => option.getAttribute("title"));
/** Opens `at`'s menu and picks the option named `name`. */
async function pick(at: Element | null | undefined, name: string) {
  await click(menuOf(at));
  await click(
    [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (option) => option.getAttribute("title") === name,
    ) ?? null,
  );
}
const press = (target: Element | null, key: string) =>
  act(async () => {
    target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
/** What the search lists, each as its name and where it is. */
const found = () =>
  [...container.querySelectorAll('[aria-label="Settings found"] [role="option"]')].map(
    (option) => option.textContent,
  );
function accessibleText(node: Node | null): string {
  if (!node || (node instanceof Element && node.getAttribute("aria-hidden") === "true")) return "";
  return node.nodeType === Node.TEXT_NODE
    ? (node.textContent ?? "")
    : [...node.childNodes].map(accessibleText).join("");
}
/** A setting's row, by the name it shows. */
const row = (name: string) =>
  [...container.querySelectorAll<HTMLFieldSetElement>("fieldset[aria-labelledby]")].find(
    (group) =>
      group
        .getAttribute("aria-labelledby")
        ?.split(/\s+/)
        .map((id) => accessibleText(document.getElementById(id)))
        .join(" ") === name,
  );
const title = () => container.querySelector("h2")?.textContent;
const button = (text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find((each) =>
    each.textContent?.includes(text),
  );
const click = (element: HTMLElement | undefined | null) =>
  act(async () => {
    if (!element) throw new Error("Nothing to click");
    element.click();
  });

// Fails if the sidebar's field shows "Search settings": cut to "Search setting"
// in a narrow sidebar with a monospace font, where "Search" fits in any.
test("Settings' search field shows one word in its narrow sidebar, and keeps its whole name", async () => {
  await act(async () =>
    root.render(<SettingsSearch quarks={[]} onTheComputer onPick={() => {}} />),
  );
  expect(field()?.placeholder).toBe("Search");
});

test("Settings' icon-only clear button shows its name on keyboard focus", async () => {
  await act(async () =>
    root.render(<SettingsSearch quarks={[]} onTheComputer onPick={() => {}} />),
  );
  await act(async () => type(field() as HTMLInputElement, "time"));
  const clear = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Clear Search settings"]',
  );
  if (!clear) throw new Error("Missing clear button");
  await act(async () => clear.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Clear");
  await click(clear);
  expect(field()?.value).toBe("");
  expect(document.activeElement).toBe(field());
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

test("Settings opens on You, and its search finds one setting by a word it never shows", async () => {
  await open();
  expect(title()).toBe("You");
  await act(async () => type(field() as HTMLInputElement, "24-hour"));
  expect(found()).toEqual(["Time formatGeneral"]);
  await act(async () => type(field() as HTMLInputElement, "nothing like it"));
  expect(container.textContent).toContain("No setting matches that.");
});

test("a search's pick opens its page, gives its row the focus, opening Advanced for a folded one, and empties the search", async () => {
  await open();
  await act(async () => type(field() as HTMLInputElement, "saturation"));
  expect(found()[0]).toBe("Glass controlsAppearance");
  // Folded under Advanced, it isn't drawn until a pick opens the fold.
  expect(row("Glass controls")).toBeUndefined();
  await press(field(), "Enter");
  expect(title()).toBe("Appearance");
  // The list lies over the navigation, so a pick puts it away, and the field
  // empties for the next search.
  expect(found()).toEqual([]);
  expect(field()?.value).toBe("");
  expect(field()?.getAttribute("spellcheck")).toBe("false");
  const glass = row("Glass controls");
  expect(document.activeElement).toBe(glass);
  expect(button("Advanced")?.getAttribute("aria-expanded")).toBe("true");
  // The arrows move through what it found; a click picks too.
  await act(async () => type(field() as HTMLInputElement, "time"));
  await press(field(), "ArrowDown");
  expect(container.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe(
    found()[1],
  );
  await click(container.querySelector<HTMLElement>('[role="option"]'));
  expect(title()).toBe("General");
  expect(document.activeElement).toBe(row("Time format"));
});

test("a search brings an engine's row into view and marks it, picked again or not", async () => {
  await open({}, { agent: viewOf() });
  const scrolled: Element[] = [];
  const before = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  onTestFinished(() => {
    Element.prototype.scrollIntoView = before;
  });
  for (const name of ["Codex", "OpenCode", "OpenCode"]) {
    await act(async () => type(field() as HTMLInputElement, name));
    expect(found()[0]).toBe(`${name}Agent`);
    scrolled.length = 0;
    await press(field(), "Enter");
    expect(title()).toBe("Agent");
    const picked = row(name);
    expect(picked).toBeDefined();
    expect(document.activeElement).toBe(picked);
    expect(picked?.getAttribute("aria-current")).toBe("true");
    expect(scrolled.at(-1)).toBe(picked);
  }
});

test("Notifications and Sound are two switches over one choice, writing each of its four values", async () => {
  const { saved } = await openGeneral();
  const toggle = (name: string) =>
    click(row(name)?.querySelector<HTMLButtonElement>('[role="switch"]'));
  const on = (name: string) =>
    row(name)?.querySelector('[role="switch"]')?.getAttribute("aria-checked");
  expect([on("Notifications"), on("Sound")]).toEqual(["true", "false"]);
  await toggle("Sound");
  expect(saved.preferences.at(-1)).toEqual({ notify: "both" });
  await toggle("Notifications");
  expect(saved.preferences.at(-1)).toEqual({ notify: "sound" });
  await toggle("Sound");
  expect(saved.preferences.at(-1)).toEqual({ notify: "off" });
  expect([on("Notifications"), on("Sound")]).toEqual(["false", "false"]);
  // Notifications alone is the default, which is left out.
  await toggle("Notifications");
  expect(saved.preferences.at(-1)).toEqual({});
  // Cards for other conversations follow Notifications: no row of their own.
  expect(row("Notify for other conversations")).toBeUndefined();
});

test("Settings → Chat sets when Enter sends and how many of agents' steps show, each found by a search, saved only while it differs from its default", async () => {
  const { saved } = await open();
  // Found by words the rows never show.
  await act(async () => type(field() as HTMLInputElement, "zen"));
  expect(found()[0]).toBe("Tool activityChat");
  await act(async () => type(field() as HTMLInputElement, "newline"));
  expect(found()[0]).toBe("Send withChat");
  await press(field(), "Enter");
  expect(title()).toBe("Chat");
  expect(row("Send with")?.textContent).toContain("Shift+Enter starts a new line.");
  // Its own row says the rule a phone or tablet keeps, as the search finds it.
  expect(row("Send with")?.textContent).toContain(
    "On a phone or tablet, Return starts a new line and the Send button sends.",
  );
  await click(menuOf(row("Send with")));
  expect(optionNames()).toEqual(["Enter", "⌘ Enter for several lines", "⌘ Enter"]);
  await click(menuOf(row("Send with")));
  await pick(row("Send with"), "⌘ Enter");
  await pick(row("Tool activity"), "Answers only");
  expect(saved.preferences.at(-1)).toEqual({ send: "mod-enter", toolCalls: "zen" });
  await pick(row("Send with"), "Enter");
  expect(saved.preferences.at(-1)).toEqual({ toolCalls: "zen" });
});

/** Restore defaults' dialog, confirmed. */
async function confirmRestore() {
  await click(button("Restore defaults…"));
  const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
  const items = [...(dialog?.querySelectorAll("li") ?? [])].map((item) => item.textContent);
  await click(
    [...(dialog?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent === "Restore",
    ) as HTMLButtonElement,
  );
  return items;
}

test("Restore defaults shows only when something would change", async () => {
  await openGeneral();
  expect(button("Restore defaults…")).toBeUndefined();
  await act(async () => root.unmount());
  root = createRoot(container);
  await openGeneral({ timeFormat: "24h" });
  expect(button("Restore defaults…")).toBeDefined();
});

test("the arrow keys bring the result they select into view, wherever the list has scrolled", async () => {
  // jsdom lays nothing out: what is asked to come into view is what shows.
  const shown: string[] = [];
  const before = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    shown.push(this.textContent ?? "");
  };
  onTestFinished(() => {
    Element.prototype.scrollIntoView = before;
  });
  await open();
  const input = field() as HTMLInputElement;
  await act(async () => type(input, "a"));
  for (let step = 0; step < 3; step += 1) await press(input, "ArrowDown");
  const selected = container.querySelector('[aria-label="Settings found"] [aria-selected="true"]');
  expect(shown.at(-1)).toBe(selected?.textContent);
  expect(found().indexOf(selected?.textContent ?? "")).toBe(3);
});

test("Restore defaults lists exactly what was changed, then puts it all back", async () => {
  const { saved } = await open({ timeFormat: "24h", notify: "both" });
  await click(button("General"));
  // Another page's change counts too.
  await click(button("Appearance"));
  await act(async () =>
    container
      .querySelector<HTMLInputElement>('fieldset[aria-label="Density"] input[value="compact"]')
      ?.click(),
  );
  await click(button("General"));
  expect(await confirmRestore()).toEqual([
    "Notifications · General",
    "Time format · General",
    "Density · Appearance",
  ]);
  expect(saved.preferences.at(-1)).toEqual({});
  expect(saved.appearance.at(-1)).toEqual(DEFAULT_APPEARANCE);
  expect(button("Restore defaults…")).toBeUndefined();
});

test("preferences that can't be read show so in place of their controls, save nothing, and Restore defaults writes the defaults over them", async () => {
  const { saved } = await open({
    problem: { code: "HOME_FILE_UNREADABLE", message: "A file Matter keeps can't be read" },
  });
  await click(button("General"));
  const time = () => row("Time format");
  expect(time()?.textContent).toContain("Matter couldn't read this setting.");
  expect(menuOf(time())).toBeNull();
  await click(button("Agent"));
  await click(button("Advanced"));
  expect(row("Continue cut-off work")).toBeDefined();
  expect(row("Continue cut-off work")?.querySelector('[role="switch"]')).toBeNull();
  await click(button("General"));
  expect(await confirmRestore()).toEqual([
    "Notifications · General, can't be read",
    "Time format · General, can't be read",
    "Send with · Chat, can't be read",
    "Tool activity · Chat, can't be read",
    "Wrap code · Chat, can't be read",
    "Continue cut-off work · Agent, can't be read",
    "Quick answers · Agent, can't be read",
    "Fallback model · Agent, can't be read",
  ]);
  // Each half once.
  expect(saved.defaultsWritten).toBe(2);
  expect(saved.preferences).toEqual([]);
  expect(menuOf(time())?.textContent).toMatch(/^System/);
  expect(button("Restore defaults…")).toBeUndefined();
});

test("a search for Restore defaults lands on its button in General's head", async () => {
  await open({ timeFormat: "24h" });
  await act(async () => type(field() as HTMLInputElement, "Restore defaults"));
  await press(field(), "Enter");
  expect(title()).toBe("General");
  expect(document.activeElement).toBe(button("Restore defaults…"));
  expect(button("Restore defaults…")?.closest("header")).not.toBeNull();
});

test("agents' sight of Matter's windows counts as a setting: Restore defaults lists it and puts it back", async () => {
  const { saved } = await open({}, { seeWindows: false });
  await click(button("General"));
  expect(await confirmRestore()).toEqual(["Let agents see Matter's windows · Allowed actions"]);
  expect(saved.seeWindows).toEqual([true]);
});

test("the palette finds a single setting, and opens Settings at its row", async () => {
  await open();
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
  });
  const palette = document.querySelector<HTMLInputElement>('.palette input[role="combobox"]');
  await act(async () => type(palette as HTMLInputElement, "chime"));
  expect(
    document.querySelector('.palette [role="option"][aria-selected="true"] .palette-title')
      ?.textContent,
  ).toBe("Sound");
  await press(palette, "Enter");
  expect(title()).toBe("General");
  expect(document.activeElement).toBe(row("Sound"));
});

test("Settings' sidebar lists Matter's pages, each once; Shortcuts is a part of General and Version is on About", async () => {
  await open();
  const pages = [
    ...(container
      .querySelector('nav[aria-label="Settings sections"]')
      ?.querySelectorAll("button") ?? []),
  ].map((each) => each.textContent);
  expect(pages).toEqual([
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
  await click(page("General") ?? null);
  expect(title()).toBe("General");
  expect(row("Version 2026.11.01.10")).toBeUndefined();
  expect(container.querySelector('section[aria-label="Updates"]')).toBeNull();
  expect(container.querySelector('section[aria-label="Shortcuts"]')).not.toBeNull();
  await click(page("About") ?? null);
  expect(title()).toBe("About");
  expect(row("Version 2026.11.01.10")).toBeDefined();
});

test("a search for Shortcuts lands on its part of General, Updates on About's Version row, and a command on its row", async () => {
  await open();
  await act(async () => type(field() as HTMLInputElement, "Shortcuts"));
  expect(found()[0]).toBe("ShortcutsGeneral");
  await press(field(), "Enter");
  expect(title()).toBe("General");
  expect(document.activeElement?.closest("section")?.getAttribute("aria-label")).toBe("Shortcuts");
  await act(async () => type(field() as HTMLInputElement, "Updates"));
  expect(found()[0]).toBe("Version and updatesAbout");
  await press(field(), "Enter");
  expect(title()).toBe("About");
  expect(document.activeElement).toBe(row("Version 2026.11.01.10"));
  await act(async () => type(field() as HTMLInputElement, "Open Settings"));
  await press(field(), "Enter");
  expect(title()).toBe("General");
  expect(document.activeElement?.closest('section[aria-label="Shortcuts"]')).not.toBeNull();
});

test("Continue cut-off work folds under Agent's Advanced, and a search opens the fold", async () => {
  await open();
  await click(page("Agent") ?? null);
  expect(title()).toBe("Agent");
  expect(row("Continue cut-off work")).toBeUndefined();
  await act(async () => type(field() as HTMLInputElement, "cut-off"));
  await press(field(), "Enter");
  expect(title()).toBe("Agent");
  expect(document.activeElement).toBe(row("Continue cut-off work"));
  expect(button("Advanced")?.getAttribute("aria-expanded")).toBe("true");
});

test("Advanced opens and closes its rows without changing their values", async () => {
  const { saved } = await open();
  await click(page("Agent") ?? null);
  expect(button("Advanced")?.getAttribute("aria-expanded")).toBe("false");
  expect(row("Continue cut-off work")).toBeUndefined();
  await click(button("Advanced"));
  expect(button("Advanced")?.getAttribute("aria-expanded")).toBe("true");
  expect(row("Continue cut-off work")).toBeDefined();
  await click(button("Advanced"));
  expect(row("Continue cut-off work")).toBeUndefined();
  expect(saved.preferences).toEqual([]);
});

/** Every element Matter's window measures is `width` wide, as in a window
 * that narrow, until the window is made another width. */
function measuredAt(width: number) {
  let wide = width;
  const heard = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly tell: () => void;
      constructor(callback: ResizeObserverCallback) {
        this.tell = () => {
          for (const target of this.elements) {
            const size = { inlineSize: wide, blockSize: 640 };
            callback(
              [{ target, borderBoxSize: [size], contentRect: { width: wide } } as never],
              this as never,
            );
          }
        };
      }
      private readonly elements = new Set<Element>();
      observe(element: Element) {
        this.elements.add(element);
        heard.add(this.tell);
        this.tell();
      }
      unobserve() {}
      disconnect() {
        heard.delete(this.tell);
      }
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return (next: number) =>
    act(async () => {
      wide = next;
      for (const tell of heard) tell();
    });
}
const toggle = (label: "Hide sidebar" | "Show sidebar") =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const page = (label: string) =>
  [
    ...(container
      .querySelector('nav[aria-label="Settings sections"]')
      ?.querySelectorAll("button") ?? []),
  ].find((each) => each.textContent === label);

test("in a window too narrow for the sidebar beside the page, it starts put away and opens over the page; a page picked there shows, the sidebar put away and the focus on the page", async () => {
  measuredAt(330);
  await open();
  expect(toggle("Show sidebar")).not.toBeNull();
  await click(toggle("Show sidebar"));
  await click(page("Appearance"));
  expect(title()).toBe("Appearance");
  expect(toggle("Show sidebar")).not.toBeNull();
  expect(document.activeElement?.textContent).toBe("Appearance");
});

test("in a window too narrow for both, Escape puts the open sidebar away and gives the focus to its toggle, and so does a click beside it", async () => {
  measuredAt(330);
  await open();
  await click(toggle("Show sidebar"));
  expect(toggle("Hide sidebar")).not.toBeNull();
  const input = field() as HTMLInputElement;
  input.focus();
  await press(input, "Escape");
  expect(document.activeElement).toBe(toggle("Show sidebar"));

  // Opened again from its toggle, it takes the focus, so Escape puts it away once more.
  await click(toggle("Show sidebar"));
  expect(toggle("Hide sidebar")).not.toBeNull();
  await press(document.activeElement, "Escape");
  expect(document.activeElement).toBe(toggle("Show sidebar"));
  await click(toggle("Show sidebar"));
  await click(container.querySelector<HTMLElement>("h2"));
  expect(toggle("Show sidebar")).not.toBeNull();
});

test("in a window too narrow for both, Enter on a search result shows its page and puts the sidebar away, as a click does", async () => {
  measuredAt(330);
  await open();
  await click(toggle("Show sidebar"));
  const input = field() as HTMLInputElement;
  input.focus();
  await act(async () => type(input, "galaxy"));
  await press(input, "Enter");
  expect(title()).toBe("Appearance");
  expect(toggle("Show sidebar")).not.toBeNull();
});

test("the person's own choice for the sidebar comes back as the window widens, whatever its drawer did while narrow", async () => {
  const widen = measuredAt(900);
  await open();
  expect(toggle("Hide sidebar")).not.toBeNull();
  await widen(330);
  expect(toggle("Show sidebar")).not.toBeNull();
  await widen(900);
  expect(toggle("Hide sidebar")).not.toBeNull();

  // Put away by the person, it stays so after being opened as a drawer.
  await click(toggle("Hide sidebar"));
  await widen(330);
  await click(toggle("Show sidebar"));
  expect(toggle("Hide sidebar")).not.toBeNull();
  await widen(900);
  expect(toggle("Show sidebar")).not.toBeNull();
});

test("in a narrow window a setting picked from the search is the page shown, its drawer put away", async () => {
  measuredAt(330);
  await open();
  await click(toggle("Show sidebar"));
  // Typed into with the focus in it, as a person does: its results show while it has it.
  await act(async () => field()?.focus());
  await act(async () => type(field() as HTMLInputElement, "key"));
  const option = [...container.querySelectorAll<HTMLElement>('[role="option"]')].find((each) =>
    each.textContent?.startsWith("Hold to dictate"),
  );
  // As a person's click goes: what its first listener changed is drawn
  // before the next one hears it, where a click made here would batch them.
  option
    ?.closest(".matter-sidebar-layout")
    ?.addEventListener("click", () => flushSync(() => {}), { once: true });
  await click(option ?? null);
  expect(title()).toBe("Dictation");
  expect(toggle("Show sidebar")).not.toBeNull();
});

test("where the sidebar sits beside the page, a pick leaves it open", async () => {
  measuredAt(900);
  await open();
  await click(page("Appearance"));
  expect(title()).toBe("Appearance");
  expect(toggle("Hide sidebar")).not.toBeNull();
});

function PreferenceReader({ name, send }: { name: string; send: "enter" | "mod-enter" }) {
  const preferences = useAtomValue(viewPreferencesAtom);
  const keep = useRequest(keepViewPreferencesAtom);
  return (
    <>
      <button type="button" onClick={() => void keep({ send })}>
        {name}
      </button>
      <span role="status" aria-label={name}>
        {preferences?.send ?? "enter"}
      </span>
    </>
  );
}

test("two readers share preference saves and a failed latest save returns both to the last saved choice", async () => {
  const saves: { next: ViewPreferences; resolve(): void; reject(cause: unknown): void }[] = [];
  const bridge = desktopBridge({
    viewPreferences: {
      snapshot: { ok: true, preferences: {} },
      save: (next) => new Promise<void>((resolve, reject) => saves.push({ next, resolve, reject })),
      restoreDefaults: async () => ({ ok: true, preferences: {} }),
    },
  });
  await act(async () =>
    root.render(
      <ShellAtoms bridge={bridge}>
        <PreferenceReader name="First choice" send="mod-enter" />
        <PreferenceReader name="Second choice" send="enter" />
      </ShellAtoms>,
    ),
  );
  const press = (name: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === name)
        ?.click(),
    );
  const shown = () =>
    [...container.querySelectorAll('[role="status"]')].map((output) => output.textContent);
  await press("First choice");
  expect(shown()).toEqual(["mod-enter", "mod-enter"]);
  await press("Second choice");
  expect(shown()).toEqual(["enter", "enter"]);
  expect(saves.map((save) => save.next)).toEqual([{ send: "mod-enter" }]);
  await act(async () => saves[0]?.resolve());
  expect(saves.map((save) => save.next)).toEqual([{ send: "mod-enter" }, { send: "enter" }]);
  await act(async () => saves[1]?.reject(refused("Save refused")));
  expect(shown()).toEqual(["mod-enter", "mod-enter"]);
});

test("a save still waiting its turn when its window closes reaches main all the same", async () => {
  const saves: { next: ViewPreferences; resolve(): void }[] = [];
  const bridge = desktopBridge({
    viewPreferences: {
      snapshot: { ok: true, preferences: {} },
      save: (next) => new Promise<void>((resolve) => saves.push({ next, resolve })),
      restoreDefaults: async () => ({ ok: true, preferences: {} }),
    },
  });
  const page = (open: boolean) =>
    act(async () =>
      root.render(
        <ShellAtoms bridge={bridge}>
          {open && <PreferenceReader name="First choice" send="mod-enter" />}
          {open && <PreferenceReader name="Second choice" send="enter" />}
        </ShellAtoms>,
      ),
    );
  await page(true);
  for (const name of ["First choice", "Second choice"])
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === name)
        ?.click(),
    );
  expect(saves.map((save) => save.next)).toEqual([{ send: "mod-enter" }]);
  await page(false);
  // Past the turn in which the page drops what no component reads any more.
  await act(async () => new Promise((turn) => setTimeout(turn, 0)));
  await act(async () => saves[0]?.resolve());
  expect(saves.map((save) => save.next)).toEqual([{ send: "mod-enter" }, { send: "enter" }]);
  await act(async () => saves[1]?.resolve());
  await page(true);
  expect(container.querySelector('[role="status"]')?.textContent).toBe("enter");
});
