import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  bundleMain,
  bundlePage,
  drawable,
  jsonLines,
  runElectron,
  themeStyle,
} from "./electron-page.ts";
import { tempFolder } from "./temp-folder.ts";

// Renderer geometry only: the card replacing a quark with the person's own
// version, with its real styles.
test.skipIf(!drawable)(
  "the replace card names each allowed action that stays on whole, above Replace, at 320, 390 and 1280",
  async () => {
    const folder = await tempFolder("replace-card-layout");
    await bundlePage("tests/fixtures/replace-card-layout/page.tsx", join(folder, "page.js"));
    await bundleMain("tests/fixtures/replace-card-layout/main.ts", join(folder, "main.cjs"));
    const page = join(folder, "page.html");
    await writeFile(
      page,
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body{margin:0}body{${themeStyle()};--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="page.js"></script>`,
    );
    const [scenes] = jsonLines(await runElectron([join(folder, "main.cjs"), page]), "CARD ");
    expect(scenes).toHaveLength(6);
    for (const { name, scene: _scene, keeps, text, ...drawn } of scenes) {
      // Every title, in full, in the words drawn.
      for (const title of keeps)
        expect([name, text]).toEqual([name, expect.stringContaining(`“${title}”`)]);
      // Never clamped, wholly in view and uncovered, above Replace, which stays pressable.
      expect([name, drawn]).toEqual([
        name,
        {
          found: true,
          clamped: false,
          whole: true,
          uncovered: true,
          above: true,
          replace: true,
          sideways: false,
        },
      ]);
    }
  },
);
