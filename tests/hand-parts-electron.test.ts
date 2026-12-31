import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import {
  bundleMain,
  bundleShellPage,
  drawable,
  jsonLines,
  runElectron,
  sandbox,
  themeStyle,
} from "./electron-page.ts";

// A quark's window draws these parts too: what they measure in the hand is
// what every quark gets, and at the desk they stay as they were.
test.skipIf(!drawable)("the shared parts have a finger's sizes in the hand alone", async () => {
  const folder = await mkdtemp(join(tmpdir(), "matter-hand-parts-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  await Promise.all([
    bundleShellPage("tests/fixtures/hand-parts/page.tsx", join(folder, "page.js")),
    bundleMain("tests/fixtures/hand-parts/main.ts", join(folder, "main.cjs")),
    writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css"><style>body{${themeStyle()}}</style><body><script src="page.js"></script>`,
    ),
  ]);
  const output = await runElectron([
    ...sandbox,
    join(folder, "main.cjs"),
    join(folder, "page.html"),
  ]);
  const [{ desk, tablet, hand, coarse, peeks }] = jsonLines(output, "PARTS ");
  expect(coarse).toBe(true);
  expect(hand).toEqual({
    regular: 48,
    small: 40,
    // In what a quark made before the hand draws, eight of them fit a phone.
    glyphs: [44, 36],
    field: 48,
    area: 48,
    search: 44,
    segment: 44,
    switch: [52, 32],
    over: true,
    row: 52,
    whole: true,
    edge: "0px",
    gluon: [52, 44],
    heading: "13px",
    message: "16px",
    selects: "none",
    // One line, three, and five of nine, which scroll: its act stays at its foot.
    pills: [
      [52, 0],
      [96, 0],
      [140, 0],
    ],
  });
  expect(desk).toMatchObject({
    glyphs: [28, 28],
    search: 30,
    switch: [34, 20],
    over: false,
    row: 53,
    whole: false,
    edge: "1px",
    gluon: [22, 20],
    heading: "13px",
    message: "14px",
    selects: "auto",
  });
  expect(desk.regular).toBeLessThan(30);
  // A tablet as wide as a desk has its layout: a word held there is selected.
  expect(tablet.selects).toBe("auto");
  // An item looked at in a chat has an open card's height upright in the hand, whole
  // wherever its chip is, and scrolls sooner than it goes past the bar.
  const whole = { more: false, inside: true, overBar: true };
  expect(peeks).toEqual({
    desk: { ...whole, view: 260 },
    high: { ...whole, view: 420 },
    low: { ...whole, view: 420 },
    short: { ...whole, view: 420, more: true },
    side: { view: 260, more: true, inside: true, overBar: false },
  });
});
