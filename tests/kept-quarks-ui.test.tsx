// @vitest-environment jsdom
// What a phone keeps of each computer's quarks, so its frame draws at once as
// the page opens, before any computer answers: kept while the page holds that
// computer's connection, without anything of the person's, and dropped as
// the computer leaves the device's roster.
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { type Connection, connections, type PlacedQuark } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { factsAtom } from "../src/renderer/shell/computers.ts";
import { keepingQuarksAtom } from "../src/renderer/shell/keep-quarks.ts";
import { keepQuarks, keptQuarksAtom } from "../src/renderer/shell/kept-quarks.ts";
import { connectionsAtom, deviceAtom } from "../src/renderer/shell/registry.tsx";
import { started } from "../src/renderer/window-area.ts";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { answering, computerNamed, pageStorage, scriptedPhone } from "./phone-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = computerNamed("studio", 2);
const KEY = `matter:ui:quarks:v1:${STUDIO.id}`;

/** Board as the Studio's Matter describes it, from a folder of the person's there. */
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
    description: "A board for tests.",
    operations: [],
  },
  installation: "board-studio",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/home/someone/quarks/board" },
  contractFolder: "/home/someone/quarks/board/public",
  error: "Its note to the person",
  rendererUrl: "/quarks/board/ui.js?revision=r1",
  iconUrl: "/quarks/board/icon.svg?revision=r1",
};
/** Its addresses as this page loads them: under the Studio's segment. */
const ICON = `/computers/${STUDIO.id}/quarks/board/icon.svg?revision=r1`;
const RENDERER = `/computers/${STUDIO.id}/quarks/board/ui.js?revision=r1`;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** The Studio held live, telling the page `quarks` as its state. */
function heldStudio(
  quarks: QuarkDescriptor[],
  device = phoneDevice(scriptedPhone([answering(STUDIO)]).bridge, pageStorage()),
) {
  const state: MatterState = {
    quarks,
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  const studio: Connection = {
    computer: STUDIO,
    matter: desktopBridge({ computer: STUDIO, state: async () => state }),
    agent: undefined,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" },
  };
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, device],
      [connectionsAtom, connections(null, [studio])],
    ],
  });
  onTestFinished(() => registry.dispose());
  onTestFinished(registry.mount(keepingQuarksAtom));
  return registry;
}

test("what is kept of each other computer's quarks is what the frame draws: no address its UI loads from, no source, nothing of the person's; dropped as it leaves the roster", async () => {
  const phone = scriptedPhone([answering(STUDIO)]);
  // Installed with Git from a folder on the Studio: its URL is a path of the person's.
  const fromPath: QuarkDescriptor = {
    ...board,
    source: {
      kind: "git",
      url: "/home/someone/work/board",
      ref: "main",
      commit: "c".repeat(40),
      tree: "t".repeat(40),
    },
  };
  heldStudio([fromPath], phoneDevice(phone.bridge, pageStorage()));
  await act(async () => {});
  const text = localStorage.getItem(KEY) ?? "";
  expect(JSON.parse(text).quarks).toEqual([
    {
      installation: "board-studio",
      revision: "r1",
      iconUrl: ICON,
      manifest: { id: "board", title: "Board", window: { width: 600, height: 400 } },
    },
  ]);
  for (const never of ["/home/someone", "ui.js", "Its note", "A board for tests."])
    expect(text).not.toContain(never);
  // Removed here: what was kept of it goes too.
  await act(async () => phone.change([]));
  expect(localStorage.getItem(KEY)).toBeNull();
});

test("a computer that ends this device's way in leaves nothing kept, in storage or in this run's frame", async () => {
  keepQuarks(STUDIO.id, [{ ...board, computer: STUDIO.id, iconUrl: ICON, rendererUrl: RENDERER }]);
  const registry = heldStudio([board]);
  expect(registry.get(keptQuarksAtom(STUDIO.id)).map((quark) => quark.manifest.title)).toEqual([
    "Board",
  ]);
  // As the reach tells it: the connection dropped, and why.
  await act(async () => {
    registry.set(connectionsAtom, connections(null, []));
    registry.set(factsAtom, { [STUDIO.id]: { reach: { kind: "unpaired" } } });
  });
  expect(localStorage.getItem(KEY)).toBeNull();
  expect(registry.get(keptQuarksAtom(STUDIO.id))).toEqual([]);
});

