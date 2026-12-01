// A window's peers name each computer's installation of the quark by one
// `on` for the page's life: a new port, as the quark starts again there, is
// the same `on`, and the window's owner says its own.
import { expect, test } from "vitest";
import type { Connection, PlacedQuark } from "../src/renderer/connections.ts";
import { peersKey, quarkPeers } from "../src/renderer/quark-peers.ts";
import type { RunPort } from "../src/renderer/window-port.ts";
import { internalPortOf, testWindowPort } from "../src/testing/window-port.ts";
import { computer, reached, STUDIO } from "./spans-fixture.tsx";

const ignore = () => {};
const acts = {
  navigate: ignore,
  open: ignore,
  scope: (_connection: Connection, children: unknown) => children as never,
  hold: () => ignore,
  here: () => false,
  reading: () => ignore,
  say: ignore,
};
const portOf = () =>
  ({ ...internalPortOf(testWindowPort()), pane: () => ignore }) as unknown as RunPort;

test("a computer's quark keeps its on when it starts again, and the owner names its own", async () => {
  const studio = computer(STUDIO, "studio", []);
  const [board] = (await studio.matter.state()).quarks;
  if (!board) throw new Error("Board isn't installed");
  const quark: PlacedQuark = { ...board, computer: STUDIO };
  const connection = reached(studio);
  const peersOn = (port: RunPort) =>
    quarkPeers({ quark, connection }, [{ quark, connection, port }], acts, true, []);
  const before = peersOn(portOf());
  const after = peersOn(portOf());
  expect(after.all[0]?.on).toBe(before.all[0]?.on);
  expect(before.owner.on).toBe(before.all[0]?.on);
});

test("a window's peers are made anew when only what it can't reach changes, its runs the same", async () => {
  const studio = computer(STUDIO, "studio", []);
  const [board] = (await studio.matter.state()).quarks;
  if (!board) throw new Error("Board isn't installed");
  const quark: PlacedQuark = { ...board, computer: STUDIO };
  const connection = reached(studio);
  const runs = [{ quark, connection, port: portOf() }];
  // Its own computer away keeps its run: only the list says it.
  expect(peersKey(runs, true, () => false, [])).not.toBe(
    peersKey(runs, true, () => false, [{ on: `${STUDIO}/board-studio`, name: "studio" }]),
  );
});

test("a window's peers are made anew when only a computer's icon changes, and say the new one", async () => {
  const studio = computer(STUDIO, "studio", []);
  const [board] = (await studio.matter.state()).quarks;
  if (!board) throw new Error("Board isn't installed");
  const quark: PlacedQuark = { ...board, computer: STUDIO };
  const was = reached(studio);
  const now: Connection = { ...was, computer: { ...was.computer, icon: "cloud" } };
  const port = portOf();
  const runsOn = (connection: Connection) => [{ quark, connection, port }];
  expect(peersKey(runsOn(now), true, () => false, [])).not.toBe(
    peersKey(runsOn(was), true, () => false, []),
  );
  const peers = quarkPeers({ quark, connection: now }, runsOn(now), acts, true, []);
  expect([peers.owner.icon, peers.all[0]?.icon]).toEqual(["cloud", "cloud"]);
});

test("a window's peers are made anew when only a computer's connection is another, the run's port the same", async () => {
  const studio = computer(STUDIO, "studio", []);
  const [board] = (await studio.matter.state()).quarks;
  if (!board) throw new Error("Board isn't installed");
  const quark: PlacedQuark = { ...board, computer: STUDIO };
  const port = portOf();
  const was = reached(studio);
  const keyOn = (connection: Connection) =>
    peersKey([{ quark, connection, port }], true, () => false, []);
  expect(keyOn(was)).toBe(keyOn(was));
  expect(keyOn({ ...was })).not.toBe(keyOn(was));
});
