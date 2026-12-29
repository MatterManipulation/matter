import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { MENU_MARGIN } from "../src/ui/menu-placement.ts";
import {
  bundleMain,
  bundlePage,
  drawable,
  jsonLines,
  runElectron,
  themeStyle,
} from "./electron-page.ts";
import { tempFolder } from "./temp-folder.ts";

// The kit's action menu in a real window, by real pointer and key events:
// where it opens at the window's edges, a submenu opened by resting on its
// row and kept while the pointer travels to it, and Shift+F10.
test.skipIf(!drawable)(
  "an action menu opens inside its window, and its submenu waits for the pointer on its way",
  async () => {
    const folder = await tempFolder("action-menu");
    await bundlePage("tests/fixtures/action-menu/page.tsx", join(folder, "page.js"));
    await bundleMain("tests/fixtures/action-menu/main.ts", join(folder, "main.cjs"));
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body,#root{height:100%;margin:0}body{${themeStyle()};--matter-font:sans-serif}.proof-body{position:fixed;left:60px;top:50px;width:700px;height:560px;background:var(--matter-window)}.proof-body ul{list-style:none;margin:0;padding:0;width:220px}.proof-top{position:absolute;left:10px;top:10px}.proof-corner{position:absolute;right:10px;bottom:10px}.proof-link{display:block;width:100%;height:40px}.proof-layer{position:fixed;inset:0;pointer-events:none}.proof-layer>*{pointer-events:auto}</style><div id="root"></div><script src="page.js"></script>`,
    );
    const [result] = jsonLines(
      await runElectron([join(folder, "main.cjs"), join(folder, "page.html")]),
      "MENU ",
    );
    const { body, at, edge } = result;
    // Opened by the corner, it ends at the pointer, inside the window's body.
    expect(edge.label).toBe("More for Corner");
    expect(edge.right).toBeLessThanOrEqual(at.x + 1);
    expect(edge.bottom).toBeLessThanOrEqual(at.y + 1);
    expect(edge.left).toBeGreaterThanOrEqual(body.left + MENU_MARGIN - 1);
    expect(edge.top).toBeGreaterThanOrEqual(body.top + MENU_MARGIN - 1);
    expect(result.afterEscape).toEqual([]);
    expect(result.rested).toEqual(["More for First", "Snooze"]);
    expect(result.crossedSettle).toBe(true);
    expect(result.kept.every((count: number) => count === 2)).toBe(true);
    expect(result.chosen).toEqual(["First: Until next week"]);
    expect(result.closed).toEqual([]);
    expect(result.away).toEqual(["More for First"]);
    expect(result.lit).toBe("Settle");
    expect(result.pressedAway).toEqual([]);
    expect(result.keyed).toEqual(["More for Second"]);
    expect(result.keyedFocus).toBe("Pin");
    expect(result.back).toBe("Second");
    expect(result.tabbed).toEqual({ menus: 0, focus: "Second" });
    expect(result.entered).toBe("For an hour");
    expect(result.lastLit).toEqual({ name: "Delete…", inside: true });
    expect(result.wrapped.detailHeight).toBeGreaterThan(22);
    expect(result.wrapped.visible).toBe(true);
    expect(result.wrapped.chosen).toContain("Wrapped: Delete…");
  },
);
