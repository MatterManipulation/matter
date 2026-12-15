import { expect, test } from "vitest";
import { rowMark } from "../src/renderer/mark-place.ts";
import { markLayout } from "../src/renderer/nucleus-streams.ts";
import {
  fitTitleRow,
  HEADER_ROOM_MIN,
  headerInsets,
  LEADING_BUTTONS_EXTRA,
  macLightsPosition,
  ROW_CHIP_SIGN,
  ROW_CHIP_WORDS_MIN,
  ROW_SYSTEM_GAP,
  rowEnds,
  rowMarkLeft,
  rowWithChip,
  systemButtonsHeight,
  TITLE_ROW_HEIGHT,
  TITLE_ROW_MIDDLE,
  type TitleRowRoom,
  titleRowRoom,
  WINDOW_HEADER_HEIGHT,
} from "../src/renderer/title-row.ts";
import { focusToggled, started, type WindowId } from "../src/renderer/window-area.ts";
import { STAGE_PADDING, type WindowLayout } from "../src/renderer/window-layout.ts";
import { windowView } from "../src/renderer/window-view.ts";
import { DEFAULT_APPEARANCE, MARK_SIZE } from "../src/sdk/appearance.ts";
import { quarkWindow } from "./window-fixture.ts";

test("the title row's room is the overlay's title bar area, or the whole row without one", () => {
  const off = (area: { x: number; width: number } | null) =>
    titleRowRoom(1440, { mac: false, area });
  expect(off(null)).toEqual({ left: 0, right: 1440 });
  // A hidden overlay answers an empty area.
  expect(off({ x: 0, width: 0 })).toEqual({ left: 0, right: 1440 });
  expect(off({ x: 0, width: 1302 })).toEqual({ left: 0, right: 1302 });
  expect(off({ x: 138, width: 1302 })).toEqual({ left: 138, right: 1440 });
});

test("on a Mac the room starts past the traffic lights, as the page's zoom draws them", () => {
  const at = (zoom: number) => titleRowRoom(1440, { mac: true, zoom, fullScreen: false });
  expect(at(1)).toEqual({ left: 76, right: 1440 });
  // Compact density draws the page smaller: the lights take more of it.
  expect(at(0.9).left).toBeCloseTo(84.4, 1);
});

test("a Mac in native full screen leaves the row's start to the mark", () => {
  for (const zoom of [1, 0.9]) {
    const room = titleRowRoom(360, { mac: true, zoom, fullScreen: true });
    expect(room).toEqual({ left: 0, right: 360 });
    expect(rowMarkLeft(room, false)).toBe(STAGE_PADDING + 14);
  }
});

test("a Mac's traffic lights sit on the middle of the top row's headers", () => {
  // 14 pt tall, so their middle is 7 pt under where Electron puts them.
  for (const zoom of [1, 0.9])
    expect(macLightsPosition(zoom).y + 7).toBeCloseTo(TITLE_ROW_MIDDLE * zoom, 0);
  expect(macLightsPosition(1)).toEqual({ x: 16, y: 23 });
});

test("the system overlay keeps its native hit area within the row at both densities", () => {
  expect(systemButtonsHeight(1)).toBe(48);
  expect(systemButtonsHeight(0.9)).toBe(43);
});

test("only an end overlay reserves the gap before the system's buttons", () => {
  expect(ROW_SYSTEM_GAP).toBe(16);
  for (const zoom of [1, 0.9]) {
    const width = 1440 / zoom,
      end = width - 114 / zoom;
    expect(
      rowEnds(titleRowRoom(width, { mac: false, area: { x: 0, width: end } }), 100, width).end,
    ).toBe(end - 16);
    expect(
      rowEnds(titleRowRoom(width, { mac: false, area: { x: 114 / zoom, width: end } }), 200, width)
        .end,
    ).toBe(width);
    expect(
      rowEnds(titleRowRoom(width, { mac: true, zoom, fullScreen: false }), 200, width).end,
    ).toBe(width);
  }
});

