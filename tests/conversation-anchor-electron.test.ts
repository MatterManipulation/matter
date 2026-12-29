import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { bundleMain, bundlePage, drawable, jsonLines, runElectron } from "./electron-page.ts";
import { tempFolder } from "./temp-folder.ts";

// Chromium measures the shared transcript, without an engine or Matter's main graph.
test.skipIf(!drawable)(
  "a hidden conversation follows new messages when shown and preserves a reader's place",
  async () => {
    const folder = await tempFolder("conversation-anchor");
    await bundlePage("tests/fixtures/conversation-anchor/page.tsx", join(folder, "page.js"));
    await bundleMain("tests/fixtures/conversation-anchor/main.ts", join(folder, "main.cjs"));
    await writeFile(
      join(folder, "page.html"),
      '<!doctype html><link rel="stylesheet" href="page.css"><div id="root"></div><script src="page.js"></script>',
    );
    const [result] = jsonLines(
      await runElectron([join(folder, "main.cjs"), join(folder, "page.html")]),
      "ANCHOR ",
    );
    expect(result.hiddenHeight).toBe(0);
    for (const scene of [result.initial, result.shown, result.mountedHidden, result.shortThread]) {
      expect(scene.bottom, JSON.stringify(result)).toBeGreaterThan(scene.top);
      expect(scene.visible, JSON.stringify(result)).toBe(true);
    }
    expect(result.reading.after).toBeCloseTo(result.reading.before, 0);
    expect(result.reading.top).toBeCloseTo(result.reading.restored, 0);
    // The kept copy's place holds as the live read of the same rows takes it.
    expect(result.keptToLive.after).toBeCloseTo(result.keptToLive.before, 0);
    // The part before what is held, drawn above, leaves what is in view where it is,
    // and a row drawn again whole is the same words in the same place.
    for (const scene of [result.turns, result.inOneTurn, result.insideTurn]) {
      expect(scene.asked, JSON.stringify(result)).toBe(1);
      expect(scene.drewIt, JSON.stringify(result)).toBe(true);
      // Offsets are whole pixels, summed up another row's ancestors.
      expect(Math.abs(scene.after - scene.before), JSON.stringify(result)).toBeLessThan(2);
    }
    // Reopened where the person was while the live read holds that row, else
    // at the latest: never between.
    for (const scene of [result.reopenedHeld, result.reopenedLong])
      expect(scene.after, JSON.stringify(result)).toBeCloseTo(scene.before, 0);
    // While the phone's copy that lacks his row shows, his place stays; the
    // live read lands there, or at the latest.
    for (const scene of [result.lackedHeld, result.lackedLong]) {
      expect(scene.anchor, JSON.stringify(result)).toBe("message-52");
      expect(
        Math.abs(scene.after - result.reopenedHeld.after),
        JSON.stringify(result),
      ).toBeLessThan(2);
    }
    expect(result.lackedGone.anchor).toBe("message-52");
    // As any conversation opened at its latest rests here.
    expect(result.lackedGone.bottom, JSON.stringify(result)).toBeCloseTo(result.fresh, 0);
    // Read at a row that is no record's, news leaves the view there.
    expect(result.atStart.row).toBe("starting:next");
    expect(result.atStart.after, JSON.stringify(result)).toBeCloseTo(result.atStart.before, 0);
    expect(result.reopenedGone.bottom, JSON.stringify(result)).toBeLessThan(2);
    expect(result.inOneTurn.first).toBe("said-8");
  },
);
