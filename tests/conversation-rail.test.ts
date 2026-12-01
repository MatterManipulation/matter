import { expect, test } from "vitest";
import {
  RAIL_LEAST,
  railHeight,
  railIndexAt,
  railReading,
  railSwell,
  railTop,
} from "../src/ui/conversation/rail.ts";

test("the ticks are one per message, 8px apart until their room is full, whatever the turns' heights", () => {
  expect([0, 1, 2, 3, 4].map((index) => railTop(index, 5))).toEqual([0, 25, 50, 75, 100]);
  expect(railHeight(5)).toBe("min(32px, calc(100% - 48px))");
  expect(railHeight(200)).toBe("min(1592px, calc(100% - 48px))");
  expect(RAIL_LEAST).toBe(2);
});

test("the pointer picks the nearest tick, and the ticks near it swell, the nearest longest", () => {
  // Five ticks down a run 40px tall from 100px: 10px apart.
  expect([100, 104, 106, 120, 139, 400].map((y) => railIndexAt(5, 100, 40, y))).toEqual([
    0, 0, 1, 2, 4, 4,
  ]);
  expect([0, 1, 2, 3, 9, undefined].map(railSwell)).toEqual([1, 0.667, 0.417, 0.333, 0.333, 0.333]);
});

// Five turns starting at these heights, in a conversation 2600px tall.
const starts = [0, 300, 1200, 1250, 2000];
const at = (top: number, bottom: number) => railReading(starts, { top, bottom, end: 2600 });

test("the turns on screen are marked, and the marks follow the scroll", () => {
  expect(at(1000, 1600).shown).toEqual([false, true, true, true, false]);
  expect(at(1700, 2300).shown).toEqual([false, false, false, true, true]);
  expect(at(0, 250).shown).toEqual([true, false, false, false, false]);
});

test("the person is at the first message on screen, else at the turn being read", () => {
  expect(at(1000, 1600).current).toBe(2);
  expect(at(1700, 2300).current).toBe(4);
  // Within a long answer, no message on screen: the turn it answers.
  expect(at(400, 900).current).toBe(1);
  expect(at(2100, 2600).current).toBe(4);
  // Turns above those drawn have no start: they are behind the view.
  expect(railReading([undefined, undefined, 0, 500], { top: 100, bottom: 400, end: 900 })).toEqual({
    shown: [false, false, true, false],
    current: 2,
  });
});
