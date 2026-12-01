// @vitest-environment jsdom
// Which computer's entry of a state read everywhere is the window's own:
// the one of the window's computer, by its owner, never by its place in the
// list, which is the page's order of computers in every window. While a
// computer is away its entry stays, with what it last read, unless the page
// keeps none of it; while the window's own run has none (its state lost) no entry is, though the others'
// IDs are the same.
import { QuarkPeersContext, QuarkWindowContext } from "@matter/ui/host";
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Connection, Connections, PlacedQuark } from "../src/renderer/connections.ts";
import { peerRuns, quarkPeers } from "../src/renderer/quark-peers.ts";
import type { Runtime } from "../src/renderer/quark-runtime.tsx";
import type { RunPort } from "../src/renderer/window-port.ts";
import { OnEach, useEverywhere } from "../src/sdk/window/everywhere.tsx";
import { internalPortOf, testWindowPort } from "../src/testing/window-port.ts";
import { computer, items, reached, STUDIO } from "./spans-fixture.tsx";
import { HERE } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

/** Board on the Mac and on the Studio at one source, each item `i1`. */
async function twoComputers() {
  const there = [
    { at: computer(HERE, "mac", []), title: "Mac plan" },
    { at: computer(STUDIO, "studio", []), title: "Studio plan" },
  ];
  return Promise.all(
    there.map(async ({ at, title }) => {
      const run = testWindowPort();
      run.set(items.items, [{ id: "i1", title }]);
      const [quark] = (await at.matter.state()).quarks;
      if (!quark) throw new Error("Board isn't installed");
      const placed: PlacedQuark = { ...quark, computer: at.matter.computer.id };
      // A run's port, which also counts the panes that hold it, and says
      // nothing of its computer, as Matter's.
      const { live, changed, call } = internalPortOf(run);
      const port = { live, changed, call, pane: () => () => {} } as unknown as RunPort;
      return { placed, connection: reached(at), port };
    }),
  );
}
type Computer = Awaited<ReturnType<typeof twoComputers>>[number];

const ready = (port: RunPort, lost = false): Runtime => ({
  phase: "ready",
  ui: { url: "ui.js", module: { default: {} } as never, port },
  run: 1,
  ...(lost ? { lost: { cause: "Its state stopped arriving.", reconnect: () => {} } } : {}),
});

/** Each entry of Board's items read everywhere, as `name own: titles`. */
function Reads() {
  const everywhere = useEverywhere(items.items);
  return (
    <output>
      {everywhere
        .map(
          ({ name, own, read }) =>
            `${name}${own ? " own" : ""}: ${read.state === "ready" ? read.value.map((item) => item.title).join() : read.state}`,
        )
        .join(" | ")}
    </output>
  );
}

/** Each computer's block mounted, by its computer's name, in order. */
let mounted: string[] = [];
function Block({ name }: { name: string }) {
  useLayoutEffect(() => void mounted.push(name), [name]);
  return null;
}
/** What reads `Reads`, and a block per computer under `OnEach`. */
function ReadsAndBlocks() {
  const everywhere = useEverywhere(items.items);
  return (
    <>
      <Reads />
      <OnEach of={everywhere}>{({ name }) => <Block name={name} />}</OnEach>
    </>
  );
}

/** A window of Board on `window`'s computer, its runs as `runtimes` and the
 * page's connections as `held` leave them. */
async function draw(
  window: Computer,
  all: readonly Computer[],
  runtimes: Readonly<Record<string, Runtime>>,
  held: Connections,
  keeps = true,
) {
  const runs = peerRuns(
    window.placed,
    all.map((each) => each.placed),
    runtimes,
    held,
    () => keeps,
  );
  const peers = quarkPeers(
    { quark: window.placed, connection: window.connection },
    runs,
    {
      navigate: () => {},
      open: () => {},
      scope: (_connection, children) => children,
      hold: () => () => {},
      here: () => true,
      reading: () => () => {},
      say: () => {},
    },
    true,
    [],
  );
  await act(async () =>
    root.render(
      <QuarkWindowContext.Provider value={window.port}>
        <QuarkPeersContext.Provider value={peers}>
          <ReadsAndBlocks />
        </QuarkPeersContext.Provider>
      </QuarkWindowContext.Provider>,
    ),
  );
  return container.querySelector("output")?.textContent;
}

const runtimesOf = (all: readonly Computer[], lost?: Computer) =>
  Object.fromEntries(
    all.map((each) => [each.placed.installation, ready(each.port, each === lost)]),
  );
const heldOf = (all: readonly Computer[], away?: Computer): Connections => {
  const [here] = all;
  const live = all.map(
    (each): Connection =>
      each === away ? { ...each.connection, state: { kind: "away" } } : each.connection,
  );
  return { here: here === away ? null : (live[0] ?? null), all: live };
};

test("the list is in the page's order of computers whichever computer the window is on, and the window's own entry is own", async () => {
  const all = await twoComputers();
  const [mac, studio] = all as [Computer, Computer];
  expect(await draw(mac, all, runtimesOf(all), heldOf(all))).toBe(
    "mac own: Mac plan | studio: Studio plan",
  );
  // The window turned to the Studio: nothing moves, only which entry is own.
  expect(await draw(studio, all, runtimesOf(all), heldOf(all))).toBe(
    "mac: Mac plan | studio own: Studio plan",
  );
});

test("no entry is own while the window's own run has none: its state lost", async () => {
  const all = await twoComputers();
  const [, studio] = all as [Computer, Computer];
  // The Mac's entry alone then, with the same ID as the Studio's thing.
  expect(await draw(studio, all, runtimesOf(all, studio), heldOf(all))).toBe("mac: Mac plan");
});

test("the window's own computer away, its entry stays with what it last read; back, the same block reads again", async () => {
  const all = await twoComputers();
  const [mac, studio] = all as [Computer, Computer];
  mounted = [];
  expect(await draw(studio, all, runtimesOf(all), heldOf(all))).toBe(
    "mac: Mac plan | studio own: Studio plan",
  );
  expect(await draw(studio, all, runtimesOf(all), heldOf(all, studio))).toBe(
    "mac: Mac plan | studio own: Studio plan",
  );
  expect(await draw(studio, all, runtimesOf(all), heldOf(all))).toBe(
    "mac: Mac plan | studio own: Studio plan",
  );
  // Another computer away stays in its place too.
  expect(await draw(studio, all, runtimesOf(all), heldOf(all, mac))).toBe(
    "mac: Mac plan | studio own: Studio plan",
  );
  expect(mounted).toEqual(["mac", "studio"]);
  // One the page keeps nothing of leaves; the window's own away stays all the same.
  expect(await draw(studio, all, runtimesOf(all), heldOf(all, mac), false)).toBe(
    "studio own: Studio plan",
  );
  expect(await draw(studio, all, runtimesOf(all), heldOf(all, studio), false)).toBe(
    "mac: Mac plan | studio own: Studio plan",
  );
});
