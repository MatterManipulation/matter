// @vitest-environment jsdom
// What a phone keeps of each computer's quarks, so its frame draws at once as
// the page opens, before any computer answers: kept while the page holds that
// computer's connection, without anything of the person's, and dropped as
// the computer leaves the device's roster.
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { connections, type PlacedQuark } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { factsAtom } from "../src/renderer/shell/computers.ts";
import { keepingQuarksAtom } from "../src/renderer/shell/keep-quarks.ts";
import { keepQuarks, keptQuarksAtom } from "../src/renderer/shell/kept-quarks.ts";
import { connectionsAtom, deviceAtom } from "../src/renderer/shell/registry.tsx";
import { openQuark, windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { started } from "../src/renderer/window-area.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { desktopBridge, heldAs } from "./bridge-fixture.ts";
import { container, root, rootPerTest } from "./page-root.ts";
import { answering, computerNamed, pageStorage, scriptedPhone } from "./phone-fixture.ts";
import { HERE, quarkOf, quarkWindow, stateOf, WITH_WINDOW } from "./window-fixture.ts";

const STUDIO = computerNamed("studio", 2);
const KEY = `matter:ui:quarks:v1:${STUDIO.id}`;

/** Board as the Studio's Matter describes it, from a folder of the person's there. */
const board = quarkOf(
  "board",
  { ...WITH_WINDOW, title: "Board", description: "A board for tests." },
  {
    installation: "board-studio",
    run: 1,
    source: { kind: "folder", path: "/home/someone/quarks/board" },
    contractFolder: "/home/someone/quarks/board/public",
    error: "Its note to the person",
    rendererUrl: "/quarks/board/ui.js?revision=r1",
    iconUrl: "/quarks/board/icon.svg?revision=r1",
  },
);
/** Its addresses as this page loads them: under the Studio's segment. */
const ICON = `/computers/${STUDIO.id}/quarks/board/icon.svg?revision=r1`;
const RENDERER = `/computers/${STUDIO.id}/quarks/board/ui.js?revision=r1`;

beforeEach(() => {
  localStorage.clear();
});
rootPerTest();

/** The Studio held live, telling the page `quarks` as its state. */
function heldStudio(
  quarks: QuarkDescriptor[],
  device = phoneDevice(scriptedPhone([answering(STUDIO)]).bridge, pageStorage()),
) {
  const state = stateOf(...quarks);
  const studio = heldAs(desktopBridge({ computer: STUDIO, state: async () => state }));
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
      manifest: {
        id: "board",
        title: "Board",
        window: { width: 600, height: 400 },
        kit: board.manifest.kit,
      },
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

test.each([
  ["made before phones had pages, at its own view", "2026.12.28.22", "item"],
  ["of this kit, at its list", KIT, "list"],
  ["kept before its kit was, at its own view", undefined, "item"],
])("a tile pressed before its computer answers opens one %s", (_, kit, page) => {
  const { kit: _own, ...manifest } = board.manifest;
  const quark = { ...board, computer: STUDIO.id, rendererUrl: RENDERER };
  keepQuarks(STUDIO.id, [{ ...quark, manifest: { ...manifest, kit: kit ?? KIT } }]);
  if (!kit) {
    const record = JSON.parse(localStorage.getItem(KEY) ?? "");
    for (const each of record.quarks) delete each.manifest.kit;
    localStorage.setItem(KEY, JSON.stringify(record));
  }
  const silent = heldAs(desktopBridge({ computer: STUDIO, state: () => new Promise(() => {}) }));
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, phoneDevice(scriptedPhone([answering(STUDIO)]).bridge, pageStorage())],
      [connectionsAtom, connections(null, [silent])],
    ],
  });
  onTestFinished(() => registry.dispose());
  expect(openQuark(registry, { action: "open", quark: "board", computer: STUDIO.id }).ok).toBe(
    true,
  );
  expect(registry.get(windowAreaAtom).pages["quark:board"]).toBe(page);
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
  const studio = heldAs(desktopBridge({ computer: STUDIO, state: () => new Promise(() => {}) }));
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
