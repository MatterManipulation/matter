import { expect, test } from "vitest";
import {
  closed,
  minied,
  moved,
  placed,
  started,
  type WindowArea,
  type WindowId,
} from "../src/renderer/window-area.ts";
import { WINDOW_BAND, windowBands } from "../src/renderer/window-bands.ts";
import { nameAt, namedWindow, titleText, windowTitle } from "../src/renderer/window-places.ts";
import { MINI_WINDOW, windowView } from "../src/renderer/window-view.ts";

const both: WindowId[] = ["settings", "conversation"];
const viewOf = ({
  minimized = [] as WindowId[],
  workspaceShows = true,
  layout = "tiles" as "tiles" | "floating",
} = {}) =>
  windowView({
    area: started(["settings", "conversation"]),
    open: both,
    minimized,
    layout,
    viewport: { width: 1600, height: 1000 },
    compact: false,
    row: { start: 0, end: 1600 },
    workspaceShows,
    sizeOf: () => [600, 400],
    describe: (id) => ({ quark: null, title: id, view: null, params: null }),
  });

test("each open window is on screen unless it is minimized or waits under the first open", () => {
  expect(viewOf().windows.map(({ id, onScreen, focused }) => [id, onScreen, focused])).toEqual([
    ["settings", true, false],
    ["conversation", true, true],
  ]);
  // Floating, a minimized window keeps its place, and still isn't on screen.
  for (const layout of ["tiles", "floating"] as const)
    expect(
      viewOf({ minimized: ["settings"], layout }).windows.find(({ id }) => id === "settings"),
    ).toMatchObject({ onScreen: false, minimized: true });
  expect(viewOf({ workspaceShows: false }).windows.some(({ onScreen }) => onScreen)).toBe(false);
});

test("agents read each window where the shell draws it", () => {
  const shown = viewOf();
  expect(shown.windows.map(({ id }) => id)).toEqual(shown.frames.map(({ id }) => id));
  // Two tiled windows share the area side by side: neither is the whole of it.
  expect(shown.windows.map(({ placement }) => placement)).not.toContain("maximized");
  expect(new Set(shown.frames.map(({ rect }) => rect.x)).size).toBe(2);
});

test("a window is in sight unless a window in front of it overlaps it", () => {
  const sight = (layout: "tiles" | "floating") =>
    viewOf({ layout }).frames.map(({ id, inSight }) => [id, inSight]);
  // Floating, both open where they first go, one over the other: the person's in front.
  expect(sight("floating")).toEqual([
    ["settings", false],
    ["conversation", true],
  ]);
  // Tiled side by side, both are seen.
  expect(sight("tiles")).toEqual([
    ["settings", true],
    ["conversation", true],
  ]);
});

const three = ["settings", "conversation", "marketplace"] as const;
const withArea = (area: WindowArea, layout: "tiles" | "floating" = "tiles") =>
  windowView({
    area,
    open: three,
    minimized: [],
    layout,
    viewport: { width: 1600, height: 1000 },
    compact: false,
    row: { start: 0, end: 1600 },
    workspaceShows: true,
    sizeOf: () => [600, 400],
    describe: (id) => ({ quark: null, title: id, view: null, params: null }),
  });

test("the small window floats over every other in the area's corner, out of the layout, in every layout", () => {
  const area = minied(started(three), "settings");
  for (const layout of ["tiles", "floating"] as const) {
    const view = withArea(
      placed(area, "conversation", "maximized", {
        bounds: { x: 0, y: 40, width: 1600, height: 960 },
        shown: three,
      }),
      layout,
    );
    const small = view.frames.find(({ id }) => id === "settings");
    expect(small?.rect).toEqual({
      x: 1600 - MINI_WINDOW.width - MINI_WINDOW.gap,
      y: 1000 - MINI_WINDOW.height - MINI_WINDOW.gap,
      width: MINI_WINDOW.width,
      height: MINI_WINDOW.height,
    });
    expect(small?.tile).toBeUndefined();
    expect(small?.inSight).toBe(true);
    expect(view.windows.find(({ id }) => id === "settings")?.placement).toBe("mini");
    // Even over the window in Focus, it stacks on top.
    const bands = windowBands(view.frames, "conversation", view.mini);
    const band = (id: WindowId) => bands.find((each) => each.id === id)?.band ?? 0;
    expect(band("settings")).toBeGreaterThan(band("conversation"));
  }
  // The others share the layout without it.
  const tiled = withArea(area);
  const tiles = new Set(tiled.frames.filter(({ tile }) => tile).map(({ id }) => id));
  expect(tiles).toEqual(new Set(["conversation", "marketplace"]));
  // Alone beside it, a window has the whole area: the small one takes no pane.
  const alone = windowView({
    area: minied(started(["settings", "conversation"]), "settings"),
    open: ["settings", "conversation"],
    minimized: [],
    layout: "tiles",
    viewport: { width: 1600, height: 1000 },
    compact: false,
    row: { start: 0, end: 1600 },
    workspaceShows: true,
    sizeOf: () => [600, 400],
    describe: (id) => ({ quark: null, title: id, view: null, params: null }),
  });
  expect(alone.windows.find(({ id }) => id === "conversation")?.placement).toBe("maximized");
});

