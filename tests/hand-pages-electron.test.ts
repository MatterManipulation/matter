import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  bundleMain,
  bundleShellPage,
  drawable,
  jsonLines,
  runElectron,
  themeStyle,
} from "./electron-page.ts";

// The hand's pages under a real finger: what a tap meets on each, how a drag
// from the edge settles beside the page's own scroll, and what is kept.
describe.skipIf(!drawable)("the pages of the hand in Electron", () => {
  // biome-ignore lint/suspicious/noExplicitAny: renderer probe JSON shape.
  let seen: Record<string, any>;
  let folder = "";
  let stop: (() => Promise<void>) | undefined;
  afterAll(async () => {
    await stop?.();
    if (folder) await rm(folder, { recursive: true, force: true });
  });
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "matter-hand-pages-"));
    await Promise.all([
      bundleShellPage("tests/fixtures/hand-pages/page.tsx", join(folder, "page.js")),
      bundleShellPage("tests/fixtures/hand-alone/page.tsx", join(folder, "alone.js")),
      bundleMain("tests/fixtures/hand-pages/main.ts", join(folder, "main.cjs")),
    ]);
    for (const name of ["page", "alone"])
      await writeFile(
        join(folder, `${name}.html`),
        `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="${name}.css"><body style="${themeStyle().replaceAll('"', "'")}"><script defer src="${name}.js"></script>`,
      );
    const output = await runElectron(
      [join(folder, "main.cjs"), join(folder, "page.html")],
      {},
      (end) => {
        stop = end;
      },
    );
    [seen] = jsonLines(output, "PAGES ");
  }, 90_000);

  test("one page fills the window, takes its taps and costs what it shows; the head is its own row", () => {
    expect(seen.opened).toMatchObject({ shown: ["list"], under: ["list"], styled: false });
    expect(seen.opened.skipped).toEqual(["item", "end"]);
    expect(seen.picked).toMatchObject({ shown: ["item"], under: ["item"], styled: false });
    expect(seen.picked.skipped).toEqual(["list", "end"]);
    const [list, item] = seen.opened.heads;
    expect(list).toMatchObject({ left: 0, top: 0, right: 360, height: 56 });
    expect(item).toMatchObject({ top: 0, height: 48 });
    expect(seen.opened.begins[0]).toBe(56);
    expect(seen.picked.begins[1]).toBe(48);
    expect(seen.opened.titles[0].slice(1)).toEqual(["24px", "600"]);
    expect(seen.picked.titles[1].slice(1)).toEqual(["17px", "600"]);
    expect(seen.picked.chevron).toMatchObject({ width: 44, height: 44 });
  });

  test("a push takes the item in from the right over a list that goes a quarter and dims, painted no further than the item", () => {
    const { item, list, cut, dim, moving } = seen.pushing;
    expect(moving).toBe(true);
    expect(item).toBeGreaterThan(0);
    expect(item).toBeLessThan(1);
    expect(list).toBeCloseTo(-0.25 * (1 - item), 1);
    expect(cut).toBeCloseTo(item, 1);
    expect(dim).toBeLessThan(1);
  });

  test("a finger from the edge carries the page and settles by its way and speed; down the page it scrolls", () => {
    expect(seen.dragged.moving).toBe(true);
    expect(seen.dragged.item).toBeGreaterThan(0.1);
    expect(seen.short.shown).toEqual(["item"]);
    expect(seen.long.shown).toEqual(["list"]);
    expect(seen.fast.shown).toEqual(["list"]);
    expect(seen.again.shown).toEqual(["item"]);
    expect(seen.down.shown).toEqual(["item"]);
    expect(seen.down.log).toBeLessThan(seen.again.log);
  });

  test("each page keeps where it was scrolled, and the row picked has the focus again", () => {
    expect(seen.long).toMatchObject({ list: 640, focus: expect.stringMatching(/^row \d/) });
    expect(seen.fast.list).toBe(640);
    expect(seen.reading.left).toBeGreaterThan(300);
    for (const back of [seen.readOn, seen.calledOff, seen.endBack])
      expect(back.log).toBe(seen.reading.log);
    expect(seen.short.scrolled.slice(0, 2)).toEqual([true, true]);
  });

  test("Back after typing gives the row the focus with no ring round it", () => {
    expect(seen.typed).toMatchObject({
      shown: ["list"],
      focus: expect.stringMatching(/^row \d/),
      ring: false,
    });
  });

  test("the system's Back is followed as it moves, called off or done; the end panel's page returns to the item", () => {
    expect(seen.previewed.item).toBeCloseTo(0.5, 1);
    expect(seen.calledOff).toMatchObject({ shown: ["item"], styled: false });
    expect(seen.gone.shown).toEqual(["list"]);
    expect(seen.end).toMatchObject({ shown: ["end"], under: ["end"] });
    expect(seen.endBack.shown).toEqual(["item"]);
  });

  test("a view over the whole of its page runs under its head and bar, and stays where it is as both leave", () => {
    const { before, full, bare } = seen.full;
    expect(before.view.top).toBe(48);
    expect(full.view).toMatchObject({ top: 0, height: 800 });
    expect(full.head).toMatchObject({ top: 0, height: 48, shown: true });
    expect(full.foot).toMatchObject({ bottom: 800, shown: true });
    expect(full.room).toContain("48px");
    expect(bare.view).toEqual(full.view);
    expect(bare.head).toMatchObject({ bottom: 0, shown: false });
    expect(bare.foot).toMatchObject({ top: 800, shown: false });
  });

  test("a window of one page keeps its head clear of the system's sides", () => {
    const { right, left } = seen.alone;
    expect(right.more).toMatchObject({ width: 44, right: 800 - 48 - 4 });
    expect(left.name.left).toBeGreaterThanOrEqual(48);
    expect(left.more.right).toBe(800 - 4);
  });

  test("a finger from the edge of a window of one page goes home, past the middle alone", () => {
    expect(seen.edge).toEqual({ short: false, long: true });
  });

  test("a view over the whole of a window of one page runs under its head, which leaves with nothing moving", () => {
    const { left, full, bare } = seen.alone;
    expect(left.view.top).toBe(56);
    expect(full.view).toMatchObject({ top: 0, height: 360 });
    expect(full.head).toMatchObject({ top: 0, left: 0, right: 800, height: 56, shown: true });
    expect(full.room).toContain("56px");
    expect(full.name.left).toBeGreaterThanOrEqual(48);
    expect(bare.view).toEqual(full.view);
    expect(bare.head).toMatchObject({ bottom: 0, shown: false });
  });
});
