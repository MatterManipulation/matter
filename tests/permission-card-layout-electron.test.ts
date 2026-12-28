import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { themeVariables } from "../src/sdk/appearance.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { bundleMain, bundlePage, drawable, jsonLines, runElectron } from "./electron-page.ts";
import { tempFolder } from "./temp-folder.ts";

/** Where the pictures go when a person asks for them; none otherwise. */
const SHOTS = process.env.PERMISSION_CARD_SHOTS ?? "";

// Renderer geometry only: Matter's card turning an allowed action on, with a
// long call and an action that covers many tools, with its real styles.
test.skipIf(!drawable)(
  "Matter's card turning an action on fits at 320, 390 and 1280, dark and light: one box scrolls at most, its answers stay in view and uncovered",
  async () => {
    const folder = await tempFolder("permission-card-layout");
    await bundlePage("tests/fixtures/permission-card-layout/page.tsx", join(folder, "page.js"));
    await bundleMain("tests/fixtures/permission-card-layout/main.ts", join(folder, "main.cjs"));
    const pages = await Promise.all(
      appearanceSnapshot().themes.map(async ({ palette }, at) => {
        const theme = Object.entries(themeVariables(palette))
          .map(([name, value]) => `${name}:${value}`)
          .join(";");
        const page = join(folder, `page-${at}.html`);
        await writeFile(
          page,
          `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body{margin:0}body{${theme};--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="page.js"></script>`,
        );
        return page;
      }),
    );
    const args = [join(folder, "main.cjs"), SHOTS, ...pages];
    const [scenes] = jsonLines(await runElectron(args), "CARD ");
    expect(scenes).toHaveLength(42);
    for (const { name, scene, width, card, viewport, sideways, scrolling, answers } of scenes) {
      if (scene === "endings") continue;
      // The card inside the window, nothing of the page scrolling sideways.
      expect([name, card.left >= 0, card.right <= viewport.width, sideways]).toEqual([
        name,
        true,
        true,
        false,
      ]);
      // A one-line call's card is small at a desktop's width.
      if (width === 1280 && scene === "waiting-one")
        expect([name, card.height <= 245]).toEqual([name, true]);
      // Its content scrolls in one box at most: the answers never scroll away.
      expect([name, scrolling.length <= 1]).toEqual([name, true]);
      // Keep off first, then the yes, both in view and pressable where they are drawn.
      expect([name, ...answers.map(({ label }: { label: string }) => label)]).toEqual([
        name,
        "Keep off",
        scene === "waiting-asks" ? "Turn on" : "Turn on and do this",
      ]);
      for (const { label, inView, uncovered } of answers)
        expect([name, label, inView, uncovered]).toEqual([name, label, true, true]);
    }
  },
);
