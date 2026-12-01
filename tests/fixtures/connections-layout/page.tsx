import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { ReachedComputer, Standing } from "../../../src/contract/computers.ts";
import type { Device, Roster } from "../../../src/renderer/bridges.ts";
import { type Connection, connections } from "../../../src/renderer/connections.ts";
import { ConnectionsPage } from "../../../src/renderer/settings/connections/ConnectionsPage.tsx";
import { factsAtom } from "../../../src/renderer/shell/computers.ts";
import { connectionsAtom, deviceAtom } from "../../../src/renderer/shell/registry.tsx";
import type { DesktopBridge } from "../../../src/sdk/desktop.ts";
import type { DevicesReach, PairedDevice } from "../../../src/sdk/devices.ts";
import "../../../src/renderer/index.css";

/** A computer's address that fits a line, and a long one, as a person's may
 * be; never a real tailnet's. */
const SHORT = "https://computer.example.ts.net:40595";
const LONG = "https://my-long-computer-name.example-tailnet.ts.net:40595";
/** The commands for a Mac whose Tailscale is the app alone: their longest. */
const APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const ON_COMMAND = `${APP} serve --bg --https=40595 http://127.0.0.1:40595`;
const OFF_COMMAND = `${APP} serve --https=40595 --set-path=/ off`;
const off: DevicesReach = { kind: "command", address: SHORT, command: ON_COMMAND };
const on = (address: string): DevicesReach => ({ kind: "address", address, command: OFF_COMMAND });

const DAY = 86_400_000;
const HERE = "8d2f4c1a-3b5e-4f6a-9c7d-1e2f3a4b5c6d";
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const computer = (
  n: number,
  name: string,
  more: Partial<ReachedComputer> = {},
): ReachedComputer => ({
  id: id(n),
  name,
  origin: `https://${name.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}.example.ts.net:4000`,
  ...more,
});

/** The roster, each computer where its reach stands: connected with a long
 * name, away, turned off here, and connected both ways; then one only let
 * in here, by its pairing alone. */
const LONG_NAME = computer(1, "The MacBook Pro in the upstairs studio");
const AWAY = computer(2, "my-workstation");
const OFF = computer(3, "mini", { off: true });
const BOTH = computer(4, "studio");
const LET_IN = id(5);
const ROSTER: readonly ReachedComputer[] = [LONG_NAME, AWAY, OFF, BOTH];
const FACTS: Readonly<Record<string, { reach: Standing }>> = {
  [LONG_NAME.id]: {
    reach: { kind: "connected", platform: "darwin", host: "the-macbook-pro.example.ts.net" },
  },
  [AWAY.id]: { reach: { kind: "unreachable" } },
  [OFF.id]: { reach: { kind: "off" } },
  [BOTH.id]: { reach: { kind: "connected", platform: "linux", host: "studio.example.ts.net" } },
};

/** The paired devices: the computers let in (one both ways, one only let
 * in, used three days ago), then the phones, each line as long as a
 * device's gets, with an address as long as Tailscale gives one. */
const PAIRED: readonly PairedDevice[] = [
  {
    id: "device-studio",
    name: "Matter on studio",
    paired: Date.now() - 30 * DAY,
    computer: BOTH.id,
    connected: true,
  },
  {
    id: "device-garage",
    name: "Matter on Garage Linux box",
    paired: Date.now() - 30 * DAY,
    used: Date.now() - 3 * DAY,
    computer: LET_IN,
    connected: false,
  },
  ...["iPhone, Safari", "Android, Chrome", "Mac, Safari", "Windows, Edge", "Linux, Chrome"].map(
    (name, at): PairedDevice => ({
      id: `device-${at}`,
      name,
      paired: Date.now() - 30 * DAY,
      ...(at < 3 ? { used: Date.now() - 3 * DAY } : {}),
      ...(at === 0 ? { from: "100.101.102.103" } : {}),
      ...(at === 1 ? { from: "fd7a:115c:a1e0:ab12:4843:cd96:6258:b240" } : {}),
      ...(at === 3 ? { from: "100.64.0.7" } : {}),
      connected: at === 4,
    }),
  ),
];

