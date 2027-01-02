import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { pageHead } from "../scripts/page-head.ts";
import {
  bundleMain,
  bundlePage,
  bundleShellPage,
  drawable,
  jsonLines,
  runElectron,
} from "./electron-page.ts";

// A renderer layout check with emulated --matter-inset-* values in a real
// window: ground fills edge-to-edge while chrome, text, overlays and the
// pairing screen keep clear of bars and cutouts, plus compact keyboard and
// what a narrow window's menus and sheet keep clear of — all in a single Electron launch.
describe.skipIf(!drawable)("phone insets, compact keyboard, and phone menus in Electron", () => {
  // biome-ignore lint/suspicious/noExplicitAny: renderer probe JSON shape.
  let measured: Record<string, any>;
  let folder = "";
  let stop: (() => Promise<void>) | undefined;
  afterAll(async () => {
    await stop?.();
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "matter-phone-insets-"));
    const buildPhonePage = async (fixture: string) => {
      await bundleShellPage(`tests/fixtures/${fixture}/page.tsx`, join(folder, `${fixture}.js`));
      await writeFile(
        join(folder, `${fixture}.html`),
        `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="${fixture}.css"><script defer src="${fixture}.js"></script>`,
      );
    };
    await Promise.all([
      bundlePage("tests/fixtures/phone-insets/page.tsx", join(folder, "page.js")),
      bundleMain("tests/fixtures/phone-insets/main.ts", join(folder, "main.cjs")),
      buildPhonePage("compact-keyboard"),
      buildPhonePage("phone-menus"),
      buildPhonePage("phone-head"),
      buildPhonePage("phone-bar"),
      buildPhonePage("phone-short-sheets"),
    ]);
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css">
      <style>html,body,#root,.app-root{height:100%;margin:0}body{--matter-backdrop:#14151d;--matter-text:#ccc;--matter-text-secondary:#999;--matter-text-strong:#fff;--matter-text-faint:#888;--matter-window:#222;--matter-solid-window:#222;--matter-raised:#2a2a2a;--matter-border:#444;--matter-border-subtle:#333;--matter-shadow-color:#000;--matter-accent:#5af;--matter-on-accent:#000;--matter-font:sans-serif;--matter-font-mono:monospace}</style>
      <div id="root"></div><script src="page.js"></script>`,
    );
    const served = pageHead(await readFile("src/renderer/index.html", "utf8"));
    await writeFile(
      join(folder, "startup.html"),
      served.replace(/<script[\s\S]*?<\/script>/g, "").replace('"__IMPORT_MAP__"', ""),
    );
    const [tokensCss, primitivesCss, pairingCss, pairingHtml] = await Promise.all([
      readFile("src/renderer/styles/tokens.css", "utf8"),
      readFile("src/renderer/styles/form-primitives.css", "utf8"),
      readFile("phone/pairing/pairing.css", "utf8"),
      readFile("phone/pairing/index.html", "utf8"),
    ]);
    await writeFile(
      join(folder, "pairing.html"),
      pairingHtml
        .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
        .replace(/<link rel="stylesheet" href="[^"]*">/g, "")
        .replace(/<script[^>]*><\/script>/g, "")
        .replace(
          "</head>",
          `<style>:root{--matter-window:#1a1b26;--matter-text:#ccc;--matter-text-strong:#fff;--matter-text-secondary:#999;--matter-text-faint:#888;--matter-border:#444;--matter-raised:#2a2a2a;--matter-accent:#5af;--matter-font:sans-serif;--matter-font-mono:monospace}${tokensCss}${primitivesCss}${pairingCss}</style></head>`,
        ),
    );
    const output = await runElectron(
      [join(folder, "main.cjs"), join(folder, "page.html")],
      {},
      (end) => {
        stop = end;
      },
    );
    [measured] = jsonLines(output, "INSETS ");
  });

  test("art fills to every edge while compact chrome, text, overlays and pairing clear --matter-inset-*", () => {
    const s = measured;

    // Portrait 3-button (a 360x800 phone, top 26, bottom 48):
    // Window fills the whole screen; header, mark, composer, home and overlays stay clear.
    expect(s.portrait3.window).toEqual({ top: 0, left: 0, right: 360, bottom: 800 });
    expect(s.portrait3.headerBottom).toBe(74);
    expect(s.portrait3.titleTop).toBeGreaterThanOrEqual(26);
    expect(s.portrait3.markTop).toBeGreaterThanOrEqual(26);
    expect(s.portrait3.composerBottom).toBe(740);
    // The small bar opens over the title row, under the system's bar.
    expect(s.portrait3.waitingTop).toBe(2 + 26);
    expect(s.portrait3.reconnectingBottom).toBeLessThanOrEqual(800 - 48 - 40);
    expect(s.portrait3.modalBackdrop).toEqual({ top: 0, left: 0, right: 360, bottom: 800 });
    expect(s.portrait3.modalTop).toBeGreaterThanOrEqual(26);
    expect(s.portrait3.modalBottom).toBeLessThanOrEqual(800 - 48);
    expect(s.portrait3.homeRowsTop).toBe(74);
    expect(s.portrait3.homeDock.bottom).toBe(800 - 48 - 12);

    // Portrait keyboard up (360x464, top 26, bottom 0):
    // No bottom bar gap above the keyboard; top bar clearance stays.
    expect(s.portraitKeyboard.headerBottom).toBe(74);
    expect(s.portraitKeyboard.composerBottom).toBe(464 - 12);

    // Portrait gestures (360x800, top 26, bottom 15):
    expect(s.portraitGestures.composerBottom).toBe(800 - 15 - 12);

    // Landscape left (800x360, top 24, left 26, right 48, bottom 0):
    expect(s.landscapeLeft.window).toEqual({ top: 0, left: 0, right: 800, bottom: 360 });
    expect(s.landscapeLeft.headerBottom).toBe(72);
    expect(s.landscapeLeft.markLeft).toBeGreaterThanOrEqual(26);
    expect(s.landscapeLeft.titleLeft).toBeGreaterThanOrEqual(26);
    expect(s.landscapeLeft.titleRight).toBeLessThanOrEqual(800 - 48);
    expect(s.landscapeLeft.composerLeft).toBeGreaterThanOrEqual(26);
    expect(s.landscapeLeft.composerRight).toBeLessThanOrEqual(800 - 48);
    expect(s.landscapeLeft.composerBottom).toBe(360 - 12);
    expect(s.landscapeLeft.homeDock.left).toBeGreaterThanOrEqual(26);
    expect(s.landscapeLeft.homeDock.right).toBeLessThanOrEqual(800 - 48);
    expect(s.landscapeLeft.waitingRight).toBeLessThanOrEqual(800 - 48);
    expect(s.landscapeLeft.modalLeft).toBeGreaterThanOrEqual(26);
    expect(s.landscapeLeft.modalRight).toBeLessThanOrEqual(800 - 48);

    // Landscape right (800x360, top 24, left 48, right 26, bottom 0):
    expect(s.landscapeRight.markLeft).toBeGreaterThanOrEqual(48);
    expect(s.landscapeRight.titleLeft).toBeGreaterThanOrEqual(48);
    expect(s.landscapeRight.titleRight).toBeLessThanOrEqual(800 - 26);
    expect(s.landscapeRight.composerLeft).toBeGreaterThanOrEqual(48);
    expect(s.landscapeRight.composerRight).toBeLessThanOrEqual(800 - 26);

    // Landscape with keyboard up (800x156 < 180, top 24, left 26, right 48, bottom 0):
    // Header hides, yet body content still clears the 24 px status bar and side insets;
    // the waiting card uses the hidden title row's room.
    expect(s.landscapeKeyboard.headerHidden).toBe(true);
    expect(s.landscapeKeyboard.transcriptTop).toBeGreaterThanOrEqual(24);
    expect(s.landscapeKeyboard.composerLeft).toBeGreaterThanOrEqual(26);
    expect(s.landscapeKeyboard.composerRight).toBeLessThanOrEqual(800 - 48);
    expect(s.landscapeKeyboard.composerBottom).toBeLessThanOrEqual(156);
    expect(s.landscapeKeyboard.waitingTop).toBe(2 + 24);
    expect(s.landscapeKeyboard.waitingBottom).toBeLessThanOrEqual(156);
    expect(s.landscapeKeyboard.waitingNoteAndButtonsVisible).toBe(true);

    // Home's rows, and what its search finds, clear the status bar with its title row
    // hidden too, one result whole at least.
    for (const [at, height] of [
      [s.landscapeKeyboard, 156],
      [s.landscapeKeyboardShort, 147],
      [s.landscapeKeyboardTall, 165],
    ]) {
      expect(at.homeFound.top, height).toBeGreaterThanOrEqual(24);
      expect(at.homeFound.bottom, height).toBeLessThanOrEqual(at.homeDock.top);
      expect(at.homeRowsWhole, height).toBeGreaterThanOrEqual(1);
      expect(at.homeRowsTop, height).toBeGreaterThanOrEqual(24);
    }

    // Startup HTML respects --matter-inset-top and keeps dark fallback when html has inline vars.
    expect(s.startup.top).toBeGreaterThanOrEqual(72 + 26);
    expect(s.startup.darkMatches).toBe(true);

    // Pairing screen clears top, bottom, and landscape left/right bars on both main and scanner.
    expect(s.pairingPortrait.scanner).toEqual({ top: 0, left: 0, right: 360, bottom: 800 });
    expect(s.pairingPortrait.bodyPaddingBottom).toBe(48);
    expect(s.pairingPortrait.mainTop).toBeGreaterThanOrEqual(26);
    expect(s.pairingPortrait.scannerPromptTop).toBeGreaterThanOrEqual(26 + 20);
    expect(s.pairingPortrait.scannerActionsBottom).toBeLessThanOrEqual(800 - 48 - 20);
    expect(s.pairingLandscape.scanner).toEqual({ top: 0, left: 0, right: 800, bottom: 360 });
    expect(s.pairingLandscape.mainTop).toBeGreaterThanOrEqual(24);
    expect(s.pairingLandscape.mainLeft).toBeGreaterThanOrEqual(26);
    expect(s.pairingLandscape.mainRight).toBeLessThanOrEqual(800 - 48);
    expect(s.pairingLandscape.scannerPromptTop).toBeGreaterThanOrEqual(24 + 8);
    expect(s.pairingLandscape.scannerLeft).toBeGreaterThanOrEqual(26 + 24);
    expect(s.pairingLandscape.scannerRight).toBeLessThanOrEqual(800 - 48 - 24);
    expect(s.pairingLandscape.scannerActionsBottom).toBeLessThanOrEqual(360 - 8);
    expect(s.pairingLandscapeKeyboard.docScrollTop).toBe(0);
    expect(s.pairingLandscapeKeyboard.mainTop).toBeGreaterThanOrEqual(24);
    expect(s.pairingLandscapeKeyboard.statusBarHitTag).not.toBe("H1");
  });

  test("a keyboard over a tablet's page turns nothing compact under the field the person types in", () => {
    const { coarse, sized } = measured.compactKeyboard;
    expect(coarse).toBe(true);
    const [tablet, keyboard, gone, phone, typing] = sized;
    expect(tablet).toMatchObject({ compact: false, held: true });
    // The keyboard up: the same element has the focus, in the room there is.
    expect(keyboard).toMatchObject({ compact: false, held: true });
    expect(keyboard.bottom).toBeLessThanOrEqual(420);
    expect(gone).toMatchObject({ compact: false, held: true });
    // A phone on its side is compact throughout.
    expect(phone).toMatchObject({ compact: true, held: true });
    expect(typing).toMatchObject({ compact: true, held: true });
  });

  test("on a phone every menu keeps clear of the system's bars", () => {
    const { insets, sized } = measured.phoneMenus;
    expect(sized).toHaveLength(3);
    for (const { page, menus } of sized)
      for (const [name, menu] of Object.entries<Record<string, number>>(menus)) {
        const where = `${name} at ${page.width}x${page.height}`;
        expect(menu.top, where).toBeGreaterThanOrEqual(insets.top);
        expect(menu.bottom, where).toBeLessThanOrEqual(page.height - insets.bottom);
        expect(menu.left, where).toBeGreaterThanOrEqual(insets.left);
        expect(menu.right, where).toBeLessThanOrEqual(page.width - insets.right);
        // Each is the one sheet, 8 px over the system's bar and at most 85% of the page.
        expect(menu.bottom, where).toBeCloseTo(page.height - insets.bottom - 8, 0);
        expect(menu.height, where).toBeLessThanOrEqual(page.height * 0.85 + 1);
        if (page.width < 480) {
          expect(menu.left, where).toBeCloseTo(insets.left + 8, 0);
          expect(menu.right, where).toBeCloseTo(page.width - insets.right - 8, 0);
        }
      }
  });

  test("a narrow window's open sheet hides the notices over it, so every row takes its press; closed, they show again until OK", () => {
    const { sheet, afterClose, remainingAfterOk } = measured.phoneHead;
    expect(sheet).toMatchObject({
      toasterHiddenUnderSheet: true,
      noticeHiddenUnderSheet: true,
      hiddenWhileOpen: [false, false],
    });
    expect(sheet.rows.length).toBeGreaterThanOrEqual(2);
    for (const row of sheet.rows) expect(row).toMatchObject({ hitRow: true, acted: true });
    expect(afterClose).toEqual([
      { visible: true, hasOk: true },
      { visible: true, hasOk: true },
    ]);
    expect(remainingAfterOk).toBe(0);
  });

  test("on its side, its keyboard up too, a full sheet scrolls as one, what is typed and its answers staying", () => {
    const { sized } = measured.shortSheets;
    expect(sized.map(({ height }: { height: number }) => height)).toEqual([360, 188]);
    const head = { folder: true, up: true, name: true, save: true };
    for (const { height, ...at } of sized) {
      // With the keyboard up its name and answer have the rows' room.
      expect(at.saving, `saving at ${height}`).toEqual({
        typing: head,
        scrolled: head,
        last: height === 360,
        scrolling: ["sheet"],
        reaches: true,
      });
      expect(at.refused, `a save that failed at ${height}`).toBe(true);
      // What it states scrolls over its foot, which stays.
      expect(at.answering, `a request at ${height}`).toMatchObject({
        typing: { send: true, cancel: true },
        scrolled: { send: true, cancel: true },
        last: true,
        scrolling: ["hand-card-thing"],
      });
      expect(at.entered, `a folder gone into at ${height}`).toBe(0);
      expect(at.searching, `searching at ${height}`).toMatchObject({
        typing: { search: true, row: true },
        last: true,
        scrolling: ["sheet"],
        reaches: true,
      });
      expect(at.picking, `picking at ${height}`).toMatchObject({
        typing: { search: true, row: true },
        scrolled: { search: true },
        last: true,
        scrolling: ["sheet"],
        reaches: true,
      });
      expect(at.filling, `filling at ${height}`).toMatchObject({
        typing: { field: true, create: true },
        scrolled: { create: true },
        last: true,
        scrolling: ["sheet"],
        reaches: true,
      });
    }
  });

  /** The page's own foot, over the system's bar. */
  const foot = () => measured.phoneBar.page.height - measured.phoneBar.insets.bottom;

  test("in the hand the mark is a circle at the foot of every page, in one place", () => {
    const { bars, home } = measured.phoneBar;
    expect(bars.both.mark).toMatchObject({ left: 12, width: 52, height: 52, bottom: foot() - 8 });
    for (const [name, bar] of Object.entries<Record<string, unknown>>(bars)) {
      expect(bar.mark, name).toEqual(bars.both.mark);
      expect(bar.marks, name).toBe(1);
    }
    expect(home.mark).toEqual(bars.both.mark);
  });

  test("the bar holds a field and an act, either alone, or neither, on the mark's line", () => {
    const { page, bars } = measured.phoneBar;
    const line = { top: bars.both.mark.top, height: 52 };
    expect(bars.both.field).toMatchObject({ ...line, left: 72, right: page.width - 72 });
    expect(bars.both.act).toMatchObject({ ...line, width: 52, right: page.width - 12 });
    expect(bars.field.field).toMatchObject({ ...line, left: 72, right: page.width - 12 });
    expect(bars.field.act).toBeUndefined();
    expect(bars.act.field).toBeUndefined();
    expect(bars.act.act).toMatchObject({ ...line, left: 72, right: page.width - 12 });
    expect(bars.neither).not.toHaveProperty("field");
    for (const name of ["both", "field", "act", "neither"]) {
      expect(bars[name].scrolls.bottom, name).toBeLessThanOrEqual(bars.both.mark.top - 8);
      expect(bars[name].fades, name).toBe(true);
    }
  });

  test("an act that is off says why over the bar", () => {
    const { said } = measured.phoneBar;
    expect(said.words).toBe("Nothing to commit yet");
  });

  test("the message box at rest is the bar's field; opened, it has the mark's room", () => {
    const { page, bars, typing, writing } = measured.phoneBar;
    const { mark, composer } = bars.talk;
    expect(composer).toMatchObject({ top: mark.top, height: 52, left: 72, right: page.width - 12 });
    expect(bars.talk.markShows).toBe(true);
    expect(writing.composer).toMatchObject({
      left: 12,
      right: page.width - 12,
      bottom: composer.bottom,
    });
    expect(writing.composer.height).toBeGreaterThan(52);
    expect(writing.markShows).toBe(false);
    expect(typing.field.left).toBe(12);
    expect(typing.markShows).toBe(false);
  });

  test("a box that takes no words says why whole, and a card over the box has the bar's width", () => {
    const { page, bars } = measured.phoneBar;
    expect(bars.blocked.composer).toMatchObject({ left: 72, right: page.width - 12 });
    expect(bars.blocked.composer.height).toBeGreaterThan(52);
    expect(bars.blocked.composer.bottom).toBe(bars.talk.composer.bottom);
    expect(bars.asks.card).toMatchObject({ left: 12, right: page.width - 12 });
    expect(bars.asks.card.bottom).toBeLessThanOrEqual(bars.asks.mark.top);
  });

  test("what home's search finds takes home's place, the best over the bar, five whole with the keyboard up", () => {
    const { page, insets, home, sized } = measured.phoneBar;
    const [, typing, onItsSide] = sized;
    const whole = ({ list, rows }: typeof home.search) =>
      rows.filter(
        (row: typeof list) => row.top >= list.top && row.bottom <= list.bottom && row.height >= 52,
      ).length;
    const { list, rows, field, homeShows, homeAfter } = home.search;
    expect(list).toMatchObject({ top: insets.top, left: 0, right: page.width });
    expect(list.bottom).toBeLessThanOrEqual(field.top);
    // Best first, drawn upwards, the list starting at it.
    expect(rows[0].bottom).toBe(list.bottom - 12);
    expect(rows[1].bottom).toBe(rows[0].top);
    for (const row of rows) expect(row.right).toBeLessThanOrEqual(page.width);
    expect(homeShows).toBe(false);
    expect(homeAfter).toBe(true);
    expect(whole(typing.home.search)).toBeGreaterThanOrEqual(5);
    expect(whole(onItsSide.home.search)).toBeGreaterThanOrEqual(1);
  });

  test("what home's search finds keeps its place while the keyboard moves the bar, and ends over it after", () => {
    const { list, field, risen } = measured.phoneBar.home.search;
    expect(risen.halfUp.field.top).toBeLessThan(field.top - 50);
    expect(risen.halfUp.list).toEqual(list);
    expect(risen.up.list.top).toBe(list.top);
    expect(risen.up.list.bottom).toBeLessThanOrEqual(risen.up.field.top);
    expect(risen.up.list.height).toBeGreaterThan(300);
  });

  test("home's tiles stay over the bar as its lines scroll, on its side in one row", () => {
    const { page, insets, home, sized } = measured.phoneBar;
    expect(home.field).toMatchObject({ top: home.mark.top, left: 72, right: page.width - 12 });
    expect(home.tiles).toHaveLength(10);
    expect(home.tiles[0].left).toBe(home.tiles[5].left);
    expect(home.tiles[9].bottom).toBeLessThanOrEqual(home.mark.top);
    expect(home.activity.bottom).toBeLessThanOrEqual(home.tiles[0].top);
    expect(home.heading.top).toBeGreaterThanOrEqual(insets.top);
    // Its counts are on the dots' line, over the first of what they count.
    expect(home.heading.top + home.heading.bottom).toBe(home.dots.top + home.dots.bottom);
    expect(home.activity.top).toBeGreaterThanOrEqual(home.heading.bottom);
    const [turned] = sized;
    expect(turned.home.mark).toMatchObject({ height: 44, bottom: turned.page.height - 8 });
    expect(new Set(turned.home.tiles.map((tile: { top: number }) => tile.top)).size).toBe(1);
    expect(turned.both.act).toMatchObject({
      height: 44,
      top: turned.both.mark.top,
      right: turned.page.width - turned.insets.right - 12,
    });
  });
});