test("the mark sits on the row's middle, past the lights or at the very start", () => {
  const { extent } = markLayout(MARK_SIZE.min, 1);
  const mac = rowMark(
    rowMarkLeft(titleRowRoom(1440, { mac: true, zoom: 1, fullScreen: false }), false),
    MARK_SIZE.min,
    false,
  );
  expect(mac.middle).toEqual({ x: 86 + extent.width / 2, y: TITLE_ROW_MIDDLE });
  // With no lights it starts where a header's title would.
  const linux = rowMark(rowMarkLeft({ left: 0, right: 1326 }, false), MARK_SIZE.min, false);
  expect(linux.middle.x - extent.width / 2).toBe(STAGE_PADDING + 14);
  // The pointer has the header's whole height over it, and no more.
  const hit = linux.hit(1);
  expect(linux.canvas.top + hit.top).toBe(STAGE_PADDING);
  expect(linux.canvas.top + hit.top + hit.height).toBe(TITLE_ROW_HEIGHT);
  // What hangs from it starts under the row, at its start.
  expect(linux.drop).toBeGreaterThan(TITLE_ROW_HEIGHT);
  expect(linux.hang).toBeLessThan(linux.middle.x);
});

test("from the least size Settings allows to the most, the mark keeps the row's middle and height, and what stands beside and hangs from it follow its width", () => {
  const left = rowMarkLeft({ left: 0, right: 1326 }, false);
  const least = rowMark(left, MARK_SIZE.min, false);
  const most = rowMark(left, MARK_SIZE.max, false);
  for (const mark of [least, most]) {
    expect(mark.middle.y).toBe(TITLE_ROW_MIDDLE);
    // The pointer has the header's height at every size, so the row never grows.
    expect(mark.canvas.top + mark.hit(1).top).toBe(STAGE_PADDING);
    expect(mark.hit(1).height).toBe(WINDOW_HEADER_HEIGHT);
  }
  // What stands beside it starts past its shapes.
  expect([least.end - left, most.end - left]).toEqual([51, 96]);
  // What hangs from it starts under the row, and under its shapes grown at
  // their largest: today's place at the least, lower at the most.
  expect([least.drop, most.drop]).toEqual([TITLE_ROW_HEIGHT + 6, 70]);
  // At the most, every shape and its glow still fits a phone's row, which is
  // the window's head there.
  expect(markLayout(MARK_SIZE.max, 1).extent.height).toBeLessThanOrEqual(TITLE_ROW_HEIGHT);
  expect(rowMark(12, MARK_SIZE.max, true).middle.y).toBe(TITLE_ROW_HEIGHT / 2);
});

/** Each platform's row in a window 1440 wide: a Mac's lights at the start,
 * the system's buttons at the end (Linux, Windows) or, as an overlay may say,
 * at the start. */
const PLATFORMS: Record<string, TitleRowRoom> = {
  mac: titleRowRoom(1440, { mac: true, zoom: 1, fullScreen: false }),
  linux: titleRowRoom(1440, { mac: false, area: { x: 0, width: 1326 } }),
  windows: titleRowRoom(1440, { mac: false, area: { x: 0, width: 1302 } }),
  buttonsFirst: titleRowRoom(1440, { mac: false, area: { x: 138, width: 1302 } }),
};

const FIVE: WindowId[] = ["quark:a", "quark:b", "quark:c", "quark:d", "quark:e"];
const viewOf = (
  layout: WindowLayout,
  count: number,
  room: TitleRowRoom,
  { width = 1440, zoom = false, size = MARK_SIZE.min as number } = {},
) => {
  const ids = FIVE.slice(0, count);
  const opened = started(ids.map((id) => quarkWindow(id.slice(6))));
  const area = zoom && ids[0] ? focusToggled(opened, ids[0]) : opened;
  const mark = rowMark(rowMarkLeft(room, false), size, false);
  return {
    mark,
    room,
    view: windowView({
      area,
      open: ids,
      minimized: [],
      layout,
      viewport: { width, height: 900 },
      compact: false,
      row: rowEnds(room, mark.end, width),
      workspaceShows: true,
      sizeOf: () => [600, 400],
      describe: (id) => ({ quark: id, title: id, view: null, params: null }),
    }),
  };
};

/** Every header in the title row starts past the mark and ends short of
 * the system's buttons; every other header keeps its own room. */
function expectClear({ mark, room, view }: ReturnType<typeof viewOf>) {
  const shown = view.frames
    .filter(({ onScreen }) => onScreen)
    .map((frame) => ({
      ...frame,
      header: headerInsets(
        frame.rect,
        rowWithChip(view.titleRow.bare, view.titleRow.chip.maxWidth),
      ),
    }));
  for (const { rect, header } of shown) {
    if (rect.y >= TITLE_ROW_HEIGHT) {
      expect(header).toBeUndefined();
      continue;
    }
    if (!header) throw new Error("A window in the title row keeps no room");
    const titleStart = rect.x + header.start;
    const controlsEnd = rect.x + rect.width - header.end;
    // Past the mark, which is past the lights; short of the buttons.
    if (rect.x < mark.end) expect(titleStart).toBeGreaterThan(mark.end);
    expect(titleStart).toBeGreaterThanOrEqual(room.left);
    expect(controlsEnd).toBeLessThanOrEqual(room.right);
  }
  return shown;
}

