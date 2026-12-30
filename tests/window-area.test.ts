import { expect, test } from "vitest";
import { restoredArea, saveArea, savedArea } from "../src/home/window-area.ts";
import {
  awayToggled,
  closed,
  divided,
  EMPTY_AREA,
  focusToggled,
  freshWindow,
  locationIn,
  minimizedWindow,
  moved,
  navigated,
  opened,
  pageOf,
  placed,
  quarkWindowId,
  raised,
  rearranged,
  sentAway,
  started,
  type WindowArea,
  withEndPanel,
  withEndPanelWidth,
  withoutQuarkWindows,
  withPage,
  withSidebar,
  withSidebarWidth,
} from "../src/renderer/window-area.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { storage as mapStorage } from "./map-storage.ts";
import { HERE, quarkWindow, reached } from "./window-fixture.ts";

const AREA_KEY = "matter:ui:window-area:v1";
const PAGES_KEY = "matter:ui:window-pages:v1";

const bounds = { x: 0, y: 40, width: 1000, height: 600 };
const one = (quarkId: string) => quarkWindow(quarkId);
const area = (): WindowArea => opened(opened(started([one("a"), one("b")]), one("c")), one("d"));

test("the window shown next is the last opened that is shown and not minimized", () => {
  // d's quark is gone for now and c is minimized: closing a hands over to b.
  const shown = ["quark:a", "quark:b", "quark:c"] as const;
  const before = { ...minimizedWindow(area(), "quark:c", shown), active: "quark:a" as const };
  expect(closed(before, "quark:a", { shown }).active).toBe("quark:b");
  // A floating area out of Focus has no active window after one closes.
  expect(closed(rearranged(before, "floating"), "quark:a", { shown }).active).toBeNull();
  // A focused window closing ends Focus; the next is active.
  const focused = focusToggled(before, "quark:a");
  expect(closed({ ...focused, arrangement: "floating" }, "quark:a", { shown })).toMatchObject({
    active: "quark:b",
    zoomed: null,
  });
  // So does minimizing it: Focus is that one window's.
  expect(minimizedWindow(focused, "quark:a", shown)).toMatchObject({
    active: "quark:b",
    zoomed: null,
  });
});

test("an agent's placement takes a tiling slot or half the floating area, and leaves Focus", () => {
  const shown = ["quark:a", "quark:b", "quark:c", "quark:d"] as const;
  const focused = focusToggled(area(), "quark:b");
  const left = placed(focused, "quark:c", "left", { bounds, shown });
  expect(left).toMatchObject({ zoomed: null, order: ["quark:c", "quark:a", "quark:b", "quark:d"] });
  const right = placed(left, "quark:c", "right", { bounds, shown });
  expect(right.order).toEqual(["quark:a", "quark:b", "quark:d", "quark:c"]);
  const half = placed(rearranged(area(), "floating"), "quark:a", "right", { bounds, shown });
  expect(half.geometry["quark:a"]).toEqual({ x: 504, y: 40, width: 496, height: 600 });
  expect(
    placed(rearranged(area(), "floating"), "quark:a", "maximized", { bounds, shown }).zoomed,
  ).toBe("quark:a");
});

test("a quark's window is known by how it was opened, never by reading its id", () => {
  const first = opened(area(), freshWindow(area(), "e", HERE));
  // The first is open, so the next is its second, and says so.
  const next = freshWindow(first, "e", HERE);
  expect(next).toEqual({ quarkId: "e", number: 2, computer: HERE });
  const two = opened(first, next);
  expect(two.quarks["quark:e#2"]).toEqual({ quarkId: "e", number: 2 });
  expect(two.computers["quark:e#2"]).toBe(HERE);
  // Closed, it is no one's, and the quark's other windows stay its own.
  const after = closed(two, "quark:e#2", { shown: two.open });
  expect(after.quarks["quark:e#2"]).toBeUndefined();
  expect(after.quarks["quark:e"]).toEqual({ quarkId: "e", number: 1 });
});

test("a window's sidebar put away stays away until brought back", () => {
  const away = withSidebar(withSidebar(area(), "settings", true), "settings", true);
  expect(away.collapsed).toEqual(["settings"]);
  expect(withSidebar(away, "settings", false).collapsed).toEqual([]);
});

test("a window's sidebar keeps the width the person dragged it to, until reset", () => {
  const wide = withSidebarWidth(withSidebarWidth(area(), "settings", 300), "settings", 320);
  expect(wide.sidebarWidths).toEqual({ settings: 320 });
  expect(withSidebarWidth(wide, "settings", undefined).sidebarWidths).toEqual({});
});

test("a window opens at its list or where asked, is raised as it was, and closed keeps no page", () => {
  const list = opened(area(), one("e"));
  expect(list.pages["quark:e"]).toBe("list");
  const item = opened(list, one("e"), "item");
  expect(item.pages["quark:e"]).toBe("item");
  const back = raised(raised(item, "quark:a"), "quark:e");
  expect(back.pages).toEqual(item.pages);
  expect(awayToggled(awayToggled(item, item.open), item.open).pages).toEqual(item.pages);
  expect(closed(item, "quark:e", { shown: item.open }).pages["quark:e"]).toBeUndefined();
});

