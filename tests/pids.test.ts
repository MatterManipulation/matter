import { expect, test } from "vitest";
import { isSignallable, pidIn, pidOf } from "./pids.ts";

test("a test signals only a process it has the ID of: never 0, a group, init or none", () => {
  expect(pidOf({ pid: 4242 })).toBe(4242);
  for (const process of [
    undefined,
    {},
    { pid: 0 },
    { pid: 1 },
    { pid: -4242 },
    { pid: Number.NaN },
  ])
    expect(() => pidOf(process)).toThrow("No process to signal");
  expect([0, 1, -1, 2, 4242, Number.NaN].filter(isSignallable)).toEqual([2, 4242]);
});

test("an ID read from what a process printed is refused when it printed none", () => {
  expect(pidIn(" 4242\n")).toBe(4242);
  for (const printed of ["", "\n", "-1", "1", "job"])
    expect(() => pidIn(printed)).toThrow("No process to signal");
});
