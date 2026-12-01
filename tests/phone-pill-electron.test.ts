// A phone's page drawn for real: where words fade under the pill's row, and
// what home lets through. A real browser, since only its styles say so.
import { expect, test } from "vitest";
import { noScreen, phonePage } from "./phone-page.ts";

test.skipIf(noScreen)(
  "on a phone words fade under the pill's row as a page or list scrolls there, and home lets the background through and no window",
  async () => {
    const scene = await phonePage("phone-pill");
    // At rest nothing of the list fades; scrolled, its top does, and not a list lower down.
    expect(scene.rest).toMatchObject({ top: "none", lower: "none" });
    expect(scene.scrolled.top).toContain("linear-gradient");
    expect(scene.scrolled.lower).toBe("none");
    expect(scene.lowerScrolled.lower).toBe("none");
    expect(scene.back.top).toBe("none");
    // The window's head is no bar, and the pill blurs nothing of its own.
    expect(scene.rest.bar).toEqual({ border: "0px", background: "rgba(0, 0, 0, 0)" });
    expect(scene.rest.pillBlur).toBe("none");
    // Thin glass blurs nothing where the window is the page, and thick glass is still frost.
    expect(scene.rest.blur).toContain("blur(0px)");
    expect(scene.frosted).toContain("blur(20px)");
    // Home: glass over the background, every window out of it.
    expect(scene.home.workspace).toBe("0");
    expect(scene.home.alpha).toBeLessThan(1);
    expect(scene.home.blur).toContain("blur(0px)");
    // Its rows start under the mark's row, which is the mark's alone.
    expect(scene.home.menuTop).toBe(0);
    expect(scene.home.rowsTop).toBe(48);
    // Its first row rests clear of the fade, and scrolled rows fade under that row.
    expect(scene.home.firstRow - scene.home.rowsTop).toBeGreaterThanOrEqual(16);
    expect(scene.home.mask).toContain("linear-gradient");
    expect(scene.closed.workspace).toBe("1");
    // Solid glass: home and the pill are whole, with nothing of the background.
    expect(scene.solid.alpha).toBe(1);
    expect(scene.solid.pillAlpha).toBe(1);
    // Its dock at the foot, in the windows' docks' glass; its windows one card, its
    // quarks a grid, and its arrow a finger's.
    const [phone, small, large, sideways, keyboard, tight, short] = scene.sized;
    for (const at of [phone, small, large, sideways]) {
      const where = `${at.page.width}x${at.page.height}`;
      expect(at.sideways, where).toBe(false);
      expect(at.page.height - at.dock.bottom, where).toBeCloseTo(at.page.height > 360 ? 12 : 6, 0);
      expect(at.dock.height, where).toBeCloseTo(at.page.height > 360 ? 52 : 44, 0);
      expect(at.rowsBottom, where).toBeCloseTo(at.foot, 0);
      // Its rows fade over it while there are more of them, to the end.
      expect(at.long, where).toBe(true);
      expect([at.more, at.midway, at.end], where).toEqual(["24px", "24px", "0px"]);
      expect(at.mask, where).toMatch(/calc\(100% - 24px\), rgba\(0, 0, 0, 0\)\)$/);
      const band = at.page.height > 360 ? 8 : 4;
      expect(at.dock.top - at.foot, where).toBeCloseTo(band, 0);
      expect(at.dock.right - at.dock.left, where).toBeCloseTo(Math.min(560, at.page.width - 32), 0);
      expect(at.worked, where).toMatchObject({ height: 44, radius: 16 });
      expect(at.worked.background, where).toBeGreaterThan(0);
      expect(at.ask.height, where).toBeGreaterThanOrEqual(40);
      expect(at.firstTop, where).toBeGreaterThanOrEqual(at.mark);
      // Four quarks across, the glyph over its name with no box, a dot under an open one.
      expect(at.across, where).toBe(4);
      for (const tile of at.tiles) {
        expect(tile.box, where).toBe(0);
        expect(Math.min(tile.width, tile.height), where).toBeGreaterThanOrEqual(44);
        expect(tile.name, where).toBeGreaterThan(tile.glyph);
        expect(tile, where).toMatchObject({ open: true, dot: 4 });
      }
      for (const row of at.windows) {
        expect(row.background, where).toBeGreaterThan(0);
        expect(row.height, where).toBeGreaterThanOrEqual(44);
      }
      expect(at.windows[0].radius, where).toBeGreaterThan(8);
      expect(at.list, where).toBeUndefined();
    }
    // What its search finds stands over it, under the mark's row, whole.
    for (const at of [keyboard, tight, short]) {
      const where = `${at.page.width}x${at.page.height}`;
      expect(at.list.bottom, where).toBeLessThanOrEqual(at.dock.top);
      expect(at.list.top, where).toBeGreaterThanOrEqual(at.page.height > 180 ? 48 : 0);
      expect(at.list.left, where).toBeGreaterThanOrEqual(0);
      expect(at.list.right, where).toBeLessThanOrEqual(at.page.width);
      expect(at.option.height, where).toBeGreaterThanOrEqual(44);
      expect(at.option.top, where).toBeGreaterThanOrEqual(at.list.top);
      // At rest every row of it is whole, and it has the room there is.
      expect(at.cut, where).toBe(0);
      if (at.roomOver !== undefined)
        expect(at.roomOver - (at.page.height > 180 ? 48 : 0), where).toBeLessThan(
          4 + at.option.height + 1,
        );
    }
  },
);
