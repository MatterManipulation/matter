// What the page answers by `on` for a lasting call (`quarkRuns`): the run
// there is now, with its port and revision; waiting while its computer is
// away, its list unread or its quark between runs; gone only once the page
// holds that computer no more, or has read its list and the installation
// isn't in it. Whoever waits hears each change.
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, onTestFinished, test } from "vitest";
import { deviceOf } from "../src/renderer/bridges.ts";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { onOf } from "../src/renderer/quark-peers.ts";
import { quarkRuns } from "../src/renderer/quark-runs.ts";
import type { Runtime } from "../src/renderer/quark-runtime.tsx";
import { saidQuarksAtom } from "../src/renderer/shell/matter-state.ts";
import { connectionsAtom, deviceAtom } from "../src/renderer/shell/registry.tsx";
import type { RunPort } from "../src/renderer/window-port.ts";
import { internalPortOf, testWindowPort } from "../src/testing/window-port.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { AT_COMMIT, computer, reached, STUDIO } from "./spans-fixture.tsx";

const port = () =>
  ({ ...internalPortOf(testWindowPort()), pane: () => () => {} }) as unknown as RunPort;
const ready = (on: RunPort, run: number): Runtime => ({
  phase: "ready",
  ui: { url: "ui.js", module: { default: {} } as never, port: on },
  run,
});
const settle = () => new Promise<void>((done) => setTimeout(done, 0));

test("a computer back whose list can't be read keeps its quark waiting, then reached once read; gone only once a read list lacks it", async () => {
  const studio = computer(STUDIO, "studio", []);
  const state = await studio.matter.state();
  const [board] = state.quarks;
  if (!board) throw new Error("Board isn't installed");
  const run = board.status === "ready" && typeof board.run === "number" ? board.run : 0;
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, deviceOf(desktopBridge(), undefined)],
      [connectionsAtom, connections(null, [reached(studio)])],
    ],
  });
  onTestFinished(() => registry.dispose());
  onTestFinished(registry.mount(saidQuarksAtom));
  const on = onOf(STUDIO, board.installation);
  const first = port();
  let runtimes: Record<string, Runtime> = { [board.installation]: ready(first, run) };
  const page = quarkRuns(() => ({
    held: registry.get(connectionsAtom),
    said: registry.get(saidQuarksAtom),
    runtimes,
  }));
  await settle();
  expect(page.runs.runOf(on)).toEqual({ kind: "reached", port: first, revision: board.revision });

  // Away, then back on a new bridge whose state read is refused: its list
  // isn't read, so the quark stands as it last did.
  registry.update(connectionsAtom, ({ all }) =>
    connections(
      null,
      all.map((each): Connection => ({ ...each, state: { kind: "away" } })),
    ),
  );
  expect(page.runs.runOf(on)).toEqual({ kind: "waiting", revision: board.revision });
  const refused = computer(STUDIO, "studio", [], AT_COMMIT, {
    bridge: {
      state: () =>
        Promise.reject({ matterFailure: true, code: "COMPUTER_AWAY", message: "studio is away." }),
    },
  });
  registry.set(connectionsAtom, connections(null, [reached(refused)]));
  await settle();
  expect(registry.get(saidQuarksAtom).has(STUDIO)).toBe(false);
  expect(page.runs.runOf(on)).toEqual({ kind: "waiting", revision: board.revision });
  const read = computer(STUDIO, "studio", [], AT_COMMIT, { bridge: { state: async () => state } });
  registry.set(connectionsAtom, connections(null, [reached(read)]));
  await settle();
  expect(page.runs.runOf(on)).toEqual({ kind: "reached", port: first, revision: board.revision });

  // A list read without it: gone.
  const without = computer(STUDIO, "studio", [], AT_COMMIT, {
    bridge: { state: async () => ({ ...state, quarks: [] }) },
  });
  registry.set(connectionsAtom, connections(null, [reached(without)]));
  runtimes = {};
  await settle();
  expect(page.runs.runOf(on)).toEqual({ kind: "gone" });
});

test("a quark whose run the page still names is waiting once its descriptor says it stops or names a newer run", async () => {
  const studio = computer(STUDIO, "studio", []);
  const [board] = (await studio.matter.state()).quarks;
  if (!board) throw new Error("Board isn't installed");
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, deviceOf(desktopBridge(), undefined)],
      [connectionsAtom, connections(null, [reached(studio)])],
    ],
  });
  onTestFinished(() => registry.dispose());
  onTestFinished(registry.mount(saidQuarksAtom));
  const on = onOf(STUDIO, board.installation);
  // The loader still hands the run before's port: the quark names a newer run.
  const page = quarkRuns(() => ({
    held: registry.get(connectionsAtom),
    said: registry.get(saidQuarksAtom),
    runtimes: { [board.installation]: ready(port(), -1) },
  }));
  await settle();
  expect(page.runs.runOf(on)).toEqual({ kind: "waiting", revision: board.revision });
});

test("whoever waits hears each change, until it lets go", () => {
  const page = quarkRuns(() => ({
    held: connections(null, []),
    said: new Map(),
    runtimes: {},
  }));
  let heard = 0;
  const stop = page.runs.subscribe(() => {
    heard += 1;
  });
  page.changed();
  stop();
  page.changed();
  expect(heard).toBe(1);
});

test("each row's ask is a lookup: the page's lists are read once per change, however many rows ask", async () => {
  const studio = computer(STUDIO, "studio", []);
  const [board] = (await studio.matter.state()).quarks;
  if (!board) throw new Error("Board isn't installed");
  const run = board.status === "ready" && typeof board.run === "number" ? board.run : 0;
  /** The page's lists by computer, counting each time they are walked. */
  class Counted<K, V> extends Map<K, V> {
    walks = 0;
    override values() {
      this.walks += 1;
      return super.values();
    }
    override entries() {
      this.walks += 1;
      return super.entries();
    }
    override forEach(each: (value: V, key: K, map: Map<K, V>) => void) {
      this.walks += 1;
      super.forEach(each);
    }
    override [Symbol.iterator]() {
      this.walks += 1;
      return super[Symbol.iterator]();
    }
  }
  const quark = { ...board, computer: STUDIO };
  let said = new Counted([[STUDIO, [quark]]]);
  const held = connections(null, [reached(studio)]);
  const runtimes = { [board.installation]: ready(port(), run) };
  const page = quarkRuns(() => ({ held, said, runtimes }));
  const on = onOf(STUDIO, board.installation);
  // Five hundred rows, each asking whether its computer is reached.
  for (let row = 0; row < 500; row++) expect(page.runs.runOf(on).kind).toBe("reached");
  expect(said.walks).toBe(1);
  // A change: read once more, for every row after it.
  said = new Counted([[STUDIO, [quark]]]);
  page.changed();
  for (let row = 0; row < 500; row++) page.runs.runOf(on);
  expect(said.walks).toBe(1);
});
