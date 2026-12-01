import { expect, test } from "vitest";
import type { ReachedComputer } from "../src/contract/computers.ts";
import { initialsOf, joined, latest, turnOf } from "../src/renderer/settings/connections/cards.ts";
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

test("initialsOf takes the first letter of the name's first two words, or a one-word name's first two, in capitals", () => {
  expect(initialsOf("studio in the back room")).toBe("SI");
  expect(initialsOf("  Mac   mini ")).toBe("MM");
  expect(initialsOf("Tower")).toBe("TO");
  expect(initialsOf("x")).toBe("X");
  expect(initialsOf("ägir öland")).toBe("ÄÖ");
  expect(initialsOf("")).toBe("");
});

test("turnOf turns a computer's colour by a step of 30 degrees its ID alone decides", () => {
  const ids = Array.from(
    { length: 48 },
    (_, at) => `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`,
  );
  const turns = ids.map(turnOf);
  expect(turns.map((each) => [each % 30, each >= 0 && each < 360])).toEqual(
    ids.map(() => [0, true]),
  );
  expect(ids.map(turnOf)).toEqual(turns);
  // Different IDs fall on different colours: more than a handful of the twelve.
  expect(new Set(turns).size).toBeGreaterThan(6);
  expect(turnOf("")).toBe(0);
  expect(turnOf("a")).toBe((97 % 12) * 30);
});
