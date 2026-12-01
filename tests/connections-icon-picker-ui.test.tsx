// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Computer, ReachedComputer } from "../src/contract/computers.ts";
import type { Roster } from "../src/renderer/bridges.ts";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { factsAtom, ownNameAtom } from "../src/renderer/shell/computers.ts";
import { connectionsAtom, ShellAtoms, shellValues } from "../src/renderer/shell/registry.tsx";
import {
  COMPUTER_ICON_LABELS,
  COMPUTER_ICONS,
  type ComputerIcon,
} from "../src/sdk/computer-icons.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { PairedDevice } from "../src/sdk/devices.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { reached } from "./computer-facts.ts";
import { cardOf, choose, connectionsPage, moreOf } from "./connections-page.tsx";
import { HERE } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STUDIO: ReachedComputer = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  icon: "server",
  origin: "https://studio.example.ts.net:4000",
};
const MINI: ReachedComputer = {
  id: "00000000-0000-4000-8000-0000000000bb",
  name: "mini",
  icon: "mac-mini",
  origin: "https://mini.example.ts.net:4000",
};
const LEGACY: ReachedComputer = {
  id: "00000000-0000-4000-8000-0000000000cc",
  name: "legacy",
  origin: "https://legacy.example.ts.net:4000",
};
const TOWER = "00000000-0000-4000-8000-0000000000ee";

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

function OwnName() {
  const registry = useContext(RegistryContext);
  useEffect(() => registry.mount(ownNameAtom), [registry]);
  return null;
}

