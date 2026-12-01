// Where Matter's window opens, by value: what was saved, against the
// displays there are now, else the usual size on the primary display.
import { describe, expect, test } from "vitest";
import { type Display, openingPlace, placeOf } from "../src/shell/window-place.ts";

const SIZE = { width: 1440, height: 960 };

/** A laptop's display, its menu bar 25 px and its Dock 80 px. */
const laptop: Display = {
  bounds: { x: 0, y: 0, width: 1728, height: 1117 },
  workArea: { x: 0, y: 25, width: 1728, height: 1012 },
};
/** A monitor to its right, with no bars. */
const monitor: Display = {
  bounds: { x: 1728, y: 0, width: 2560, height: 1440 },
  workArea: { x: 1728, y: 0, width: 2560, height: 1440 },
};

const opening = (text: string | undefined, displays: readonly Display[] = [laptop]) =>
  openingPlace({
    saved: text === undefined ? undefined : placeOf(text),
    displays,
    primary: displays[0] ?? laptop,
    size: SIZE,
  });

const saved = (bounds: object, maximized = false) => JSON.stringify({ bounds, maximized });

/** The usual size centred on the laptop's work area. */
const usual = { x: 144, y: 51, width: 1440, height: 960 };

describe("where Matter's window opens", () => {
  test("where it was saved, when that fits a display", () => {
    const bounds = { x: 100, y: 60, width: 1200, height: 800 };
    expect(opening(saved(bounds))).toEqual({ bounds, maximized: false });
  });

  test("where it was saved on a second display that is still there", () => {
    const bounds = { x: 2000, y: 100, width: 1600, height: 1000 };
    expect(opening(saved(bounds), [laptop, monitor])).toEqual({ bounds, maximized: false });
  });

  test("where it was saved, reaching under the Dock and past the edges by an invisible border", () => {
    const bounds = { x: -7, y: 25, width: 1742, height: 1092 };
    expect(opening(saved(bounds))).toEqual({ bounds, maximized: false });
  });

  test("where it was saved 8 px past a display's edge, and at the usual size 9 px past it", () => {
    const edge = { x: -8, y: 60, width: 1200, height: 800 };
    expect(opening(saved(edge))).toEqual({ bounds: edge, maximized: false });
    expect(opening(saved({ ...edge, x: -9 }))).toEqual({ bounds: usual, maximized: false });
  });

  test("at the usual size on the primary display when it was saved partly off screen", () => {
    expect(opening(saved({ x: 900, y: 60, width: 1200, height: 800 }))).toEqual({
      bounds: usual,
      maximized: false,
    });
  });

  test("at the usual size when its title row was saved under the menu bar", () => {
    expect(opening(saved({ x: 100, y: 0, width: 1200, height: 800 }))).toEqual({
      bounds: usual,
      maximized: false,
    });
  });

  test("at the usual size on the primary display when the display it was saved on is gone", () => {
    expect(opening(saved({ x: 2000, y: 100, width: 1600, height: 1000 }))).toEqual({
      bounds: usual,
      maximized: false,
    });
  });

  test("at the usual size when nothing was saved", () => {
    expect(opening(undefined)).toEqual({ bounds: usual, maximized: false });
  });

  test.each([
    ["not JSON", "{ bounds"],
    ["not a place", JSON.stringify({ width: 1200, height: 800 })],
    ["a size of none", saved({ x: 0, y: 30, width: 0, height: 800 })],
    ["a fraction", saved({ x: 0.5, y: 30, width: 1200, height: 800 })],
    ["a field too many", JSON.stringify({ ...JSON.parse(saved(usual)), fullScreen: true })],
  ])("at the usual size when what was saved is %s", (_what, text) => {
    expect(placeOf(text)).toBeUndefined();
    expect(opening(text)).toEqual({ bounds: usual, maximized: false });
  });

  test("maximized over where it was saved, when it was maximized", () => {
    const bounds = { x: 100, y: 60, width: 1200, height: 800 };
    expect(opening(saved(bounds, true))).toEqual({ bounds, maximized: true });
  });

  test("maximized on the primary display when it was maximized on a display that is gone", () => {
    expect(opening(saved({ x: 2000, y: 100, width: 1600, height: 1000 }, true))).toEqual({
      bounds: usual,
      maximized: true,
    });
  });

  test("no larger than the primary display's work area", () => {
    const small: Display = {
      bounds: { x: 0, y: 0, width: 1280, height: 800 },
      workArea: { x: 0, y: 23, width: 1280, height: 777 },
    };
    expect(opening(undefined, [small])).toEqual({
      bounds: { x: 0, y: 23, width: 1280, height: 777 },
      maximized: false,
    });
  });
});
