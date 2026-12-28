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
// phone menu geometry — all in a single Electron launch.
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
    expect(s.portrait3.waitingTop).toBeGreaterThanOrEqual(54 + 26);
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
    expect(s.landscapeKeyboard.waitingTop).toBeGreaterThanOrEqual(24);
    expect(s.landscapeKeyboard.waitingTop).toBeLessThan(54 + 24);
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

  test("on a phone every menu keeps clear of the system's bars and opens by its button, and the agent's picker has the height under the pill with what is picked in view", () => {
    const { insets, sized } = measured.phoneMenus;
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
      for (const at of [foot, start]) {
        expect(at.sheet.top, where).toBeGreaterThanOrEqual(at.pill.bottom);
        expect(at.sheet.top - at.pill.bottom, where).toBeLessThanOrEqual(16);
        expect(at.pickedSeen, where).toBe(true);
        expect(at.whole, where).toBeGreaterThanOrEqual(page.height > 480 ? 5 : 2);
      }
      if (page.height > 480)
        expect(foot.box.top - foot.sheet.bottom, where).toBeLessThanOrEqual(60);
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
  });
});
