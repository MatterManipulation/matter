// @vitest-environment jsdom
import { useAtomValue } from "@effect/atom-react/Hooks";
import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { commandKey } from "../src/renderer/command-key.ts";
import type { Runtime } from "../src/renderer/quark-runtime.tsx";
import { type SettingsHit, searchSettings } from "../src/renderer/settings/catalog.ts";
import { GeneralSettings } from "../src/renderer/settings/GeneralSettings.tsx";
import {
  ExtraDefaults,
  QuarkSettings,
  useQuarkSettings,
} from "../src/renderer/settings/QuarkSettings.tsx";
import { SettingsStateContext } from "../src/renderer/settings/Setting.tsx";
import { SettingsSearch } from "../src/renderer/settings/SettingsSearch.tsx";
import { ShortcutsSettings } from "../src/renderer/settings/ShortcutsSettings.tsx";
import { keepViewPreferencesAtom, viewPreferencesAtom } from "../src/renderer/shell/preferences.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { useRequest } from "../src/renderer/shell/use-request.ts";
import { ShortcutsContext, useShortcuts } from "../src/renderer/shortcuts/use-shortcuts.tsx";
import { EMPTY_AREA } from "../src/renderer/window-area.ts";
import { windowPort } from "../src/renderer/window-port.ts";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { LiveUpdate } from "../src/sdk/live-frame.ts";
import type { ViewPreferences } from "../src/sdk/preferences.ts";
import { desktopBridge } from "./bridge-fixture.ts";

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
const render = (node: ReactNode) => act(() => root.render(node));
function byRole(role: string, name?: string, scope: ParentNode = document.body) {
  const selector =
    {
      button: "button",
      combobox: "input",
      group: "fieldset",
      textbox: "input:not([type=search]), textarea",
    }[role] ?? `[role="${role}"]`;
  return (
    [...scope.querySelectorAll<HTMLElement>(selector)].find(
      (node) =>
        name === undefined ||
        (node.getAttribute("aria-label") ??
          (node.getAttribute("aria-labelledby")
            ? document.getElementById(node.getAttribute("aria-labelledby") ?? "")?.textContent
            : node.textContent)) === name,
    ) ?? null
  );
}
function required(node: HTMLElement | null) {
  if (!node) throw new Error("Element not found");
  return node;
}
const screen = {
  getByRole: (role: string, options?: { name: string }) => required(byRole(role, options?.name)),
  queryByRole: (role: string, options?: { name: string }) => byRole(role, options?.name),
  getByText: (text: string | RegExp) =>
    required(
      [...container.querySelectorAll<HTMLElement>("*")].find((node) =>
        typeof text === "string" ? node.textContent === text : text.test(node.textContent ?? ""),
      ) ?? null,
    ),
};
const fireEvent = {
  click: (node: HTMLElement) => act(() => node.click()),
  keyDown: (node: HTMLElement, keys: KeyboardEventInit) =>
    node.dispatchEvent(new KeyboardEvent("keydown", { ...keys, bubbles: true, cancelable: true })),
  change: (node: HTMLElement, { target }: { target: { value: string } }) =>
    act(() => {
      Object.getOwnPropertyDescriptor(
        node instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype,
        "value",
      )?.set?.call(node, target.value);
      node.dispatchEvent(new Event("input", { bubbles: true }));
    }),
};
const quark: QuarkDescriptor = {
  installation: "calendar-install",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/calendar" },
  manifest: {
    id: "calendar",
    title: "Calendar",
    version: "1",
    kit: "2026.11.30.05",
    description: "Calendar",
    icon: "icon.svg",
    operations: [],
    settingRows: [
      {
        key: "alerts",
        kind: "toggle",
        title: "Calendar alerts",
        help: "Tell you before an event.",
        default: true,
      },
    ],
  },
};
const quarks = [quark];
function harness() {
  let saved: ViewPreferences = {};
  let value = true;
  let listener: (update: LiveUpdate) => void = () => {};
  let sequence = 0;
  let watch = "";
  const publish = () =>
    listener({
      quarkId: "calendar",
      watch,
      frame: sequence === 0 ? { seq: sequence++, value } : { seq: sequence++, ops: [["r", value]] },
    });
  const bridge = desktopBridge({
    viewPreferences: {
      snapshot: { ok: true, preferences: {} },
      save: async (next) => {
        saved = next;
      },
      restoreDefaults: async () => ({ ok: true, preferences: {} }),
    },
    subscribeServices: (next) => {
      listener = next;
      return () => {};
    },
    watch: async (_quark, _service, _member, name) => {
      watch = name;
      return { ok: true };
    },
    unwatch: async () => {},
    call: async (_id, call) => {
      value = call.member === "reset" ? true : (call.input as { value: boolean }).value;
      publish();
      return { ok: true };
    },
  });
  // The quark's run as its windows have it bound: Settings reads through the same port.
  const port = windowPort(bridge, "calendar", 1, () => {});
  const runtimes: Record<string, Runtime> = {
    "calendar-install": {
      phase: "ready",
      ui: { url: "", module: { default: {} as never }, port },
      run: 1,
    },
  };
  return { bridge, runtimes, publish, saved: () => saved, value: () => value };
}

