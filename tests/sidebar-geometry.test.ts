import { expect, test } from "vitest";
import { isEndNarrow, isNarrow, sidebarGeometry } from "../src/ui/sidebar-geometry.ts";

/** The main area's width beside what the geometry gives the two sides. */
const mainOf = (
  room: number,
  fitted: ReturnType<typeof sidebarGeometry>,
  sidebar: { collapsed: boolean; railWidth: number },
) => {
  const start = fitted.startOverlay
    ? 0
    : sidebar.collapsed
      ? sidebar.railWidth
      : fitted.sidebarWidth;
  return room - start - (fitted.overlay ? 0 : fitted.endPanelWidth);
};

/** The geometry as `SidebarLayout` asks it: a sidebar the person keeps open
 * (230 wide) and an end panel (400), where a window too narrow for the three
 * shows the sidebar behind its toggle, shut. */
const laidOut = (room: number, drawerOpen = false) => {
  const narrow = isNarrow(room, true);
  const sidebar = { width: 230, collapsed: narrow && !drawerOpen, railWidth: 0 };
  const fitted = sidebarGeometry({ room, sidebar, endPanel: { width: 400, collapsed: false } });
  return { narrow, fitted, main: mainOf(room, fitted, sidebar) };
};

test("no column is drawn narrower than it reads: a sidebar 140, the main area 360, an end panel 320", () => {
  for (const room of [820, 900, 1000, 1200, 1600]) {
    const sidebar = { width: 600, collapsed: false, railWidth: 0 };
    const fitted = sidebarGeometry({ room, sidebar, endPanel: { width: 600, collapsed: false } });
    expect(fitted.overlay).toBe(false);
    expect(fitted.startOverlay).toBe(false);
    expect(mainOf(room, fitted, sidebar)).toBeGreaterThanOrEqual(360);
    expect(fitted.sidebarWidth).toBeGreaterThanOrEqual(140);
    expect(fitted.endPanelWidth).toBeGreaterThanOrEqual(320);
  }
});

test("the steps: three columns, then the sidebar behind its toggle, then one of the two at a time", () => {
  // All three at their least from 820.
  expect(laidOut(1200)).toMatchObject({ narrow: false, main: 570 });
  expect(laidOut(1200).fitted).toMatchObject({ sidebarWidth: 230, endPanelWidth: 400 });
  expect(laidOut(900).fitted).toMatchObject({ sidebarWidth: 220, endPanelWidth: 320 });
  expect(laidOut(900).main).toBe(360);
  expect(laidOut(820).fitted).toMatchObject({ sidebarWidth: 140, endPanelWidth: 320 });
  // Below, the sidebar is behind its toggle and the main area and the panel share the room.
  expect(laidOut(819)).toMatchObject({ narrow: true, main: 419 });
  expect(laidOut(819).fitted).toMatchObject({ overlay: false, endPanelWidth: 400 });
  expect(laidOut(700).fitted).toMatchObject({ overlay: false, endPanelWidth: 340 });
  expect(laidOut(700).main).toBe(360);
  expect(laidOut(680).fitted).toMatchObject({ overlay: false, endPanelWidth: 320 });
  // Below 680, one at a time: the panel lies over the whole main area until it is put away,
  // where a strip of what it covers, cut and out of reach, would read as neither.
  expect(laidOut(679).fitted.overlay).toBe(true);
  expect(laidOut(590).fitted).toMatchObject({ overlay: true, endPanelWidth: 590 });
  expect(laidOut(360).fitted).toMatchObject({ overlay: true, endPanelWidth: 360 });
});

test("a sidebar opened where the three don't fit lies over the content, and the end panel stays as it was", () => {
  for (const room of [819, 700, 680]) {
    const shut = laidOut(room);
    const open = laidOut(room, true);
    expect(open.fitted.startOverlay).toBe(true);
    expect(open.fitted.sidebarWidth).toBe(230);
    expect(open.fitted.overlay).toBe(shut.fitted.overlay);
    expect(open.fitted.endPanelWidth).toBe(shut.fitted.endPanelWidth);
  }
});

test("the person's sidebar and its width come back as the window grows again", () => {
  const sidebar = { width: 230, collapsed: false, railWidth: 0 };
  const endPanel = { width: 400, collapsed: false };
  const before = sidebarGeometry({ room: 1200, sidebar, endPanel });
  // Shrunk to 590, the window draws it behind its toggle without changing what the person chose.
  expect(isNarrow(590, true)).toBe(true);
  sidebarGeometry({ room: 590, sidebar: { ...sidebar, collapsed: true }, endPanel });
  expect(sidebar).toEqual({ width: 230, collapsed: false, railWidth: 0 });
  expect(isNarrow(1200, true)).toBe(false);
  expect(sidebarGeometry({ room: 1200, sidebar, endPanel })).toEqual(before);
});

