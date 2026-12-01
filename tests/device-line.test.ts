import { expect, test } from "vitest";
import { deviceLine } from "../src/renderer/settings/device-line.ts";
import type { PairedDevice } from "../src/sdk/devices.ts";

/** Noon of a day of the computer's calendar, `days` from 1 March 2026's. */
const noon = (days: number) => new Date(2026, 2, 1 + days, 12).getTime();
const device = (paired: number, used?: number): PairedDevice => ({
  id: "0b6f2d1e-3c4a-4b5d-8e6f-7a8b9c0d1e2f",
  name: "iPhone, Safari",
  paired,
  ...(used === undefined ? {} : { used }),
  connected: false,
});

test("a row says the day a device was last used, or that it wasn't since the day it paired", () => {
  const now = noon(10);
  expect(deviceLine(device(noon(2), now - 60_000), now)).toBe("Last used today");
  expect(deviceLine(device(noon(2), noon(9)), now)).toBe("Last used yesterday");
  expect(deviceLine(device(noon(2), noon(7)), now)).toBe("Last used 3 days ago");
  // Used only on the day it paired, or not at all: never since.
  expect(deviceLine(device(noon(7), noon(7) + 60_000), now)).toBe(
    "Paired 3 days ago, never used since",
  );
  expect(deviceLine(device(noon(7)), now)).toBe("Paired 3 days ago, never used since");
  expect(deviceLine(device(now - 60_000), now)).toBe("Paired today");
});