test("a window's page is saved apart, so a Matter that knows no pages still reads the area", () => {
  const storage = mapStorage();
  saveArea(withPage(area(), "quark:a", "list"), storage);
  expect(JSON.parse(storage.getItem(AREA_KEY) ?? "")).not.toHaveProperty("pages");
  expect(savedArea(storage).pages["quark:a"]).toBe("list");
  // Saved by such a Matter, or with pages that can't be read: each shows its item.
  for (const pages of [undefined, "{", '{"quark:a":"nowhere"}', '{"quark:gone":"list"}']) {
    if (pages === undefined) storage.removeItem(PAGES_KEY);
    else storage.setItem(PAGES_KEY, pages);
    expect(savedArea(storage).pages).toEqual({});
    expect(pageOf(savedArea(storage), "quark:a")).toBe("item");
  }
});

test("an area saved and read back is the area it was", () => {
  const shown = ["quark:a", "quark:b", "quark:c", "quark:d"] as const;
  let left = opened(area(), quarkWindow("a", 2));
  left = opened(left, "settings");
  left = minimizedWindow(left, "quark:c", shown);
  left = placed(left, "quark:d", "left", { bounds, shown });
  left = focusToggled(left, "quark:b");
  left = moved(left, "quark:a", { x: 10, y: 50, width: 400, height: 300 });
  left = navigated(left, "quark:a", { view: "place", params: { name: "north" } });
  left = divided(rearranged(left, "columns"), { columns: 0.4 });
  left = withSidebar(left, "settings", true);
  left = withPage(left, "quark:a", "item");
  left = withSidebarWidth(left, "quark:a", 260);
  left = withEndPanel(withEndPanelWidth(left, "quark:a", 330), "quark:a", true);
  const storage = mapStorage();
  saveArea(left, storage);
  expect(savedArea(storage)).toEqual(left);
});

test("only the current window-area format is accepted", () => {
  const { pages: _pages, ...shape } = EMPTY_AREA;
  const current = { ...shape, endPanelCollapsed: {} };
  const { sidebarWidths: _, ...missingRequired } = current;
  expect(restoredArea(current)).toEqual(EMPTY_AREA);
  expect(restoredArea({ ...current, arrangement: "floating" }).arrangement).toBe("floating");
  const endPanelCollapsed = { "quark:a": false, "quark:closed": true };
  expect(restoredArea({ ...current, endPanelCollapsed }).endPanelCollapsed).toEqual([
    "quark:closed",
  ]);
  for (const invalid of [
    null,
    "area",
    [],
    3,
    missingRequired,
    { ...current, endPanelWidths: { "quark:a": -4 } },
    { ...current, endPanelWidths: null },
    { ...current, endPanelCollapsed: [] },
    { ...current, endPanelCollapsed: { "quark:a": "yes" } },
    { ...current, arrangement: "terminal" },
    { ...current, ratios: { ...current.ratios, columns: 1 } },
    { ...current, extra: true },
    { ...current, active: "quark:closed" },
    // A window it knows, Matter's own, that isn't open.
    { ...current, active: "marketplace" },
    { ...current, open: ["quark:a"] },
    { ...current, quarks: { "quark:b": { quarkId: "a", number: 1 } } },
    // An open quark window with no computer.
    { ...current, open: ["quark:a"], quarks: { "quark:a": { quarkId: "a", number: 1 } } },
  ]) {
    expect(() => restoredArea(invalid)).toThrow(
      expect.objectContaining({ code: "WINDOW_AREA_UNREADABLE" }),
    );
  }
});

test("closing and reopening keeps each window's end-panel choices independent of its sidebar", () => {
  const before = withEndPanel(
    withEndPanelWidth(withSidebarWidth(area(), "quark:a", 200), "quark:a", 340),
    "quark:a",
    true,
  );
  const reopened = opened(closed(before, "quark:a", { shown: before.open }), one("a"));
  expect(reopened.endPanelCollapsed).toEqual(["quark:a"]);
  expect(reopened.endPanelWidths).toEqual({ "quark:a": 340 });
  expect(reopened.collapsed).toEqual([]);
  expect(reopened.sidebarWidths).toEqual({ "quark:a": 200 });
  expect(withEndPanel(reopened, "quark:a", false).endPanelCollapsed).toEqual([]);
  expect(withEndPanelWidth(reopened, "quark:a", undefined).endPanelWidths).toEqual({});
});

test("a window keeps the place it was given, and has none before it is given one", () => {
  const quark = (id: string) =>
    ({
      manifest: {
        id,
        title: id,
        window: { title: id, width: 600, height: 400 },
        views: { main: { title: "Main", params: { type: "object", properties: {} } } },
      },
    }) as unknown as QuarkDescriptor;
  const quarks = [quark("a"), quark("b")];
  const at = navigated(started([one("a"), one("b")]), "quark:a", {
    view: "main",
    params: { id: "chosen" },
  });
  expect(locationIn(at, "quark:a", reached(quarks))).toEqual({
    view: "main",
    params: { id: "chosen" },
  });
  expect(locationIn(at, "quark:b", reached(quarks))).toBeNull();
});

