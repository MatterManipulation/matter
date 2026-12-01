import { expect, test } from "vitest";
import { movedOn, onDevicePixel } from "../src/ui/conversation/transcript-geometry.ts";

test("a place lands on the nearest whole device pixel, at any scale", () => {
  // A third of a pixel as the browser reads it back, a float a hair under the
  // third: the same device pixel as the exact third, never the one below.
  expect(onDevicePixel(4395.66650390625, 3)).toBe(13187 / 3);
  expect(onDevicePixel(13187 / 3, 3)).toBe(13187 / 3);
  expect(onDevicePixel(4335.560572408429, 3)).toBe(13007 / 3);
  expect(onDevicePixel(4304.475425840505, 3)).toBe(12913 / 3);
  expect(onDevicePixel(3717.6, 1)).toBe(3718);
  expect(onDevicePixel(10.3, 2.625)).toBe(27 / 2.625);
  // No scale known, as in a window not yet shown: whole pixels.
  expect(onDevicePixel(10.4, 0)).toBe(10);
  expect(onDevicePixel(10.6, Number.NaN)).toBe(11);
  for (const ratio of [1, 1.5, 2, 2.625, 3, 4])
    for (let top = 0; top < 50; top += 0.137) {
      const placed = onDevicePixel(top, ratio);
      expect(Math.abs(placed - top) * ratio).toBeLessThanOrEqual(0.5 + 1e-9);
      // A view already there is not moved again.
      expect(onDevicePixel(placed, ratio)).toBe(placed);
    }
});

test("a view in the room's spare pixels hasn't moved on from the place it keeps", () => {
  // At a scale of 3: kept at 500⅓, the room running on to 502.
  const held = 500 + 1 / 3;
  const spare = 502 - held;
  expect(movedOn(502, 502, held, spare)).toBe(false);
  expect(movedOn(held + spare + 1, held + spare + 1, held, spare)).toBe(false);
  // Followed on past the room by new words, and drawn there: moved on.
  expect(movedOn(504, 504, held, spare)).toBe(true);
  // Moved in this frame but not yet drawn there: still kept.
  expect(movedOn(504, 501, held, spare)).toBe(false);
  // A room that ends at the kept place leaves a pixel of rounding, as before.
  expect(movedOn(held + 1, held + 1, held, 0)).toBe(false);
  expect(movedOn(held + 1.5, held + 1.5, held, 0)).toBe(true);
});
