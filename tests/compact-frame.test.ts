import { expect, test } from "vitest";
import { rowMark, shownMarkWidth } from "../src/renderer/mark-place.ts";
import {
  fitCompactRow,
  ROW_CHIP_SIGN,
  rowEnds,
  rowMarkLeft,
  TITLE_ROW_HEIGHT,
} from "../src/renderer/title-row.ts";
import {
  focusToggled,
  minied,
  minimizedWindow,
  started,
  type WindowId,
} from "../src/renderer/window-area.ts";
import { fullHeight, isCompact } from "../src/renderer/window-layout.ts";
import { windowView } from "../src/renderer/window-view.ts";
import { MARK_SIZE } from "../src/sdk/appearance.ts";

test("the page is compact where two panes don't fit across it, or it is short under a finger", () => {
  // Phones upright and on their side, a page one pixel either side of two
  // panes, and a desktop window half a screen high, which keeps its tiles.
  for (const [width, height, coarse, compact] of [
    [360, 780, true, true],
    [390, 844, true, true],
    [800, 360, true, true],
    [671, 900, false, true],
    [672, 900, false, false],
    [673, 900, false, false],
    [1024, 599, true, true],
    [1024, 600, true, false],
    [1440, 560, false, false],
    [1440, 960, false, false],
  ] as const)
    expect([width, height, coarse, isCompact({ width, height }, coarse)]).toEqual([
      width,
      height,
      coarse,
      compact,
    ]);
});

test("the height a keyboard takes is still the page's, until it is turned", () => {
  const tablet = { width: 1280, full: 800 };
  const at = (width: number, height: number) => fullHeight(tablet, { width, height });
  expect(at(1280, 420)).toBe(800);
  expect(at(1280, 900)).toBe(900);
  expect(at(800, 700)).toBe(700);
});

const viewAt = (
  area: ReturnType<typeof started>,
  minimized: readonly WindowId[],
  compact: boolean,
  layout: "tiles" | "floating" = "floating",
) =>
  windowView({
    area,
    open: area.open,
    minimized,
    layout,
    viewport: { width: 390, height: 844 },
    compact,
    row: { start: 80, end: 390 },
    workspaceShows: true,
    sizeOf: () => [600, 400],
    describe: (id) => ({ quark: null, title: id, view: null, params: null }),
  });

test("compact draws every window as one, edge to edge, the one in front on screen, and keeps the area as it was", () => {
  // Floating, one put away and one small: on a page with room each keeps its place.
  const kept = minied(
    minimizedWindow(started(["settings", "marketplace", "conversation"]), "marketplace", []),
    "conversation",
  );
  const area = { ...kept, active: "settings" as const };
  const wide = viewAt(area, area.minimized, false);
  expect(wide.mini).toBe("conversation");
  expect(wide.frames.find(({ id }) => id === "marketplace")?.onScreen).toBe(false);
  const phone = viewAt(area, area.minimized, true);
  expect(phone.mini).toBeNull();
  expect(phone.tiled).toBe(true);
  expect(phone.placement.dividers).toEqual([]);
  for (const frame of phone.frames) {
    expect(frame.rect).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    expect(frame.tile?.tabs).toEqual(["settings", "marketplace", "conversation"]);
    expect(frame.onScreen).toBe(frame.id === "settings");
  }
  expect(phone.windows.map(({ minimized, placement }) => [minimized, placement])).toEqual([
    [false, "maximized"],
    [false, "maximized"],
    [false, "maximized"],
  ]);
  // Its head is the title row, from the page's top.
  expect(phone.titleRow).toMatchObject({ headers: true, topInset: 0 });
  // Focus has nothing to fill there: the window in front is shown, not the focused one.
  const focused = focusToggled(area, "marketplace");
  expect(
    viewAt({ ...focused, active: "settings" }, [], true).frames.find(({ onScreen }) => onScreen)
      ?.id,
  ).toBe("settings");
});

test("compact, the mark is as wide as Settings says while the pill fits beside it and an ask's sign, else the widest that leaves the pill its least", () => {
  const phone = { left: 0, right: 360 };
  // Wide enough, as Settings says; on the desktop always.
  expect(shownMarkWidth(MARK_SIZE.max, { left: 0, right: 400 }, true)).toBe(MARK_SIZE.max);
  expect(shownMarkWidth(MARK_SIZE.max, phone, false)).toBe(MARK_SIZE.max);
  expect(shownMarkWidth(MARK_SIZE.min, phone, true)).toBe(MARK_SIZE.min);
  // At 360 the setting's most is held at the widest that fits.
  const width = shownMarkWidth(MARK_SIZE.max, phone, true);
  expect(width).toBe(60);
  const mark = rowMark(rowMarkLeft(phone, true), width, true);
  // The mark sits on the row's middle, the row the whole head's height.
  expect(mark.middle.y).toBe(TITLE_ROW_HEIGHT / 2);
  expect(mark.hit(1)).toMatchObject({ height: TITLE_ROW_HEIGHT });
  const bare = rowEnds(phone, mark.end, 360);
  // On a phone what waits beside the mark is its sign, never its words.
  expect(fitCompactRow(bare).chip).toEqual({ maxWidth: ROW_CHIP_SIGN, words: false });
  const head = bare.end - (bare.start + ROW_CHIP_SIGN + 10);
  // The pill keeps its least there, its 8 px from the page's end with it.
  expect(head - 8).toBeGreaterThanOrEqual(232 - 8);
  // A pixel wider and it wouldn't.
  const wider = rowMark(rowMarkLeft(phone, true), width + 1, true);
  expect(wider.end).toBeGreaterThan(mark.end);
  expect(bare.end - (wider.end + 10 + ROW_CHIP_SIGN + 10)).toBeLessThan(232);
});
