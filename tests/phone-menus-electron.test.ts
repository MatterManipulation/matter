// A phone's menus drawn for real: clear of the system's bars, by the button
// that opened them, and as tall as their words need.
import { expect, test } from "vitest";
import { noScreen, phonePage } from "./phone-page.ts";

test.skipIf(noScreen)(
  "on a phone every menu keeps clear of the system's bars and opens by its button, and the agent's picker has the height under the pill with what is picked in view",
  async () => {
    const { insets, sized } = await phonePage("phone-menus");
    expect(sized).toHaveLength(3);
    for (const { page, foot, permissions, start, thing, field } of sized) {
      const where = `${page.width}x${page.height}`;
      const clear = (menu: { top: number; bottom: number; left: number; right: number }) => {
        expect(menu.top, where).toBeGreaterThanOrEqual(insets.top);
        expect(menu.bottom, where).toBeLessThanOrEqual(page.height - insets.bottom);
        expect(menu.left, where).toBeGreaterThanOrEqual(insets.left);
        expect(menu.right, where).toBeLessThanOrEqual(page.width - insets.right);
      };
      for (const menu of [foot.sheet, permissions.menu, start.sheet, thing, field]) {
        expect(menu, where).toBeDefined();
        clear(menu);
      }
      // Under the pill, the height there is: to its box, or over it where that is too little.
      for (const at of [foot, start]) {
        expect(at.sheet.top, where).toBeGreaterThanOrEqual(at.pill.bottom);
        expect(at.sheet.top - at.pill.bottom, where).toBeLessThanOrEqual(16);
        expect(at.pickedSeen, where).toBe(true);
        expect(at.whole, where).toBeGreaterThanOrEqual(page.height > 480 ? 5 : 2);
      }
      if (page.height > 480)
        expect(foot.box.top - foot.sheet.bottom, where).toBeLessThanOrEqual(60);
      // Permissions, by its button, each row its own words and none over another's.
      const { menu, button, rows } = permissions;
      expect(
        Math.min(Math.abs(button.top - menu.bottom), Math.abs(menu.top - button.bottom)),
        where,
      ).toBeLessThanOrEqual(12);
      expect(menu.left, where).toBeLessThan(button.right);
      expect(menu.right, where).toBeGreaterThan(button.left);
      expect(rows, where).toHaveLength(4);
      for (const [at, row] of rows.entries()) {
        expect(row.height, where).toBeGreaterThanOrEqual(44);
        expect(row.within, where).toBe(true);
        expect(row.line.top, where).toBeGreaterThanOrEqual(row.name.bottom - 1);
        expect(row.line.bottom, where).toBeLessThanOrEqual(row.bottom + 0.5);
        if (at) expect(row.top, where).toBeGreaterThanOrEqual(rows[at - 1].bottom);
      }
      if (page.height > 480) expect(permissions.scrolls, where).toBe(false);
    }
  },
);
