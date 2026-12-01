import { expect, test } from "vitest";
import {
  MENU_MARGIN,
  placeAt,
  placeMenu,
  placeSubmenu,
  SUBMENU_OVERLAP,
  towardSubmenu,
} from "../src/ui/menu-placement.ts";

const rect = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});
/** A window 800 by 600 at the screen's corner. */
const WINDOW = rect(0, 0, 800, 600);

test("a menu that fits on its own side stays there, as tall and as wide as it is", () => {
  // The box near the window's foot, its menu above it.
  const anchor = rect(20, 500, 200, 40);
  const menu = rect(20, 190, 300, 300);
  expect(placeMenu({ anchor, menu, bounds: WINDOW })).toEqual({
    side: "above",
    flipped: false,
    maxHeight: 300,
    // No wider than its CSS laid it out: a wider limit would unwrap its
    // lines after it was measured, and run it past the window's side.
    maxWidth: 300,
    shift: 0,
  });
});

test("a menu above a box near the window's top opens below it, where there is room", () => {
  // Code's start page: the box at the top, its menu laid out above, off the window.
  const anchor = rect(20, 60, 200, 40);
  const menu = rect(20, -250, 300, 300);
  const placed = placeMenu({ anchor, menu, bounds: WINDOW });
  expect(placed).toMatchObject({ side: "below", flipped: true, maxHeight: 300 });
});

test("a menu below a field near the window's foot opens above it", () => {
  const anchor = rect(400, 540, 200, 30);
  const menu = rect(400, 574, 200, 160);
  expect(placeMenu({ anchor, menu, bounds: WINDOW })).toMatchObject({
    side: "above",
    flipped: true,
    maxHeight: 160,
  });
});

test("in a short window it takes the side with more room, and scrolls within it", () => {
  const short = rect(0, 0, 360, 240);
  const anchor = rect(16, 150, 200, 40);
  const menu = rect(16, -160, 300, 300);
  // Room above: 150 - 10 (its gap) - 8 = 132; below: 240 - 8 - 190 - 10 = 32.
  expect(placeMenu({ anchor, menu, bounds: short })).toMatchObject({
    side: "above",
    flipped: false,
    maxHeight: 132,
  });
});

test("a menu running past the window's side moves back inside, and one wider than the window fits it", () => {
  const narrow = rect(0, 0, 360, 640);
  const anchor = rect(200, 300, 100, 30);
  const wide = rect(200, 334, 300, 100);
  expect(placeMenu({ anchor, menu: wide, bounds: narrow }).shift).toBe(360 - MENU_MARGIN - 500);
  const wider = rect(200, 334, 680, 100);
  expect(placeMenu({ anchor, menu: wider, bounds: narrow })).toMatchObject({
    shift: MENU_MARGIN - 200,
    maxWidth: 360 - 2 * MENU_MARGIN,
  });
});

test("a menu of a height between two pixels keeps all of it, so it doesn't scroll by one", () => {
  const anchor = rect(20, 500, 200, 40);
  const menu = rect(20, 296.5, 300, 193.5);
  expect(placeMenu({ anchor, menu, bounds: WINDOW }).maxHeight).toBe(194);
});

const MENU = { width: 220, height: 200 };

test("a menu opened at the pointer starts there while it fits", () => {
  expect(placeAt({ point: { x: 100, y: 100 }, menu: MENU, bounds: WINDOW })).toEqual({
    left: 100,
    top: 100,
    maxHeight: 200,
    maxWidth: 220,
    above: false,
  });
});

test("at the window's right and bottom edges it ends at the pointer instead", () => {
  const placed = placeAt({ point: { x: 700, y: 550 }, menu: MENU, bounds: WINDOW });
  expect(placed).toMatchObject({ left: 480, top: 350, above: true });
});

test("where neither side of the pointer has room it keeps inside the window, scrolling", () => {
  const short = rect(0, 0, 300, 150);
  const placed = placeAt({ point: { x: 150, y: 75 }, menu: MENU, bounds: short });
  expect(placed.maxHeight).toBe(150 - 2 * MENU_MARGIN);
  expect(placed.top).toBe(MENU_MARGIN);
  expect(placed.left + placed.maxWidth).toBeLessThanOrEqual(300 - MENU_MARGIN);
});

test("a submenu opens beside its row, its first row level with it", () => {
  const parent = rect(100, 100, 200, 160);
  const row = rect(105, 133, 190, 28);
  const placed = placeSubmenu({ parent, row, inset: 5, menu: MENU, bounds: WINDOW });
  expect(placed).toMatchObject({ left: 300 - SUBMENU_OVERLAP, top: 128, before: false });
});

test("a submenu with no room after its menu opens before it, and moves up to stay inside", () => {
  const parent = rect(560, 400, 200, 180);
  const row = rect(565, 540, 190, 28);
  const placed = placeSubmenu({ parent, row, inset: 5, menu: MENU, bounds: WINDOW });
  expect(placed.before).toBe(true);
  expect(placed.left).toBe(560 + SUBMENU_OVERLAP - MENU.width);
  expect(placed.top + placed.maxHeight).toBe(600 - MENU_MARGIN);
});

test("a pointer moving toward an open submenu heads for it; down the menu it doesn't", () => {
  const submenu = rect(300, 120, 200, 120);
  // From a row's middle, down and right toward the submenu.
  expect(towardSubmenu({ x: 200, y: 140 }, { x: 212, y: 150 }, submenu)).toBe(true);
  // Straight down the menu.
  expect(towardSubmenu({ x: 200, y: 140 }, { x: 200, y: 160 }, submenu)).toBe(false);
  // Back, away from it.
  expect(towardSubmenu({ x: 200, y: 140 }, { x: 190, y: 150 }, submenu)).toBe(false);
  // A submenu on the left.
  const before = rect(0, 120, 100, 120);
  expect(towardSubmenu({ x: 150, y: 140 }, { x: 140, y: 150 }, before)).toBe(true);
});
