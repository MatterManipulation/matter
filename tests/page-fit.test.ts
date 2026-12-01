import { expect, test } from "vitest";
import {
  FLIP_MS,
  fitFrom,
  fitPage,
  frameHeight,
  PAGE_HEIGHT_FIT,
  type PageFit,
} from "../src/ui/conversation/page-fit.ts";

/** The fit after the page, drawn at `drawn` by the check, reports each of `heights` at its time. */
const reports = (drawn: number, heights: [number, number][]) =>
  heights.reduce<PageFit>((fit, [height, at]) => fitPage(fit, height, at), fitFrom(drawn));

/** A page living in its frame for ten seconds: each frame it lays out to
 * `laysOut` of its frame's height and the time, and says so when that changed,
 * as a guest reports its preferred size. The frame follows the fit. */
function live(drawn: number, laysOut: (frame: number, at: number) => number) {
  let fit = fitFrom(drawn);
  let said: number | undefined;
  for (let at = 0; at < 10_000; at += 16) {
    const height = laysOut(frameHeight(fit), at);
    if (height === said) continue;
    said = height;
    fit = fitPage(fit, height, at);
  }
  return fit;
}

test("a page is fitted to each height it lays out to, growing and shrinking", () => {
  expect(
    reports(200, [
      [300, 0],
      [450, 50],
      [120, 100],
    ]),
  ).toMatchObject({ height: 120, left: { height: 450, at: 100 } });
});

test("a page that fills its frame stands at the height the check drew it at: its frame's own height says nothing", () => {
  // Unchanged, and still fitted: what it lays out to later is its own.
  // `height: 100%` on html and body.
  expect(live(600, (frame) => frame)).toEqual(fitFrom(600));
  // `min-height: 100vh` round a little content, and round more than fills it.
  expect(live(600, (frame) => Math.max(120, frame))).toEqual(fitFrom(600));
  expect(live(900, (frame) => Math.max(900, frame))).toEqual(fitFrom(900));
  // The same, drawn at a height of its content's that the frame then outgrows.
  expect(live(105, (frame) => Math.max(105, frame))).toEqual(fitFrom(105));
});

test("a box in vh under other content follows its frame: the page stands at the check's height and isn't fitted again", () => {
  const fit = live(800, (frame) => 200 + frame);
  expect(fit).toEqual({ height: 800, drawn: 800, settled: true });
  expect(frameHeight(fit)).toBe(801);
});

test("a page that honestly grows a pixel at a time is fitted all the way, never settled", () => {
  const fit = live(300, (_frame, at) => 300 + Math.floor(at / 100));
  expect(fit.settled).toBeUndefined();
  // Within the frame's spare pixel of the page's last height, 399.
  expect(frameHeight(fit)).toBeGreaterThanOrEqual(399);
  expect(fit.height).toBeLessThanOrEqual(399);
});

test("a page that grows twice at once by just what its frame grew is taken for one that follows its frame", () => {
  // Rows of one height added faster than a person could: it stands at the
  // height the check drew it at, which a page done drawing by then reads whole.
  expect(
    reports(300, [
      [340, 0],
      [380, 16],
    ]),
  ).toEqual({ height: 300, drawn: 300, settled: true });
  // Later, it is a change of its own.
  expect(
    reports(300, [
      [340, 0],
      [380, FLIP_MS + 1],
    ]),
  ).toMatchObject({ height: 380 });
});

test("a page that goes back to the height it just left, at once, keeps the larger and isn't fitted again", () => {
  const settled = reports(200, [
    [300, 0],
    [200, 30],
  ]);
  expect(settled).toEqual({ height: 300, drawn: 200, settled: true });
  expect(fitPage(settled, 600, 5_000)).toBe(settled);
});

test("a page the person opens and closes again is fitted each time", () => {
  expect(
    reports(200, [
      [400, 0],
      [200, FLIP_MS + 1],
    ]),
  ).toMatchObject({ height: 200, left: { height: 400, at: FLIP_MS + 1 } });
});

test("a page's frame is a pixel taller than the page, however long, up to the cap: one that fits has nothing to scroll", () => {
  expect(frameHeight(fitFrom(173))).toBe(174);
  // A long page stands whole in the reply.
  expect(frameHeight(fitFrom(2_600))).toBe(2_601);
  expect(frameHeight(fitFrom(PAGE_HEIGHT_FIT))).toBe(PAGE_HEIGHT_FIT + 1);
  expect(frameHeight(fitFrom(PAGE_HEIGHT_FIT * 3))).toBe(PAGE_HEIGHT_FIT + 1);
});
