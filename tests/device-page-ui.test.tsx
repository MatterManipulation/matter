// @vitest-environment jsdom
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import type { Device } from "../src/renderer/bridges.ts";
import { type Connection, connections, NO_CONNECTIONS } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { addedAtom } from "../src/renderer/shell/computers.ts";
import { ConnectionContext, useOnTheComputer } from "../src/renderer/shell/connection.tsx";
import { quarkChangesAtom } from "../src/renderer/shell/facts.ts";
import { settled } from "../src/renderer/shell/main.ts";
import { startAgainAtom } from "../src/renderer/shell/matter-state.ts";
import { personAtom } from "../src/renderer/shell/person.ts";
import { agentPreferencesAtom, viewPreferencesAtom } from "../src/renderer/shell/preferences.ts";
import { connectionsAtom, deviceAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { navigated, opened, started } from "../src/renderer/window-area.ts";
import type { ConfirmationRequest, ConfirmationResolution } from "../src/sdk/confirmations.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { desktopBridge, noQuarkChanges } from "./bridge-fixture.ts";
import { answering, pageStorage, scriptedPhone } from "./phone-fixture.ts";
import { quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = "00000000-0000-4000-8000-0000000000aa";
const ADDED = { id: STUDIO, name: "studio", origin: "https://studio.example.ts.net:4000" };

const views = defineViews({ board: { title: "Board", params: Schema.Struct({}) } });
/** A board's view, drawn in its computer's window. */
const BoardView = () => <p>The board</p>;
const boardUi: QuarkUiModule = { default: defineUi({ views, components: { board: BoardView } }) };
const board: QuarkDescriptor = {
  manifest: {
    id: "board",
    title: "Board",
    version: "1.0.0",
    kit: "2026.11.30.05",
    backend: { entry: "matter/backend.mjs" },
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    icon: "icon.svg",
    views: viewsManifest(views),
    description: "A board for tests.",
    operations: [],
  },
  installation: "board-studio",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/quarks/board" },
  rendererUrl: "/quarks/board/ui.js?revision=r1",
};

/** A phone's device, with no computer of its own: what it reaches is
 * `roster`, none of whose tickets has answered yet. */
const phone = (roster: (typeof ADDED)[] = [ADDED]): Device =>
  phoneDevice(scriptedPhone(roster.map(answering)).bridge, pageStorage());

/** Studio, reached: Board on it, and what its Matter is asked. */
function studio() {
  const resolved: ConfirmationResolution[] = [];
  const startedAgain: string[] = [];
  const asks: ConfirmationRequest[] = [];
  const told = new Set<(requests: ConfirmationRequest[]) => void>();
  const state: MatterState = {
    quarks: [board],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  const bridge: DesktopBridge = desktopBridge({
    computer: { id: STUDIO, name: "studio", icon: "desktop" },
    state: async () => state,
    confirmations: {
      snapshot: async () => asks,
      subscribe: (listener) => {
        told.add(listener);
        return () => told.delete(listener);
      },
      resolve: async (resolution) => {
        resolved.push(resolution);
        return { ok: true };
      },
    },
    quarks: {
      ...noQuarkChanges,
      snapshot: async () => ({ installed: [], building: [], failed: [] }),
      startAgain: async (id) => {
        startedAgain.push(id);
        return { ok: true, quarks: { installed: [], building: [], failed: [] } };
      },
    },
    person: { snapshot: { name: "Ada" } },
    agentPreferences: { snapshot: { ok: true, preferences: { resume: false } } },
  });
  const connection: Connection = {
    computer: bridge.computer,
    matter: bridge,
    agent: undefined,
    base: `/computers/${STUDIO}`,
    state: { kind: "live" },
  };
  /** The Studio's Matter holds `requests` now, as it tells every page. */
  const ask = (requests: ConfirmationRequest[]) =>
    act(async () => {
      for (const listener of told) listener(requests);
    });
  return { connection, resolved, startedAgain, ask };
}

let container: HTMLDivElement;
let root: Root;
/** A read of the page's globals, which nothing past the page's start makes. */
const readGlobal = (name: string) => () => {
  throw new Error(`window.${name} was read`);
};
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  for (const name of ["matter", "matterAgent"])
    Object.defineProperty(window, name, { configurable: true, get: readGlobal(name) });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  for (const name of ["matter", "matterAgent"]) Reflect.deleteProperty(window, name);
});

const windows = () => [...container.querySelectorAll<HTMLElement>('[role="dialog"]')];

test("a page with no computer of its own draws its frame at once: the mark, and each saved window's one line, through no global", async () => {
  saveArea(opened(started([quarkWindow("board", 1, STUDIO)]), "conversation"));
  await act(async () =>
    root.render(
      <MatterApp device={phone()} held={NO_CONNECTIONS} loadQuark={async () => boardUi} />,
    ),
  );
  await act(async () => {});
  expect(container.textContent).not.toContain("Starting Matter");
  expect(
    container.querySelector('button[aria-haspopup="menu"][aria-label^="Matter"]'),
  ).not.toBeNull();
  const lines = windows().map((each) => each.textContent ?? "");
  expect(lines).toHaveLength(2);
  // Both, Board's and Matter's conversation: the roster has Studio, so neither says no computer.
  expect(lines.filter((line) => line.includes("Connecting to studio"))).toHaveLength(2);
});

test("with one computer reached and none of its own, the page draws that computer's quark, and a request it holds waits on the card and is answered there", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const reached = studio();
  saveArea(
    navigated(started([quarkWindow("board", 1, STUDIO)]), "quark:board", {
      view: "board",
      params: {},
    }),
  );
  await act(async () =>
    root.render(
      <MatterApp
        device={phone()}
        held={connections(null, [reached.connection])}
        loadQuark={async () => boardUi}
      />,
    ),
  );
  await act(async () => {});
  expect(windows()[0]?.textContent).toContain("The board");
  await reached.ask([
    {
      id: "ask-1",
      title: "Deploy the site?",
      rows: [],
      confirmLabel: "Deploy",
      requester: { id: "board", installation: "board-studio", title: "Board" },
      askedAt: 1,
    },
  ]);
  const card = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Waiting for you"]');
  expect(card?.querySelector("h2")?.textContent).toBe("Deploy the site?");
  // Its answers wait a moment as it shows, then the press reaches the Studio.
  await act(async () => vi.advanceTimersByTime(700));
  const deploy = [...(card?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent === "Deploy",
  );
  await act(async () => deploy?.click());
  expect(reached.resolved).toEqual([{ id: "ask-1", decision: "confirmed" }]);
  vi.useRealTimers();
});

test("with no computer of its own, each computer's fact is read of that computer, and the view's of the device", async () => {
  const reached = studio();
  const device = phone();
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, device],
      [connectionsAtom, connections(null, [reached.connection])],
    ],
  });
  registry.mount(quarkChangesAtom(STUDIO));
  await new Promise<void>((done) => setImmediate(done));
  expect(registry.get(quarkChangesAtom(STUDIO))).toEqual({
    installed: [],
    building: [],
    failed: [],
  });
  expect(registry.get(personAtom(STUDIO))).toEqual({ name: "Ada" });
  expect(registry.get(agentPreferencesAtom(STUDIO))).toEqual({ resume: false });
  expect(registry.get(viewPreferencesAtom)).toEqual({});
  expect(await settled(registry.get(startAgainAtom(STUDIO))("board"))).toBeUndefined();
  expect(reached.startedAgain).toEqual(["board"]);
});

