import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { pageHead } from "../scripts/page-head.ts";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// A renderer layout check with emulated --matter-inset-* values in a real
// window: ground fills edge-to-edge while chrome, text, overlays and the
// pairing screen keep clear of bars and cutouts across portrait, landscape,
// gesture/3-button navigation and keyboard-up heights.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "art fills to every edge while compact chrome, text, overlays and pairing clear --matter-inset-*",
  async () => {
    const folder = await tempFolder("phone-insets");
    await build({
      entryPoints: ["tests/fixtures/phone-insets/page.tsx"],
      outfile: join(folder, "page.js"),
      bundle: true,
      platform: "browser",
      jsx: "automatic",
      alias: {
        "@matter/ui/host": resolve("src/ui/host.tsx"),
        "@matter/ui": resolve("src/ui/index.tsx"),
      },
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
      loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
    });
    await build({
      entryPoints: ["tests/fixtures/phone-insets/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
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
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(
      electron,
      [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")],
      { stdio: ["ignore", "pipe", "pipe"], env: programEnv(process.env, {}) },
    );
    onTestFinished(() => {
      if (child.exitCode === null) child.kill();
    });
    let output = "";
    let errors = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      errors += String(chunk);
    });
    const code = await new Promise<number | null>((done, fail) => {
      child.once("error", fail);
      child.once("exit", done);
    });
    expect(code, errors).toBe(0);
    const line = output.split("\n").find((each) => each.startsWith("INSETS "));
    expect(line, errors).toBeDefined();
    const s = JSON.parse(line?.slice(7) ?? "null");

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
    expect(s.landscapeLeft.paletteLeft).toBeGreaterThanOrEqual(26);
    expect(s.landscapeLeft.paletteRight).toBeLessThanOrEqual(800 - 48);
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
    // Search shows at least two hits, and the waiting card uses the hidden title row's room.
    expect(s.landscapeKeyboard.headerHidden).toBe(true);
    expect(s.landscapeKeyboard.transcriptTop).toBeGreaterThanOrEqual(24);
    expect(s.landscapeKeyboard.composerLeft).toBeGreaterThanOrEqual(26);
    expect(s.landscapeKeyboard.composerRight).toBeLessThanOrEqual(800 - 48);
    expect(s.landscapeKeyboard.composerBottom).toBeLessThanOrEqual(156);
    expect(s.landscapeKeyboard.paletteTop).toBeGreaterThanOrEqual(24);
    expect(s.landscapeKeyboard.paletteBottom).toBeLessThanOrEqual(156);
    expect(s.landscapeKeyboard.paletteVisibleRows).toBeGreaterThanOrEqual(2);
    expect(s.landscapeKeyboardShort.paletteTop).toBeGreaterThanOrEqual(24);
    expect(s.landscapeKeyboardShort.paletteBottom).toBeLessThanOrEqual(147);
    expect(s.landscapeKeyboardShort.paletteVisibleRows).toBeGreaterThanOrEqual(2);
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
  },
);