test("one small window at a time: another taking it gives the first back, as any other placement or its close does", () => {
  const bounds = { x: 0, y: 40, width: 1600, height: 960 };
  const first = minied(started(three), "settings");
  // Moved, it keeps its place apart from the window's own.
  const dragged = moved(first, "settings", { x: 100, y: 120, width: 400, height: 260 });
  expect(dragged.mini).toEqual({
    id: "settings",
    rect: { x: 100, y: 120, width: 400, height: 260 },
  });
  expect(dragged.geometry.settings).toBeUndefined();
  expect(minied(dragged, "conversation").mini).toEqual({ id: "conversation" });
  expect(placed(dragged, "settings", "left", { bounds, shown: three }).mini).toBeNull();
  expect(closed(dragged, "settings", { shown: three }).mini).toBeNull();
  // The window in Focus made small leaves Focus.
  const zoomed = placed(started(three), "settings", "maximized", { bounds, shown: three });
  expect(minied(zoomed, "settings")).toMatchObject({ zoomed: null, mini: { id: "settings" } });
});

test("first Floating placements keep the stage margin; moved rectangles keep their chosen edges", () => {
  const viewport = { width: 1440, height: 900 };
  const area = started(["conversation", "marketplace", "settings"]);
  const draw = (area: WindowArea) =>
    windowView({
      area,
      open: area.open,
      minimized: [],
      layout: "floating",
      viewport,
      compact: false,
      row: { start: 100, end: 1326 },
      workspaceShows: true,
      sizeOf: () => [1180, 820],
      describe: (id) => ({ quark: null, title: id, view: null, params: null }),
    });
  const first = draw(area).frames.find((frame) => frame.id === "settings")?.rect;
  expect(first).toEqual({ x: 248, y: 68, width: 1180, height: 820 });
  expect(first && first.x + first.width).toBe(1428);
  expect(first && first.y + first.height).toBe(888);
  const chosen = { x: 260, y: 80, width: 1180, height: 820 };
  expect(
    draw(moved(area, "settings", chosen)).frames.find((frame) => frame.id === "settings")?.rect,
  ).toEqual(chosen);
});

const bands = (ids: string[], active: string | null, away: string[] = []) =>
  windowBands(
    ids.map((id) => ({ id, onScreen: !away.includes(id) })),
    active,
  ).map(({ id, band }) => [id, band]);

test("windows stack in the order they are drawn, the one the person is in on top, each in a band of its own", () => {
  expect(bands(["a", "b", "c"], "b")).toEqual([
    ["a", 100],
    ["b", 106],
    ["c", 103],
  ]);
  expect(bands(["a", "b"], null)).toEqual([
    ["a", 100],
    ["b", 103],
  ]);
  // A window's page and what it draws over it stay under the next window.
  expect(100 + WINDOW_BAND.page).toBeLessThan(100 + WINDOW_BAND.over);
  expect(100 + WINDOW_BAND.over).toBeLessThan(103);
});

test("a window not on screen takes no band from those that are", () => {
  expect(bands(["a", "b", "c", "d"], "d", ["a", "c"])).toEqual([
    ["a", 100],
    ["b", 100],
    ["c", 100],
    ["d", 103],
  ]);
});

test("a window's title says its quark, then the place the quark named, unless that says nothing more", () => {
  expect(titleText(windowTitle("Terminal", "Home 2"))).toBe("Terminal · Home 2");
  expect(windowTitle("Browser", "Gmail")).toEqual({ quark: "Browser", place: "Gmail" });
  // A place named as the quark is, or not named, is the quark alone.
  expect(titleText(windowTitle("Projects", "Projects"))).toBe("Projects");
  expect(titleText(windowTitle("Projects", undefined))).toBe("Projects");
  expect(titleText(windowTitle("Projects", "   "))).toBe("Projects");
});

test("a title says each thing once: a part of the place that repeats the quark or an earlier part goes", () => {
  expect(titleText(windowTitle("Browser", "example.com · Example.com · Example Domain"))).toBe(
    "Browser · example.com · Example Domain",
  );
  expect(titleText(windowTitle("Code", "matter · matter"))).toBe("Code · matter");
  expect(titleText(windowTitle("Code", "Code · matter"))).toBe("Code · matter");
});

test("a published title keeps its whole name for layout to fit, including past 80 characters", () => {
  const place =
    "developer.mozilla.org · CSS container queries and containment for responsive layouts | MDN 🪐";
  const at = { view: "page", params: { id: "container-queries" } },
    ui = {};
  const names = namedWindow({}, "quark:browser", place, at, ui);
  expect(nameAt(names, "quark:browser", at, ui)).toBe(place);
  expect(titleText(windowTitle("Browser", nameAt(names, "quark:browser", at, ui)))).toBe(
    `Browser · ${place}`,
  );
  // A page's title is bounded all the same, by characters, never through one.
  const endless = namedWindow({}, "quark:browser", "🪐".repeat(400), at, ui);
  expect(nameAt(endless, "quark:browser", at, ui)).toBe("🪐".repeat(256));
});