test("each arrangement uses one row for every header, only when all fit whole", () => {
  const decisions = new Set<boolean>();
  for (const room of Object.values(PLATFORMS))
    for (const layout of ["tiles", "columns", "threeColumns", "grid"] as const)
      for (const count of [1, 2, 3, 5]) {
        const result = viewOf(layout, count, room);
        const shown = expectClear(result);
        const { titleRow } = result.view;
        decisions.add(titleRow.headers);
        if (!titleRow.headers) {
          expect(shown.every(({ rect, header }) => rect.y >= TITLE_ROW_HEIGHT && !header)).toBe(
            true,
          );
          continue;
        }
        const top = shown.filter(({ rect }) => rect.y < TITLE_ROW_HEIGHT);
        expect(top.length).toBeGreaterThan(0);
        for (const { rect, header } of top) {
          expect(rect.y).toBe(STAGE_PADDING);
          expect(rect.width - (header?.start ?? 0) - (header?.end ?? 0)).toBeGreaterThanOrEqual(
            HEADER_ROOM_MIN,
          );
        }
      }
  expect(decisions).toEqual(new Set([true, false]));
});

test("a window between the row's ends keeps its header whole", () => {
  // Three columns: the middle one is clear of the mark and of the buttons.
  const { view } = viewOf("threeColumns", 3, PLATFORMS.linux ?? { left: 0, right: 1326 });
  const middle = view.frames.find(({ id }) => id === "quark:b");
  expect(
    middle &&
      headerInsets(middle.rect, rowWithChip(view.titleRow.bare, view.titleRow.chip.maxWidth)),
  ).toEqual({ start: 0, end: 0 });
});

test("a focused window's header is the title row, alone, floating or tiled", () => {
  for (const layout of ["tiles", "floating"] as const) {
    const { view } = viewOf(layout, 3, PLATFORMS.mac ?? { left: 76, right: 1440 }, {
      zoom: true,
    });
    const focused = view.frames.find(({ id }) => id === "quark:a");
    expect(focused?.rect.y).toBe(STAGE_PADDING);
    expect(
      focused &&
        headerInsets(focused.rect, rowWithChip(view.titleRow.bare, view.titleRow.chip.maxWidth))
          ?.start,
    ).toBeGreaterThan(0);
  }
});

test("floating, the windows keep below the title row, where no header sits under the mark", () => {
  for (const room of Object.values(PLATFORMS)) {
    const shown = expectClear(viewOf("floating", 5, room));
    for (const { rect, header } of shown) {
      expect(rect.y).toBeGreaterThanOrEqual(TITLE_ROW_HEIGHT);
      expect(header).toBeUndefined();
    }
  }
});

test("360 wide with a 114px system area leaves a clear strip above every header", () => {
  const room = titleRowRoom(360, { mac: false, area: { x: 0, width: 246 } });
  const result = viewOf("tiles", 2, room, { width: 360, size: MARK_SIZE.max });
  expect(result.view.titleRow.headers).toBe(false);
  const [only] = expectClear(result);
  expect(only?.rect.width).toBe(336);
  expect(only?.rect.y).toBe(TITLE_ROW_HEIGHT);
  expect(only?.header).toBeUndefined();
});

test("beside the largest mark, 1560px Mac Three columns budgets a long install at its sign; 1600px keeps headers in the row", () => {
  for (const width of [1560, 1600]) {
    const room = titleRowRoom(width, { mac: true, zoom: 1, fullScreen: false });
    const result = viewOf("threeColumns", 3, room, { width, size: MARK_SIZE.max });
    expect(result.view.titleRow.headers).toBe(true);
    expect(result.view.titleRow.chip).toEqual({ maxWidth: ROW_CHIP_SIGN, words: false });
    expectClear(result);
  }
});