function ShortcutsBody(_: { main: ReturnType<typeof harness> }) {
  const preferences = useAtomValue(viewPreferencesAtom);
  const keep = useRequest(keepViewPreferencesAtom);
  const bindings = useShortcuts({
    quarks: [],
    area: EMPTY_AREA,
    mac: false,
    shows: true,
    compact: false,
    matter: { palette() {}, settings() {}, away() {} },
    perform() {},
  });
  const values = {
    view: preferences,
    agents: {},
    appearance: DEFAULT_APPEARANCE,
    dictationKey: "off" as const,
    seeWindows: true,
    changeLook: true,
  };
  return (
    <SettingsStateContext.Provider
      value={{
        values,
        found: undefined,
        apply: (next) => void keep(next.view ?? {}),
      }}
    >
      <ExtraDefaults.Provider
        value={bindings.bound
          .filter((row) => row.setAt !== undefined)
          .map((row) => ({
            id: row.command.id,
            name: row.command.title,
            owner: "Shortcuts",
            shortcuts: true,
            reset: async () => {},
          }))}
      >
        <ShortcutsContext.Provider value={bindings}>
          <ShortcutsSettings command={commandKey("linux")} />
          <GeneralSettings onSound={() => {}} />
        </ShortcutsContext.Provider>
      </ExtraDefaults.Provider>
    </SettingsStateContext.Provider>
  );
}
const change = () => screen.getByRole("button", { name: "Change shortcut for Open Settings" });
const press = (key: string, ctrlKey = false) => fireEvent.keyDown(change(), { key, ctrlKey });

test("rebinding saves and warns the row whose keys it took; its own keys again take it back to its default", async () => {
  const main = harness();
  render(<Shortcuts main={main} />);
  fireEvent.click(change());
  await act(async () => press("k", true));
  expect(change().textContent).toBe("Ctrl+K");
  expect(main.saved().shortcuts).toEqual([{ command: "settings", keys: ["Mod+K"] }]);
  expect(screen.getByText(/Ctrl\+K now runs Open Settings\./)).toBeTruthy();
  fireEvent.click(change());
  await act(async () => press(",", true));
  expect(change().textContent).toBe("Ctrl+,");
  expect(main.saved().shortcuts).toBeUndefined();
});

test("Escape cancels recording, Backspace clears, and Restore defaults lists and resets the shortcut", async () => {
  const main = harness();
  render(<Shortcuts main={main} />);
  fireEvent.click(change());
  await act(async () => press("Escape"));
  expect(change().textContent).toBe("Ctrl+,");
  expect(main.saved()).toEqual({});
  fireEvent.click(change());
  await act(async () => press("Backspace"));
  expect(change().textContent).toBe("None");
  expect(main.saved().shortcuts?.[0]?.keys).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Restore defaults…" }));
  expect(
    screen.getByRole("dialog").textContent?.includes("Open Settings · Shortcuts"),
  ).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Restore" })));
  expect(change().textContent).toBe("Ctrl+,");
  expect(main.saved().shortcuts).toBeUndefined();
});