test("every window shown goes to the tray at once and comes back where it was, the most recent in front; one already there stays", () => {
  const shown = ["quark:a", "quark:b", "quark:c"] as const;
  // c was minimized by hand; b is in front, though a was sent first.
  const before = raised(minimizedWindow(area(), "quark:c", shown), "quark:b");
  const cleared = awayToggled(before, shown);
  expect(cleared).toMatchObject({ active: null, zoomed: null });
  expect([...cleared.minimized].sort()).toEqual(["quark:a", "quark:b", "quark:c"]);
  expect(awayToggled(cleared, shown)).toMatchObject({ minimized: ["quark:c"], active: "quark:b" });
});

test("windows sent away, as the first open again sends them, come back together with the toggle; with none shown, nothing is sent", () => {
  const shown = ["quark:a", "quark:b"] as const;
  const away = sentAway(raised(area(), "quark:b"), shown);
  expect([...away.minimized].sort()).toEqual(["quark:a", "quark:b"]);
  expect(sentAway(away, shown)).toBe(away);
  expect(awayToggled(away, shown)).toMatchObject({ minimized: [], active: "quark:b" });
});

test("a window closed while the rest are away is forgotten, even when another opens under its id", () => {
  const shown = ["quark:a", "quark:b", "quark:c"] as const;
  const cleared = awayToggled(raised(raised(area(), "quark:b"), "quark:a"), shown);
  let meanwhile = closed(cleared, "quark:a", { shown });
  meanwhile = minimizedWindow(opened(meanwhile, one("a")), "quark:a", shown);
  const back = awayToggled(meanwhile, shown);
  expect(back.minimized).toEqual(["quark:a"]);
  expect(back.active).toBe("quark:b");
});

test("with nothing it sent that can come back, as while their quark is off, the toggle does nothing", () => {
  const shown = ["quark:a", "quark:b", "quark:c"] as const;
  const cleared = awayToggled(area(), shown);
  // Their quarks are off: none of them is shown.
  expect(awayToggled(cleared, [])).toBe(cleared);
});

test("windows sent away are still remembered once Matter starts again", () => {
  const shown = ["quark:a", "quark:b", "quark:c", "quark:d"] as const;
  const cleared = awayToggled(raised(area(), "quark:b"), shown);
  const storage = mapStorage();
  saveArea(cleared, storage);
  const read = savedArea(storage);
  expect(read.away).toEqual(cleared.away);
  expect(awayToggled(read, shown)).toMatchObject({ minimized: [], active: "quark:b" });
});

test("a window whose quark was off when the rest came back comes back on its own once it is on", () => {
  const shown = ["quark:a", "quark:b", "quark:c"] as const;
  const cleared = awayToggled(area(), shown);
  // b's quark is off: a and c come back, b waits.
  const partly = awayToggled(cleared, ["quark:a", "quark:c"]);
  expect(partly.minimized).toEqual(["quark:b"]);
  // a and c sent to the tray by hand; b's quark is on again.
  const later = minimizedWindow(minimizedWindow(partly, "quark:a", shown), "quark:c", shown);
  expect(awayToggled(later, shown).minimized).toEqual(["quark:a", "quark:c"]);
});

test("a page reloaded for a stuck window opens without quark windows: each keeps its place, and Matter's own stay", () => {
  const notes = quarkWindow("notes");
  const place = { x: 60, y: 60, width: 420, height: 320 };
  const area = moved(opened(opened(EMPTY_AREA, "settings"), notes), quarkWindowId(notes), place);

  const next = withoutQuarkWindows(area);

  expect(next.open).toEqual(["settings"]);
  expect(next.quarks).toEqual({});
  expect(next.active).toBe("settings");
  expect(next.geometry[quarkWindowId(notes)]).toEqual(place);
});

test("a place kept for a window's ID belongs to its computer: the ID taken on another starts at its quark's first view", () => {
  const studio = "00000000-0000-4000-8000-0000000000aa";
  const thread = { view: "thread", params: { id: "t1" } };
  const atThread = navigated(
    opened(EMPTY_AREA, quarkWindow("code", 2, studio)),
    "quark:code#2",
    thread,
  );
  const closedThere = closed(atThread, "quark:code#2", { shown: atThread.open });
  // Its own computer's window of that number reopens at the place it kept.
  expect(opened(closedThere, quarkWindow("code", 2, studio)).places["quark:code#2"]).toEqual(
    thread,
  );
  // Another computer's takes the number, never the Studio's thread.
  const mine = opened(closedThere, quarkWindow("code", 2, HERE));
  expect(mine.places["quark:code#2"]).toBeUndefined();
  expect(mine.computers["quark:code#2"]).toBe(HERE);
});