test("without an end panel shown, the sidebar goes behind its toggle only where it and the main area's least don't fit", () => {
  expect(isNarrow(499, false)).toBe(true);
  expect(isNarrow(500, false)).toBe(false);
  // A panel put away gives its room back to the two.
  expect(isNarrow(590, false)).toBe(false);
  const fitted = sidebarGeometry({
    room: 600,
    sidebar: { width: 400, collapsed: false, railWidth: 0 },
    endPanel: { width: 300, collapsed: true },
  });
  expect(fitted.sidebarWidth).toBe(240);
});

test("a collapsed sidebar or its rail leaves its actual room for the end panel", () => {
  for (const railWidth of [0, 40]) {
    const fitted = sidebarGeometry({
      room: 760,
      sidebar: { width: 180, collapsed: true, railWidth },
      endPanel: { width: 400, collapsed: false },
    });
    expect(fitted.overlay).toBe(false);
    expect(760 - railWidth - fitted.endPanelWidth).toBe(360);
  }
});

test("an open sidebar too wide to sit beside the main area's least lies over it, and the main area keeps the room", () => {
  const narrow = sidebarGeometry({
    room: 499,
    sidebar: { width: 190, collapsed: false, railWidth: 0 },
  });
  expect(narrow.startOverlay).toBe(true);
  expect(narrow.sidebarWidth).toBe(190);
  // Wide enough for both, it sits beside it; put away, nothing lies over anything.
  const wide = sidebarGeometry({
    room: 500,
    sidebar: { width: 190, collapsed: false, railWidth: 0 },
  });
  expect(wide.startOverlay).toBe(false);
  expect(500 - wide.sidebarWidth).toBeGreaterThanOrEqual(360);
  const away = sidebarGeometry({
    room: 499,
    sidebar: { width: 190, collapsed: true, railWidth: 0 },
  });
  expect(away.startOverlay).toBe(false);
});

test("a sidebar lying over the main area leaves the end panel the rest, so neither covers the other", () => {
  const both = sidebarGeometry({
    room: 334,
    sidebar: { width: 180, collapsed: false, railWidth: 0 },
    endPanel: { width: 280, collapsed: false },
  });
  expect(both.startOverlay).toBe(true);
  expect(both.overlay).toBe(true);
  expect(both.sidebarWidth + both.endPanelWidth).toBeLessThanOrEqual(334);
});

test("an end panel that is a drawer takes no room beside the main area: the sidebar keeps its place, and the panel opened covers the main area alone", () => {
  expect(isEndNarrow(679)).toBe(true);
  expect(isEndNarrow(680)).toBe(false);
  const sidebar = { width: 230, collapsed: false, railWidth: 0 };
  const shut = sidebarGeometry({
    room: 590,
    sidebar,
    endPanel: { width: 520, collapsed: true, drawer: true },
  });
  expect(shut).toMatchObject({ startOverlay: false, sidebarWidth: 230 });
  const open = sidebarGeometry({
    room: 590,
    sidebar,
    endPanel: { width: 520, collapsed: false, drawer: true },
  });
  expect(open).toMatchObject({ startOverlay: false, sidebarWidth: 230, overlay: true });
  expect(open.endPanelWidth).toBe(360);
});

test("on a compact page a sidebar that lies over the page fills it, shut or open, and the end panel under it keeps its whole width", () => {
  for (const room of [320, 360, 412]) {
    for (const collapsed of [true, false]) {
      const fitted = sidebarGeometry({
        room,
        fills: true,
        sidebar: { width: 230, collapsed, railWidth: 0 },
        endPanel: { width: 400, collapsed: false, drawer: true },
      });
      expect(fitted.startOverlay).toBe(!collapsed);
      // Its rows are laid out as they show: nothing rewraps as it opens.
      expect(fitted.sidebarWidth).toBe(room);
      expect(fitted.endPanelWidth).toBe(room);
    }
  }
  // With room for both, it sits beside the page as on any page.
  const beside = sidebarGeometry({
    room: 780,
    fills: true,
    sidebar: { width: 230, collapsed: false, railWidth: 0 },
  });
  expect(beside).toMatchObject({ startOverlay: false, sidebarWidth: 230 });
});