function RowsBody({
  main,
  stopped = false,
}: {
  main: ReturnType<typeof harness>;
  stopped?: boolean;
}) {
  const installed = stopped ? [{ ...quark, status: "failed" as const }] : quarks;
  const shown = installed.map((q) => ({ ...q }));
  const settings = useQuarkSettings(shown, main.runtimes);
  const [hit, setHit] = useState<SettingsHit>();
  const preferences = useAtomValue(viewPreferencesAtom);
  const keep = useRequest(keepViewPreferencesAtom);
  const values = {
    view: preferences,
    agents: {},
    appearance: DEFAULT_APPEARANCE,
    dictationKey: "off" as const,
    seeWindows: true,
    changeLook: true,
  };
  return (
    <SettingsStateContext.Provider
      value={{
        values,
        found: undefined,
        apply: (next) => void keep(next.view ?? {}),
      }}
    >
      <ExtraDefaults.Provider value={settings.changed}>
        <SettingsSearch
          onTheComputer
          quarks={[{ quark: "calendar", label: "Calendar", rows: quark.manifest.settingRows }]}
          onPick={setHit}
        />
        {hit?.kind === "row" && (
          <QuarkSettings
            quark={shown[0] as QuarkDescriptor}
            settings={settings}
            bridge={main.bridge}
            found={{ key: hit.key, at: 1 }}
          />
        )}
        <GeneralSettings onSound={() => {}} />
      </ExtraDefaults.Provider>
    </SettingsStateContext.Provider>
  );
}
test("search finds a quark row, focuses it, changes its service value, and Restore defaults puts it back", async () => {
  const main = harness();
  render(<Rows main={main} />);
  await act(async () => {});
  act(() => main.publish());
  fireEvent.change(screen.getByRole("combobox", { name: "Search settings" }), {
    target: { value: "Calendar alerts" },
  });
  const option = screen.getByRole("option", { name: "Calendar alerts Calendar" });
  fireEvent.click(option);
  expect(document.activeElement).toBe(screen.getByRole("group", { name: "Calendar alerts" }));
  await act(async () => fireEvent.click(screen.getByRole("switch", { name: "Calendar alerts" })));
  expect(main.value()).toBe(false);
  expect(screen.getByRole("switch", { name: "Calendar alerts" }).getAttribute("aria-checked")).toBe(
    "false",
  );
  fireEvent.click(screen.getByRole("button", { name: "Restore defaults…" }));
  expect(
    screen.getByRole("dialog").textContent?.includes("Calendar alerts · Calendar"),
  ).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Restore" })));
  expect(main.value()).toBe(true);
});
test("stopped quark rows explain why no control is offered", () => {
  const main = harness();
  render(<Rows main={main} stopped />);
  fireEvent.change(screen.getByRole("combobox", { name: "Search settings" }), {
    target: { value: "Calendar alerts" },
  });
  fireEvent.click(screen.getByRole("option", { name: "Calendar alerts Calendar" }));
  expect(screen.getByText("Calendar isn't running.")).toBeTruthy();
  expect(screen.queryByRole("switch", { name: "Calendar alerts" })).toBeNull();
});

test("command search reads key labels and the palette catalog finds Shortcuts", () => {
  expect(
    searchSettings(
      "Ctrl+J",
      true,
      [],
      [
        {
          key: "matter:find",
          label: "Find in the conversation",
          owner: "Shortcuts",
          keys: "Ctrl+J",
        },
      ],
    ),
  ).toEqual([
    { kind: "command", key: "matter:find", label: "Find in the conversation", owner: "Shortcuts" },
  ]);
  // Shortcuts is a part of General, found as its row is.
  expect(searchSettings("keyboard", true)).toContainEqual(
    expect.objectContaining({
      kind: "setting",
      setting: expect.objectContaining({ id: "shortcuts", page: "general" }),
    }),
  );
});

