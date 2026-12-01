import { expect, test } from "vitest";
import { DOUBLE_TAP_MS, doubleTap } from "../src/renderer/double-tap.ts";

/** Plays key events at the given times and counts the double taps. */
function play(events: readonly [type: "down" | "up", key: string, at: number, repeat?: boolean][]) {
  let taps = 0;
  const watch = doubleTap("Meta", () => taps++);
  for (const [type, key, timeStamp, repeat = false] of events)
    (type === "down" ? watch.keydown : watch.keyup)({ key, timeStamp, repeat });
  return taps;
}

test("two quick taps of the key fire once, on the second release", () => {
  expect(
    play([
      ["down", "Meta", 0],
      ["up", "Meta", 80],
      ["down", "Meta", 160],
      ["up", "Meta", 240],
    ]),
  ).toBe(1);
  // A third tap starts over rather than firing again.
  expect(
    play([
      ["down", "Meta", 0],
      ["up", "Meta", 80],
      ["down", "Meta", 160],
      ["up", "Meta", 240],
      ["down", "Meta", 300],
      ["up", "Meta", 360],
    ]),
  ).toBe(1);
});

test("a shortcut that holds the key, between or within the taps, never counts", () => {
  expect(
    play([
      ["down", "Meta", 0],
      ["down", "c", 40],
      ["up", "c", 70],
      ["up", "Meta", 90],
      ["down", "Meta", 160],
      ["up", "Meta", 240],
    ]),
  ).toBe(0);
  expect(
    play([
      ["down", "Meta", 0],
      ["up", "Meta", 80],
      ["down", "Meta", 160],
      ["down", ",", 200],
      ["up", "Meta", 240],
    ]),
  ).toBe(0);
});

test("taps too slow, a long hold and key repeat don't count", () => {
  expect(
    play([
      ["down", "Meta", 0],
      ["up", "Meta", 80],
      ["down", "Meta", 80 + DOUBLE_TAP_MS],
      ["up", "Meta", 100 + DOUBLE_TAP_MS],
    ]),
  ).toBe(0);
  // Held past the limit, the first press is no tap, however quick the next.
  expect(
    play([
      ["down", "Meta", 0],
      ["up", "Meta", DOUBLE_TAP_MS + 50],
      ["down", "Meta", DOUBLE_TAP_MS + 100],
      ["up", "Meta", DOUBLE_TAP_MS + 150],
    ]),
  ).toBe(0);
  // Key repeat while it is held doesn't restart the hold.
  expect(
    play([
      ["down", "Meta", 0],
      ["down", "Meta", 300, true],
      ["up", "Meta", DOUBLE_TAP_MS + 50],
      ["down", "Meta", DOUBLE_TAP_MS + 100],
      ["up", "Meta", DOUBLE_TAP_MS + 150],
    ]),
  ).toBe(0);
});