test("a kept record that doesn't decode, or is too large, is refused whole", async () => {
  // A title that isn't words: refused, the record with it.
  localStorage.setItem(
    KEY,
    JSON.stringify({
      at: 1,
      quarks: [
        { installation: "a", revision: "r1", manifest: { id: "board", title: { not: "words" } } },
      ],
    }),
  );
  const registry = AtomRegistry.make();
  onTestFinished(() => registry.dispose());
  expect(registry.get(keptQuarksAtom(STUDIO.id))).toEqual([]);
  // More than a record may take isn't kept.
  const many = Array.from(
    { length: 200 },
    (_, at): PlacedQuark => ({
      ...board,
      installation: `board-${at}`.padEnd(190, "x"),
      revision: "r".repeat(190),
      computer: STUDIO.id,
      rendererUrl: RENDERER,
    }),
  );
  keepQuarks(STUDIO.id, many);
  expect(localStorage.getItem(KEY)).toBeNull();
});

test("a kept quark loads nothing: with its computer up before its state answers, no UI is fetched from what was kept", async () => {
  keepQuarks(STUDIO.id, [{ ...board, computer: STUDIO.id, iconUrl: ICON, rendererUrl: RENDERER }]);
  saveArea(started([quarkWindow("board", 1, STUDIO.id)]));
  const mac = desktopBridge({
    computer: { id: HERE, name: "mac", icon: "desktop" },
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
      ticket: () => new Promise(() => {}),
    },
  });
  // Connected, its state not answered yet.
  const studio: Connection = {
    computer: STUDIO,
    matter: desktopBridge({ computer: STUDIO, state: () => new Promise(() => {}) }),
    agent: undefined,
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" },
  };
  const loaded: string[] = [];
  await act(async () =>
    root.render(
      <MatterApp
        bridge={mac}
        elsewhere={[studio]}
        loadQuark={async (url) => {
          loaded.push(url);
          return { default: {} } as never;
        }}
      />,
    ),
  );
  await act(async () => {});
  expect(container.textContent).toContain("Board");
  expect(loaded).toEqual([]);
  expect(document.head.querySelector("link[data-matter-quark-style]")).toBeNull();
});

test("at open, before any computer answers, the frame draws from what was kept: its window named, saying it connects, and its tile", async () => {
  const placed: PlacedQuark = {
    ...board,
    computer: STUDIO.id,
    iconUrl: ICON,
    rendererUrl: RENDERER,
  };
  keepQuarks(STUDIO.id, [placed]);
  saveArea(started([quarkWindow("board", 1, STUDIO.id)]));
  // The Studio's ticket never comes: no socket, all page open.
  const phone = scriptedPhone([answering(STUDIO)]);
  await act(async () =>
    root.render(<MatterApp device={phoneDevice(phone.bridge, pageStorage())} />),
  );
  await act(async () => {});
  const window = [...container.querySelectorAll<HTMLElement>('[role="dialog"]')].find((each) =>
    each.textContent?.includes("Connecting to studio"),
  );
  expect(window).toBeDefined();
  expect(window?.getAttribute("aria-label")).toContain("Board");
  // In the mark's menu:
  const mark = container.querySelector<HTMLElement>(
    'button[aria-haspopup="menu"][aria-label^="Matter"]',
  );
  if (mark?.getAttribute("aria-expanded") !== "true") await act(async () => mark?.click());
  // Its tile, which says its window is open.
  expect(document.querySelector<HTMLElement>(".nucleus-tile")?.getAttribute("aria-label")).toBe(
    "Board, open",
  );
});