test("a request of a computer the page can't reach says so by its name on the roster, else plainly", async () => {
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, phone()],
      [connectionsAtom, NO_CONNECTIONS],
    ],
  });
  registry.mount(addedAtom);
  await new Promise<void>((done) => setImmediate(done));
  expect(await settled(registry.get(startAgainAtom(STUDIO))("board"))).toEqual({
    message: "studio isn't reachable.",
  });
  expect(await settled(registry.get(startAgainAtom("unknown"))("board"))).toEqual({
    message: "That computer isn't reachable.",
  });
});

test("a part may act on its computer's desktop only when drawn for the app window's own computer", async () => {
  const reached = studio();
  const told: boolean[] = [];
  function Probe() {
    told.push(useOnTheComputer());
    return null;
  }
  const own = desktopBridge();
  const draw = (part: ReactNode) => act(async () => root.render(part));
  // Matter's own window, drawing a part of its computer's, then one of Studio's.
  await draw(
    <ShellAtoms bridge={own} elsewhere={[reached.connection]}>
      <Probe />
      <ConnectionContext.Provider value={reached.connection}>
        <Probe />
      </ConnectionContext.Provider>
    </ShellAtoms>,
  );
  // A page with no computer of its own, drawing Studio's.
  await act(async () => root.unmount());
  root = createRoot(container);
  await draw(
    <ShellAtoms device={phone()} held={connections(null, [reached.connection])}>
      <Probe />
      <ConnectionContext.Provider value={reached.connection}>
        <Probe />
      </ConnectionContext.Provider>
    </ShellAtoms>,
  );
  expect(told).toEqual([true, false, false, false]);
});
