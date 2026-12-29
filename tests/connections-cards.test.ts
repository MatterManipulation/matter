import { expect, test } from "vitest";
import type { ReachedComputer } from "../src/contract/computers.ts";
import { joined, latest } from "../src/renderer/settings/connections/cards.ts";
import type { ComputerRecord } from "../src/renderer/shell/computers.ts";
import type { PairedDevice } from "../src/sdk/devices.ts";

const computer = (id: string, name: string): ReachedComputer => ({
  id,
  name,
  origin: `https://${name}.example.ts.net:4000`,
});
const record = (id: string, name: string): ComputerRecord => ({ computer: computer(id, name) });
const device = (id: string, fields: Partial<PairedDevice> = {}): PairedDevice => ({
  id,
  name: id,
  paired: 1_000,
  connected: false,
  ...fields,
});

test("joined makes one card per computer: those added here first in the roster's order, each with its pairings here, then those only let in, in pairing order; every device without a computer is a phone", () => {
  const studio = record("studio-id", "studio");
  const mini = record("mini-id", "mini");
  const studioFirst = device("studio-1", { computer: "studio-id" });
  const tower = device("tower-1", { computer: "tower-id" });
  const phone = device("iphone");
  const studioAgain = device("studio-2", { computer: "studio-id" });
  const attic = device("attic-1", { computer: "attic-id" });
  const towerAgain = device("tower-2", { computer: "tower-id" });
  const tablet = device("tablet");
  expect(
    joined([mini, studio], [studioFirst, tower, phone, studioAgain, attic, towerAgain, tablet]),
  ).toEqual({
    computers: [
      { id: "mini-id", record: mini, devices: [] },
      { id: "studio-id", record: studio, devices: [studioFirst, studioAgain] },
      { id: "tower-id", devices: [tower, towerAgain] },
      { id: "attic-id", devices: [attic] },
    ],
    phones: [phone, tablet],
  });
  expect(joined([], [])).toEqual({ computers: [], phones: [] });
});

test("latest is the pairing used last, or paired last where it wasn't used since", () => {
  const old = device("old", { paired: 1_000, used: 5_000 });
  const newer = device("newer", { paired: 3_000 });
  const fresh = device("fresh", { paired: 6_000 });
  expect(latest([])).toBeUndefined();
  expect(latest([old, newer])).toBe(old);
  expect(latest([newer, old])).toBe(old);
  expect(latest([old, fresh, newer])).toBe(fresh);
});