test("the chip keeps words only when its budget holds their minimum", () => {
  const bare = { start: 100, end: 1440 };
  const decide = (room: number) =>
    fitTitleRow(true, [{ x: 12, y: 12, width: room + 88, height: 600 }], bare);
  expect(decide(HEADER_ROOM_MIN + ROW_CHIP_WORDS_MIN + 10 - 1).chip).toEqual({
    maxWidth: ROW_CHIP_SIGN,
    words: false,
  });
  expect(decide(HEADER_ROOM_MIN + ROW_CHIP_WORDS_MIN + 10).chip).toEqual({
    maxWidth: ROW_CHIP_WORDS_MIN,
    words: true,
  });
});

test("a header led by its own Close, Minimize and Focus keeps the row only with room for that group's margins too", () => {
  const bare = { start: 100, end: 1440 };
  // Past the mark, the chip's sign and the gap after it, a header at 12 keeps 130 px from its start.
  const fits = (room: number, buttonsFirst: boolean) =>
    fitTitleRow(true, [{ x: 12, y: 12, width: room + 130, height: 600 }], bare, buttonsFirst)
      .headers;
  const short = HEADER_ROOM_MIN + LEADING_BUTTONS_EXTRA - 1;
  expect([fits(short, false), fits(short, true)]).toEqual([true, false]);
  expect([fits(short + 1, false), fits(short + 1, true)]).toEqual([true, true]);
});

test("widening and narrowing use the same hypothetical layout at every threshold", () => {
  const widths = [360, 800, 960, 980, 1000, 1400, 1440, 1555, 1556, 1557, 1558, 1600, 1800];
  const answers = (order: number[]) =>
    new Map(
      order.map((width) => {
        const room = titleRowRoom(width, { mac: true, zoom: 1, fullScreen: false });
        const result = viewOf("threeColumns", 3, room, { width, size: MARK_SIZE.max });
        return [
          width,
          { fit: result.view.titleRow, rects: result.view.frames.map((frame) => frame.rect) },
        ];
      }),
    );
  const up = answers(widths);
  const down = answers([...widths].reverse());
  expect(up.get(1556)?.fit.headers).toBe(false);
  expect(up.get(1557)?.fit.headers).toBe(true);
  for (const width of widths) expect(up.get(width)).toEqual(down.get(width));
  expect(new Set([...up.values()].map((entry) => entry.fit.headers))).toEqual(
    new Set([true, false]),
  );
});

test("the row offers all spare room to a chip, without a display cap", () => {
  const fit = fitTitleRow(true, [{ x: 12, y: 12, width: 1416, height: 800 }], {
    start: 100,
    end: 1440,
  });
  expect(fit.chip.maxWidth).toBe(1034);
  expect(rowWithChip(fit.bare, 0)).toEqual(fit.bare);
});

test("the mark's updates dot keeps at least 4 px before Close or the title at every mark size without moving the header", () => {
  expect(LEADING_BUTTONS_EXTRA).toBe(10);
  const windowRect = { x: STAGE_PADDING, y: STAGE_PADDING, width: 1416, height: 876 };
  for (const size of [MARK_SIZE.min, DEFAULT_APPEARANCE.mark.size, MARK_SIZE.max]) {
    for (const [name, room] of [
      ["linux", PLATFORMS.linux],
      ["windows", PLATFORMS.windows],
      ["buttonsFirst", PLATFORMS.buttonsFirst],
      ["mac", PLATFORMS.mac],
    ] as const) {
      if (!room) throw new Error(`Missing platform fixture ${name}`);
      const mark = rowMark(rowMarkLeft(room, false), size, false);
      const canvasEnd = (mark.canvas.left ?? 0) + markLayout(size, 1).canvas.width;
      expect(mark.canvasEnd).toBe(canvasEnd);
      const bare = rowEnds(room, mark.end, 1440);
      const header = headerInsets(windowRect, bare);
      if (!header) throw new Error("Expected in-row header");
      // The dot sits `dotInset` inside the canvas's right edge: 10 px inside bare.start (= mark.end).
      const dotRight = mark.canvasEnd - mark.dotInset;
      expect(dotRight, `${name} size ${size}`).toBe(mark.end);
      // Header content starts at rect.x + 1px border + header.start (unchanged from 511772f54).
      const titleStart = windowRect.x + 1 + header.start;
      expect(titleStart, `${name} size ${size} title`).toBe(bare.start + 1);
      // Off a Mac Close leads the header with margin-left: -6px; on a Mac the title (or sidebar at -6px) follows.
      const nextLeft = name === "mac" ? titleStart : titleStart - 6;
      expect(nextLeft - dotRight, `${name} size ${size} gap`).toBeGreaterThanOrEqual(4);
    }
  }
});
