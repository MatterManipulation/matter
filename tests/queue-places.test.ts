import { expect, test } from "vitest";
import { comparePlaces } from "../src/sdk/queue-places.ts";

test("places compare number by number, a shorter one first where one runs out", () => {
  expect(comparePlaces([5], [6])).toBeLessThan(0);
  expect(comparePlaces([5], [5, 0])).toBeLessThan(0);
  expect(comparePlaces([5, 9], [6])).toBeLessThan(0);
  expect(comparePlaces([5, 3], [5, 3])).toBe(0);
});