/** A computer's bridge whose rename and icon record calls and notify `onComputer`. */
function liveBridge(
  initial: Computer,
  { omitIconMethod = false }: { omitIconMethod?: boolean } = {},
) {
  let current = initial;
  const calls: ({ kind: "rename"; value: string } | { kind: "icon"; value: ComputerIcon })[] = [];
  const listeners = new Set<(computer: Computer) => void>();
  const base = desktopBridge({
    computer: initial,
    onComputer: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const computers: DesktopBridge["computers"] = {
    ...base.computers,
    rename: async (name) => {
      calls.push({ kind: "rename", value: name });
      current = { ...current, name };
      for (const listener of listeners) listener(current);
      return current;
    },
    icon: async (icon) => {
      calls.push({ kind: "icon", value: icon });
      current = { ...current, icon };
      for (const listener of listeners) listener(current);
      return current;
    },
  };
  if (omitIconMethod) {
    // Simulates an older release whose shape lacks `matter.computers.icon`.
    delete (computers as { icon?: unknown }).icon;
  }
  const bridge = desktopBridge({
    ...base,
    computer: initial,
    computers,
    onComputer: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  return { bridge, calls, listeners };
}

/** Keeps a remote connection's `computer` up to date on `connectionsAtom` as `reach.ts` does. */
function followRemote(registry: AtomRegistry.AtomRegistry, bridge: DesktopBridge) {
  return bridge.onComputer((updated) => {
    registry.update(connectionsAtom, (held) => ({
      here: held.here,
      all: held.all.map((each) =>
        each.computer.id === updated.id ? { ...each, computer: updated } : each,
      ),
    }));
  });
}

const iconButton = (name: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="Change icon for ${name}"]`);

const pickerItems = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitemradio"]')].map(
    (item) => ({
      el: item,
      name: item.querySelector(".matter-menu-name")?.textContent ?? "",
      checked: item.getAttribute("aria-checked") === "true",
      isDefault: item.textContent?.includes("Default") ?? false,
      hasGlyph:
        item.querySelectorAll("svg").length >=
        (item.getAttribute("aria-checked") === "true" ? 2 : 1),
    }),
  );

test("the tile draws the icon on This computer and cards where known, and keeps initials where no icon is known", async () => {
  const here = liveBridge({ id: HERE, name: "mac", icon: "laptop", platform: "darwin-arm64" });
  const studio = liveBridge({
    id: STUDIO.id,
    name: "studio",
    icon: "server",
    platform: "linux-arm64",
  });
  const devices: PairedDevice[] = [
    {
      id: "tower-1",
      name: "Matter on tower",
      paired: Date.now(),
      connected: false,
      computer: TOWER,
    },
  ];
  const bridge = desktopBridge({
    ...here.bridge,
    computers: {
      ...here.bridge.computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO, MINI, LEGACY] }),
    },
    devices: {
      ...here.bridge.devices,
      snapshot: async () => ({ ok: true, devices }),
    },
  });
  const own: Connection = {
    computer: here.bridge.computer,
    matter: bridge,
    agent: undefined,
    base: "",
    state: { kind: "live" },
  };
  const studioConn: Connection = {
    computer: studio.bridge.computer,
    matter: studio.bridge,
    agent: undefined,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" },
  };
  const registry = AtomRegistry.make({
    initialValues: [
      ...shellValues(bridge),
      [connectionsAtom, connections(own, [studioConn])],
      [
        factsAtom,
        reached({
          [STUDIO.id]: { kind: "connected", platform: "linux", host: "studio.example.ts.net" },
          [MINI.id]: { kind: "unreachable" },
          [LEGACY.id]: { kind: "unreachable" },
        }),
      ],
    ],
  });
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <OwnName />
        {connectionsPage(bridge)}
      </RegistryContext.Provider>,
    ),
  );
  await act(async () => {});

  // This computer: interactive icon tile drawing an SVG glyph, no initials.
  const ownTile = iconButton("mac");
  expect(ownTile).not.toBeNull();
  expect(ownTile?.querySelector("svg")).not.toBeNull();
  expect(ownTile?.textContent).toBe("");

  // Connected studio: interactive icon tile drawing its glyph.
  const studioTile = iconButton("studio");
  expect(studioTile).not.toBeNull();
  expect(studioTile?.querySelector("svg")).not.toBeNull();
  expect(studioTile?.textContent).toBe("");

  // Unreachable mini with known icon: static tile drawing its glyph, not a button.
  expect(iconButton("mini")).toBeNull();
  const miniTile = cardOf("mini")?.querySelector(".connections-icon");
  expect(miniTile?.tagName).toBe("SPAN");
  expect(miniTile?.querySelector("svg")).not.toBeNull();
  expect(miniTile?.textContent).toBe("");

  // Unreachable legacy with no icon: static tile keeping initials.
  expect(iconButton("legacy")).toBeNull();
  const legacyTile = cardOf("legacy")?.querySelector(".connections-icon");
  expect(legacyTile?.querySelector("svg")).toBeNull();
  expect(legacyTile?.textContent).toBe("LE");

  // Only let-in tower with no icon: static tile keeping initials.
  expect(iconButton("tower")).toBeNull();
  const towerTile = cardOf("tower")?.querySelector(".connections-icon");
  expect(towerTile?.querySelector("svg")).toBeNull();
  expect(towerTile?.textContent).toBe("TO");
});

test("pressing This computer's tile opens the seven-kind picker with current checked and system default marked, and picking keeps it", async () => {
  const here = liveBridge({ id: HERE, name: "mac", icon: "laptop", platform: "darwin-arm64" });
  const bridge = desktopBridge({
    ...here.bridge,
    computers: {
      ...here.bridge.computers,
      snapshot: async () => ({ ok: true, computers: [] }),
    },
  });
  await act(async () =>
    root.render(
      <ShellAtoms bridge={bridge}>
        <OwnName />
        {connectionsPage(bridge)}
      </ShellAtoms>,
    ),
  );
  await act(async () => {});

  await act(async () => iconButton("mac")?.click());
  const items = pickerItems();
  expect(items.map((item) => item.name)).toEqual(
    COMPUTER_ICONS.map((kind) => COMPUTER_ICON_LABELS[kind]),
  );
  expect(items.every((item) => item.hasGlyph)).toBe(true);
  expect(items.filter((item) => item.checked).map((item) => item.name)).toEqual(["Laptop"]);
  // macOS default is Desktop.
  expect(items.filter((item) => item.isDefault).map((item) => item.name)).toEqual(["Desktop"]);

  await act(async () => items.find((item) => item.name === "Workstation")?.el.click());
  expect(here.calls).toEqual([{ kind: "icon", value: "mac-studio" }]);
  expect(document.querySelector('[role="menu"]')).toBeNull();

  // Reopening shows Workstation checked now.
  await act(async () => iconButton("mac")?.click());
  expect(
    pickerItems()
      .filter((item) => item.checked)
      .map((item) => item.name),
  ).toEqual(["Workstation"]);
});

test("a connected computer's tile and card menu pick its icon and rename it through its own connection, never this computer's", async () => {
  const here = liveBridge({ id: HERE, name: "mac", icon: "laptop", platform: "darwin-arm64" });
  const studio = liveBridge({
    id: STUDIO.id,
    name: "studio",
    icon: "cloud",
    platform: "linux-arm64",
  });
  const bridge = desktopBridge({
    ...here.bridge,
    computers: {
      ...here.bridge.computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
    },
  });
  const own: Connection = {
    computer: here.bridge.computer,
    matter: bridge,
    agent: undefined,
    base: "",
    state: { kind: "live" },
  };
  const studioConn: Connection = {
    computer: studio.bridge.computer,
    matter: studio.bridge,
    agent: undefined,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" },
  };
  const registry = AtomRegistry.make({
    initialValues: [
      ...shellValues(bridge),
      [connectionsAtom, connections(own, [studioConn])],
      [factsAtom, reached({ [STUDIO.id]: { kind: "connected", platform: "linux" } })],
    ],
  });
  const stop = followRemote(registry, studio.bridge);
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <OwnName />
        {connectionsPage(bridge)}
      </RegistryContext.Provider>,
    ),
  );
  await act(async () => {});

  // Card's "…" menu has Rename… and Change icon… above access/Remove.
  expect(await moreOf("studio")).toEqual([
    ["Rename…", "Change icon…"],
    ["Allow access", "Remove"],
  ]);

  // Change icon… from the card's "…" menu opens the picker for studio (Linux default: Server).
  await choose("Change icon…");
  const items = pickerItems();
  expect(items).toHaveLength(7);
  expect(items.filter((item) => item.checked).map((item) => item.name)).toEqual(["Cloud VM"]);
  expect(items.filter((item) => item.isDefault).map((item) => item.name)).toEqual(["Server"]);
  await act(async () => items.find((item) => item.name === "Linux/WSL")?.el.click());
  expect(studio.calls).toEqual([{ kind: "icon", value: "linux" }]);
  expect(here.calls).toEqual([]);

  // Pressing the card's tile also opens the picker, now showing Linux/WSL checked.
  await act(async () => iconButton("studio")?.click());
  expect(
    pickerItems()
      .filter((item) => item.checked)
      .map((item) => item.name),
  ).toEqual(["Linux/WSL"]);
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );

  // Rename… from the card's "…" menu opens in place on the card.
  await moreOf("studio");
  await choose("Rename…");
  const field = () =>
    cardOf("studio")?.querySelector<HTMLInputElement>('input[aria-label="studio\'s name"]');
  expect(field()).not.toBeNull();
  expect(document.activeElement).toBe(field());
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(field(), " lab ");
    field()?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(studio.calls).toEqual([
    { kind: "icon", value: "linux" },
    { kind: "rename", value: "lab" },
  ]);
  expect(here.calls).toEqual([]);
  // Card updated to "lab" and focus returned to its More button.
  expect(cardOf("lab")).toBeDefined();
  expect(document.activeElement).toBe(
    document.querySelector<HTMLElement>('[aria-label="More for lab"]'),
  );
  stop();
});

test("on a phone, the icon picker and Rename work on connected computers", async () => {
  const studio = liveBridge({
    id: STUDIO.id,
    name: "studio",
    icon: "server",
    platform: "linux-arm64",
  });
  const phoneBridge = desktopBridge({
    ...studio.bridge,
    computers: {
      ...studio.bridge.computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
    },
  });
  const roster: Roster = {
    kind: "pairing",
    snapshot: phoneBridge.computers.snapshot,
    onChange: phoneBridge.computers.onChange,
    remove: phoneBridge.computers.remove,
    ticket: phoneBridge.computers.ticket,
    pair: async () => {},
    refresh: async () => {},
  };
  const studioConn: Connection = {
    computer: studio.bridge.computer,
    matter: studio.bridge,
    agent: undefined,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" },
  };
  const registry = AtomRegistry.make({
    initialValues: [
      ...shellValues(phoneBridge),
      [connectionsAtom, connections(null, [studioConn])],
      [factsAtom, reached({ [STUDIO.id]: { kind: "connected", platform: "linux" } })],
    ],
  });
  const stop = followRemote(registry, studio.bridge);
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        {connectionsPage(phoneBridge, { roster, at: STUDIO.id })}
      </RegistryContext.Provider>,
    ),
  );
  await act(async () => {});

  await act(async () => iconButton("studio")?.click());
  await act(async () =>
    pickerItems()
      .find((item) => item.name === "Cloud VM")
      ?.el.click(),
  );
  expect(studio.calls).toEqual([{ kind: "icon", value: "cloud" }]);

  await moreOf("studio");
  await choose("Rename…");
  const field = cardOf("studio")?.querySelector<HTMLInputElement>(
    'input[aria-label="studio\'s name"]',
  );
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(field, "garage");
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    field?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(studio.calls).toEqual([
    { kind: "icon", value: "cloud" },
    { kind: "rename", value: "garage" },
  ]);
  expect(cardOf("garage")).toBeDefined();
  stop();
});

test("neither Rename… nor the icon picker is offered while a computer is away, and the icon picker is not offered when the computer's release doesn't know icons", async () => {
  const here = liveBridge({ id: HERE, name: "mac", icon: "desktop", platform: "darwin-arm64" });
  const studio = liveBridge({
    id: STUDIO.id,
    name: "studio",
    icon: "server",
    platform: "linux-arm64",
  });
  const legacy = liveBridge(
    { id: LEGACY.id, name: "legacy", platform: "linux-x64" } as unknown as Computer,
    { omitIconMethod: true },
  );
  const bridge = desktopBridge({
    ...here.bridge,
    computers: {
      ...here.bridge.computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO, LEGACY] }),
    },
  });
  const own: Connection = {
    computer: here.bridge.computer,
    matter: bridge,
    agent: undefined,
    base: "",
    state: { kind: "live" },
  };
  const awayStudio: Connection = {
    computer: studio.bridge.computer,
    matter: studio.bridge,
    agent: undefined,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "away" },
  };
  const legacyConn: Connection = {
    computer: legacy.bridge.computer,
    matter: legacy.bridge,
    agent: undefined,
    base: `/computers/${LEGACY.id}`,
    state: { kind: "live" },
  };
  const registry = AtomRegistry.make({
    initialValues: [
      ...shellValues(bridge),
      [connectionsAtom, connections(own, [awayStudio, legacyConn])],
      [
        factsAtom,
        reached({
          [STUDIO.id]: { kind: "unreachable" },
          [LEGACY.id]: { kind: "connected" },
        }),
      ],
    ],
  });
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        {connectionsPage(bridge)}
      </RegistryContext.Provider>,
    ),
  );
  await act(async () => {});

  // Away studio: icon draws as static glyph, not a button; no Rename… or Change icon… in menu.
  expect(iconButton("studio")).toBeNull();
  expect(cardOf("studio")?.querySelector(".connections-icon svg")).not.toBeNull();
  expect(await moreOf("studio")).toEqual([["Allow access", "Remove"]]);
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );

  // Legacy release without icon support: initials stay, not a button, no Change icon… in menu.
  expect(iconButton("legacy")).toBeNull();
  expect(cardOf("legacy")?.querySelector(".connections-icon")?.textContent).toBe("LE");
  expect(await moreOf("legacy")).toEqual([["Rename…"], ["Allow access", "Remove"]]);
});