test("Tab and Shift+Tab leave recording without consuming focus navigation", async () => {
  render(<Shortcuts main={harness()} />);
  for (const shiftKey of [false, true]) {
    fireEvent.click(change());
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      change().dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(change().textContent).toBe("Ctrl+,");
  }
});
test("unrelated snapshots keep the live settings value on its row", async () => {
  const main = harness();
  render(<Rows main={main} />);
  await act(async () => {});
  act(() => main.publish());
  fireEvent.change(screen.getByRole("combobox", { name: "Search settings" }), {
    target: { value: "Calendar alerts" },
  });
  fireEvent.click(screen.getByRole("option", { name: "Calendar alerts Calendar" }));
  expect(screen.getByRole("switch", { name: "Calendar alerts" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  render(<Rows main={main} />);
  expect(screen.getByRole("switch", { name: "Calendar alerts" }).getAttribute("aria-checked")).toBe(
    "true",
  );
});
test("a value arriving while the person types leaves their draft and their place, and their draft saves as they leave", async () => {
  const noted: unknown[] = [];
  const titled: QuarkDescriptor = {
    ...quark,
    manifest: {
      ...quark.manifest,
      settingRows: [
        { key: "greeting", kind: "text", title: "Greeting", help: "What it says.", default: "hi" },
      ],
    },
  };
  const settings = (value: string) => ({
    live: { "calendar-install:greeting": { value } },
    changed: [],
    call: async (
      _quark: QuarkDescriptor,
      _row: unknown,
      _method: "set" | "reset",
      next?: unknown,
    ) => {
      noted.push(next);
    },
  });
  render(<QuarkSettings quark={titled} settings={settings("old")} />);
  const field = screen.getByRole("textbox", { name: "Greeting" }) as HTMLInputElement;
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "my draft" } });
  render(<QuarkSettings quark={titled} settings={settings("changed elsewhere")} />);
  expect(field.value).toBe("my draft");
  expect(document.activeElement).toBe(field);
  await act(async () => field.blur());
  expect(noted).toEqual(["my draft"]);
});
test("a draft the quark refuses stays as typed, with why, to put right", async () => {
  const titled: QuarkDescriptor = {
    ...quark,
    manifest: {
      ...quark.manifest,
      settingRows: [
        { key: "greeting", kind: "text", title: "Greeting", help: "What it says.", default: "hi" },
      ],
    },
  };
  const settings = {
    live: { "calendar-install:greeting": { value: "old" } },
    changed: [],
    call: async () => {
      throw new Error("That greeting is too rude");
    },
  };
  render(<QuarkSettings quark={titled} settings={settings} />);
  const field = screen.getByRole("textbox", { name: "Greeting" }) as HTMLInputElement;
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "my draft" } });
  await act(async () => field.blur());
  expect(screen.getByRole("alert").textContent).toBe("That greeting is too rude");
  expect(field.value).toBe("my draft");
});
test("a number out of its row's bounds stays as typed, unsaved, and says what fits", async () => {
  const sent: unknown[] = [];
  const counted: QuarkDescriptor = {
    ...quark,
    manifest: {
      ...quark.manifest,
      settingRows: [
        {
          key: "retries",
          kind: "number",
          title: "Retries",
          help: "Attempts.",
          default: 3,
          min: 1,
          max: 5,
        },
      ],
    },
  };
  const settings = {
    live: { "calendar-install:retries": { value: 3 } },
    changed: [],
    call: async (
      _quark: QuarkDescriptor,
      _row: unknown,
      _method: "set" | "reset",
      next?: unknown,
    ) => {
      sent.push(next);
    },
  };
  render(<QuarkSettings quark={counted} settings={settings} />);
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Retries"]');
  if (!field) throw new Error("No Retries field");
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "9" } });
  await act(async () => field.blur());
  expect(screen.getByRole("alert").textContent).toBe("Retries takes a number from 1 to 5.");
  expect(field.value).toBe("9");
  expect(sent).toEqual([]);
});

function Shortcuts(props: React.ComponentProps<typeof ShortcutsBody>) {
  return (
    <ShellAtoms bridge={props.main.bridge}>
      <ShortcutsBody {...props} />
    </ShellAtoms>
  );
}

function Rows(props: React.ComponentProps<typeof RowsBody>) {
  return (
    <ShellAtoms bridge={props.main.bridge}>
      <RowsBody {...props} />
    </ShellAtoms>
  );
}

test("a multiline text row keeps newlines, saves on leaving, and refuses text beyond its bound", async () => {
  const sent: unknown[] = [];
  const titled: QuarkDescriptor = {
    ...quark,
    manifest: {
      ...quark.manifest,
      settingRows: [
        {
          key: "instructions",
          kind: "text",
          title: "My instructions",
          help: "",
          default: "",
          multiline: true,
          maxLength: 24,
        },
      ],
    },
  };
  render(
    <QuarkSettings
      quark={titled}
      settings={{
        live: { "calendar-install:instructions": { value: "First\nSecond" } },
        changed: [],
        call: async (_quark, _row, _method, value) => {
          sent.push(value);
        },
      }}
    />,
  );
  const field = screen.getByRole("textbox", { name: "My instructions" }) as HTMLTextAreaElement;
  expect(field.value).toBe("First\nSecond");
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "One\nTwo\nThree" } });
  expect(sent).toEqual([]);
  await act(async () => field.blur());
  expect(sent).toEqual(["One\nTwo\nThree"]);
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "Too many instructions for this field" } });
  await act(async () => field.blur());
  expect(sent).toEqual(["One\nTwo\nThree"]);
  expect(field.value).toBe("Too many instructions for this field");
  expect(screen.getByRole("alert").textContent).toContain("24");
});
