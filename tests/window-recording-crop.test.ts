import { expect, test } from "vitest";
import {
  pastKept,
  WINDOW_RECORDINGS_KEPT,
  windowRecordingPath,
} from "../src/home/window-recordings.ts";
import { areaChange } from "../src/renderer/window-recording.ts";
import { cropOf, fitInto, outputOf } from "../src/shell/web-recorder.ts";
import { areaOf } from "../src/shell/window-recording.ts";

const BOUNDS = { width: 1920, height: 1080 };

test("a window's rectangle is zoomed as the page is and taken as a part of Matter's frame", () => {
  const rect = { x: 100, y: 50, width: 400, height: 300 };
  expect(areaOf(rect, 1, { width: 1000, height: 500 })).toEqual({
    x: 0.1,
    y: 0.1,
    width: 0.4,
    height: 0.6,
  });
  // Compact density zooms the page out: the same CSS rectangle is less of the frame.
  expect(areaOf(rect, 0.5, { width: 1000, height: 500 })).toEqual({
    x: 0.05,
    y: 0.05,
    width: 0.2,
    height: 0.3,
  });
});

test("the area is found in the frame whatever pixels it comes at, and kept inside it", () => {
  const area = { x: 0.25, y: 0.5, width: 0.5, height: 0.25 };
  expect(cropOf(area, 1440, 960)).toEqual({ x: 360, y: 480, width: 720, height: 240 });
  // A screen of twice the pixels: twice the crop.
  expect(cropOf(area, 2880, 1920)).toEqual({ x: 720, y: 960, width: 1440, height: 480 });
  // Past the frame's edge, it stops at the edge.
  expect(cropOf({ x: 0.9, y: -0.1, width: 0.5, height: 0.5 }, 1000, 1000)).toEqual({
    x: 900,
    y: 0,
    width: 100,
    height: 500,
  });
});

test("the video's size is the window's first size, within 1920 by 1080, even, never larger", () => {
  expect(outputOf({ x: 0, y: 0, width: 751, height: 401 }, BOUNDS)).toEqual({
    width: 750,
    height: 400,
  });
  // A window on a screen of twice the pixels is scaled down to fit, its shape kept.
  expect(outputOf({ x: 0, y: 0, width: 2880, height: 1800 }, BOUNDS)).toEqual({
    width: 1728,
    height: 1080,
  });
  expect(outputOf({ x: 0, y: 0, width: 3840, height: 1000 }, BOUNDS)).toEqual({
    width: 1920,
    height: 500,
  });
});

test("a window resized while it records is drawn as large as fits, centred on black", () => {
  const output = { width: 800, height: 400 };
  // As it started: the whole video.
  expect(fitInto({ x: 10, y: 10, width: 800, height: 400 }, output)).toEqual({
    x: 0,
    y: 0,
    width: 800,
    height: 400,
  });
  // Made narrower: bars at its sides.
  expect(fitInto({ x: 10, y: 10, width: 400, height: 400 }, output)).toEqual({
    x: 200,
    y: 0,
    width: 400,
    height: 400,
  });
  // Made wider: bars above and below.
  expect(fitInto({ x: 0, y: 0, width: 1600, height: 400 }, output)).toEqual({
    x: 0,
    y: 100,
    width: 800,
    height: 200,
  });
});

test("the page tells a recording where its window went, or that it is seen no more", () => {
  const last = { x: 10, y: 20, width: 300, height: 200 };
  expect(areaChange(last, { ...last })).toBeUndefined();
  // Less than half a pixel is where it was.
  expect(areaChange(last, { ...last, x: 10.4 })).toBeUndefined();
  expect(areaChange(last, { ...last, x: 40 })).toEqual({ ...last, x: 40 });
  expect(areaChange(last, { ...last, height: 260 })).toEqual({ ...last, height: 260 });
  // Minimized or behind a tab: no frame; under the first open: no size.
  expect(areaChange(last, undefined)).toBe("hidden");
  expect(areaChange(last, { x: 0, y: 0, width: 0, height: 0 })).toBe("hidden");
});

test("a recording is named for when it was made, so names sort as they were made, with no colon", () => {
  const first = windowRecordingPath("/home", Date.UTC(2026, 10, 23, 9, 5, 7, 8));
  const later = windowRecordingPath("/home", Date.UTC(2026, 10, 23, 10, 0, 0, 0));
  expect(first.replaceAll("\\", "/")).toBe("/home/window-recordings/2026-11-23T09-05-07.008Z.webm");
  expect(first.slice(1)).not.toContain(":");
  expect([later, first].sort()).toEqual([first, later]);
});

test("the newest 20 recordings are kept, and a file of any other name is left", () => {
  const at = (minute: number) => `2026-11-23T10-${String(minute).padStart(2, "0")}-00.000Z.webm`;
  const made = Array.from({ length: 23 }, (_, minute) => at(minute));
  const names = [...made].reverse().concat("notes.webm", "2026-11-23.webm");
  expect(WINDOW_RECORDINGS_KEPT).toBe(20);
  expect(pastKept(names).sort()).toEqual([at(0), at(1), at(2)]);
  expect(pastKept(made.slice(0, 20))).toEqual([]);
});
