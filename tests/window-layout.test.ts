import { describe, expect, it } from "vitest";
import {
  DEFAULT_WINDOW_RATIOS,
  paneAt,
  paneToward,
  placeWindows,
  swapped,
  type WindowLayout,
} from "../src/renderer/window-layout.ts";
import { fitFloatingWindow, MIN_FLOATING_WINDOW_WIDTH } from "../src/renderer/window-styles.ts";

const viewport = { width: 1440, height: 960, topInset: 40 };

function place(ordered: string[], layout: WindowLayout) {
  return placeWindows({
    ordered,
    recent: ordered,
    activeId: ordered.at(-1) ?? null,
    zoomedId: null,
    layout,
    ratios: DEFAULT_WINDOW_RATIOS,
    viewport,
    compact: false,
  });
}

describe("Matter window placement", () => {
  it("uses two full-height columns when Three columns has only two windows", () => {
    const result = place(["board", "settings"], "threeColumns");
    expect(result.tiles.board?.rect.height).toBe(result.bounds.height);
    expect(result.tiles.settings?.rect.height).toBe(result.bounds.height);
    const settings = result.tiles.settings;
    expect(settings).toBeDefined();
    if (!settings) throw new Error("settings tile missing");
    expect(settings.rect.x + settings.rect.width).toBe(result.bounds.x + result.bounds.width);
  });

  it("uses a full-height right pane when Four panes has three windows", () => {
    const result = place(["board", "settings", "docs"], "grid");
    expect(result.tiles.docs?.rect.height).toBe(result.bounds.height);
    expect(result.tiles.board?.rect.height).toBeLessThan(result.bounds.height);
    expect(result.tiles.settings?.rect.height).toBeLessThan(result.bounds.height);
  });

  it("groups overflow windows as tabs in the final Main plus stack pane", () => {
    const result = place(["one", "two", "three", "four", "five"], "tiles");
    const last = Object.values(result.tiles).find((tile) => tile?.tabs.includes("five"));
    expect(last?.tabs).toEqual(["three", "four", "five"]);
    expect(Object.values(result.tiles).filter(Boolean)).toHaveLength(3);
  });
  it("tiles fill the window below the title row, above the bottom bar only while it shows", () => {
    const open = place(["board", "settings"], "tiles");
    expect(open.bounds).toMatchObject({ y: 40, height: 960 - 40 - 12 });
    const withBar = placeWindows({
      ordered: ["board"],
      recent: ["board"],
      activeId: "board",
      zoomedId: null,
      layout: "tiles",
      ratios: DEFAULT_WINDOW_RATIOS,
      viewport: { ...viewport, bottomInset: 24 },
      compact: false,
    });
    expect(withBar.bounds.height).toBe(960 - 40 - 24 - 12);
  });

  it("keeps a floating window out of the title row", () => {
    const rect = fitFloatingWindow({ x: -50, y: 0, width: 600, height: 400 }, viewport);
    expect(rect).toMatchObject({ x: 0, y: 40, width: 600, height: 400 });
  });
});

describe("moving tiled windows", () => {
  it("two windows trade places in the order, the rest staying put", () => {
    expect(swapped(["a", "b", "c", "d"], "a", "c")).toEqual(["c", "b", "a", "d"]);
  });

  it("finds the pane under the pointer, never the dragged window's own", () => {
    const grid = place(["a", "b", "c", "d"], "grid");
    const at = (id: string) => {
      const rect = grid.tiles[id]?.rect;
      if (!rect) throw new Error(`${id} isn't placed`);
      return [rect.x + rect.width / 2, rect.y + rect.height / 2] as const;
    };
    expect(paneAt(grid, ...at("d"), "a")).toBe("d");
    expect(paneAt(grid, ...at("a"), "a")).toBeNull();
    expect(paneAt(grid, 1, 1, "a")).toBeNull();
  });

  it("finds the nearest pane in a direction, and none past the edge", () => {
    // a b / c d: a's right is b and below it is c.
    const grid = place(["a", "c", "b", "d"], "grid");
    expect(paneToward(grid, "a", "right")).toBe("b");
    expect(paneToward(grid, "a", "down")).toBe("c");
    expect(paneToward(grid, "a", "left")).toBeNull();
    expect(paneToward(grid, "a", "up")).toBeNull();
  });
});

describe("Matter window placement in a narrow area", () => {
  /** Windows placed in a stage `width` wide. */
  const narrow = (
    ordered: string[],
    layout: WindowLayout,
    width: number,
    ratios = DEFAULT_WINDOW_RATIOS,
    recent = ordered,
  ) =>
    placeWindows({
      ordered,
      recent,
      activeId: ordered.at(-1) ?? null,
      zoomedId: null,
      layout,
      ratios,
      viewport: { width, height: 800, topInset: 40 },
      compact: false,
    });

  it("puts every window in one pane, as tabs, where two panes would each fall under the least width", () => {
    const result = narrow(["board", "settings", "docs"], "columns", 360);
    const tiles = Object.values(result.tiles);
    expect(tiles).toHaveLength(1);
    expect(tiles[0]?.tabs).toEqual(["board", "settings", "docs"]);
    expect(result.dividers).toEqual([]);
  });

  it("holds a divider where both panes keep the least width, whatever ratio was saved", () => {
    const result = narrow(["board", "settings"], "columns", 760, {
      ...DEFAULT_WINDOW_RATIOS,
      columns: 0.05,
    });
    expect(result.tiles.board?.rect.width).toBeGreaterThanOrEqual(MIN_FLOATING_WINDOW_WIDTH);
    expect(result.tiles.settings?.rect.width).toBeGreaterThanOrEqual(MIN_FLOATING_WINDOW_WIDTH);
  });

  it("keeps three columns' dividers in order, each column at least the least width, though their saved ratios cross", () => {
    const result = narrow(["board", "settings", "docs"], "threeColumns", 1100, {
      ...DEFAULT_WINDOW_RATIOS,
      threeColumnsLeft: 0.6,
      threeColumnsRight: 0.3,
    });
    const columns = ["board", "settings", "docs"].map((id) => result.tiles[id]?.rect);
    for (const column of columns)
      expect(column?.width ?? 0).toBeGreaterThanOrEqual(MIN_FLOATING_WINDOW_WIDTH);
    expect((columns[0]?.x ?? 0) < (columns[1]?.x ?? 0)).toBe(true);
    expect((columns[1]?.x ?? 0) < (columns[2]?.x ?? 0)).toBe(true);
  });

  it("shows, in the pane that holds the rest as tabs, the one used last", () => {
    const result = narrow(["board", "settings", "docs"], "columns", 760, DEFAULT_WINDOW_RATIOS, [
      "settings",
      "docs",
      "board",
    ]);
    // Board takes the first pane; the second holds settings and docs, docs used last.
    expect(result.tiles.docs?.tabs).toEqual(["settings", "docs"]);
    expect(result.tiles.settings).toBeUndefined();
  });
});
