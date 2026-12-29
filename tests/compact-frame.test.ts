import { expect, test } from "vitest";
import {
  focusToggled,
  minied,
  minimizedWindow,
  started,
  type WindowId,
} from "../src/renderer/window-area.ts";
import { fullHeight, isCompact } from "../src/renderer/window-layout.ts";
import { windowView } from "../src/renderer/window-view.ts";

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