/** This computer's devices, at `reach`, and a Serve that refuses every
 * turn: the command shows once its switch is pressed. */
const bridge = (reach: DevicesReach): DesktopBridge["devices"] => ({
  snapshot: async () => ({ ok: true, devices: PAIRED }),
  reach: async () => reach,
  here: null,
  onChange: () => () => {},
  onPaired: () => () => {},
  onLinkSpent: () => () => {},
  onTurned: () => () => {},
  onPairAsked: () => () => {},
  link: async () => "",
  serve: () => Promise.reject(new Error("Tailscale didn't allow it.")),
  hideLink: async () => {},
  sheet: async () => {},
  endLink: async () => {},
  linkLeft: async () => null,
  onLink: () => () => {},
  unpair: async () => {},
  unpairOthers: async () => 0,
  rename: async () => {},
});

/** Matter's window's roster of the computers above. */
const roster = {
  kind: "link",
  snapshot: async () => ({ ok: true, computers: ROSTER }),
  onChange: () => () => {},
} as unknown as Roster;

/** The page at the widths it is shown at, off and on, from Settings' column
 * in a wide window to a phone's: a name, its width, its reach, whether its
 * switch is pressed (to a refusal), and the text it shows to copy. */
const WIDTHS = [680, 524, 398, 360, 320];
type Pane = [string, number, DevicesReach, boolean, string];
/** An address as its row shows it: without its scheme. */
const shown = (address: string) => address.replace("https://", "");
const panes: Pane[] = [
  ...WIDTHS.flatMap((width): Pane[] => [
    [`off ${width}`, width, off, false, ""],
    [`on ${width}`, width, on(SHORT), false, shown(SHORT)],
  ]),
  ["long 398", 398, on(LONG), false, shown(LONG)],
  ["long 320", 320, on(LONG), false, shown(LONG)],
  ["refused on 320", 320, off, true, ON_COMMAND],
  ["refused off 320", 320, on(SHORT), true, `${shown(SHORT)}${OFF_COMMAND}`],
  // A step's line, with its two quiet actions under it: the longest step's
  // words and both actions, at Settings' column and a phone's.
  ...[680, 320].map(
    (width): Pane => [`https ${width}`, width, { kind: "step", step: "https" }, false, ""],
  ),
];

/** One pane's page, on a registry of its own, as Matter's window at its own
 * computer draws it. */
function Connections({ reach }: { reach: DevicesReach }) {
  const [{ devices, registry }] = useState(() => paneOf(reach));
  return (
    <RegistryContext.Provider value={registry}>
      <ConnectionsPage
        roster={roster}
        at={{ computer: HERE, devices, away: null }}
        openExternal={() => {}}
        onAsk={() => {}}
      />
    </RegistryContext.Provider>
  );
}

function paneOf(reach: DevicesReach) {
  const devices = bridge(reach);
  const here = {
    computer: { id: HERE, name: "workshop", platform: "linux" },
    matter: { computer: { id: HERE, name: "workshop" }, devices },
    agent: undefined,
    base: "",
    state: { kind: "live" },
  } as unknown as Connection;
  const device = {
    platform: "linux",
    computers: roster,
    network: { online: () => true, onChange: () => () => {} },
  } as unknown as Device;
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, device],
      [connectionsAtom, connections(here)],
      [factsAtom, FACTS],
    ],
  });
  return { devices, registry };
}

function Page() {
  return (
    <main style={{ display: "flex", flexDirection: "column", gap: 24, padding: 16 }}>
      {panes.map(([name, width, reach, press, text]) => (
        <section
          key={name}
          data-pane={name}
          data-press={press ? "" : undefined}
          data-text={text}
          style={{ width, display: "flex", flexDirection: "column", gap: 16 }}
        >
          <Connections reach={reach} />
        </section>
      ))}
    </main>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("No root");
createRoot(root).render(<Page />);
