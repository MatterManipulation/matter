import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// Real Electron layout verification at desktop (1440x900) and phone (390x844):
// walks connected -> short drop (<2s) -> reconnecting -> unreachable -> back
// and asserts 0 px layout shift of content and message box, live-region
// announcements without focus theft, phone pill truncation order, and narrow
// desktop header with tabs + recording + back.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "away chrome transitions with zero layout shift on desktop and phone, preserves focus and live announcements, and keeps status unclipped in hard cases",
  async () => {
    const folder = await tempFolder("away-layout");
    await build({
      entryPoints: ["tests/fixtures/away-layout/page.tsx"],
      outfile: join(folder, "page.js"),
      bundle: true,
      platform: "browser",
      jsx: "automatic",
      alias: {
        "@matter/ui/host": resolve("src/ui/host.tsx"),
        "@matter/ui": resolve("src/ui/index.tsx"),
      },
      define: { "process.env.NODE_ENV": '"production"', __MATTER_RUNTIME__: '"tests"' },
      logLevel: "silent",
      loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
    });
    await build({
      entryPoints: ["tests/fixtures/away-layout/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="page.css">
      <style>html,body,#root{height:100%;margin:0}body{--matter-text:#d8dce4;--matter-text-secondary:#939aa8;--matter-text-strong:#fff;--matter-text-faint:#6b7280;--matter-window:#14161c;--matter-solid-window:#14161c;--matter-raised:#1d2028;--matter-border:#2d313d;--matter-border-subtle:#252934;--matter-glass-edge:#303544;--matter-warn:#e5a94c;--matter-accent:#6ea8fe;--compact-glass:rgba(28,31,39,0.92);--matter-font:sans-serif;--matter-font-display:sans-serif;--matter-font-mono:monospace}</style>
      <div id="root"></div><script src="page.js"></script>`,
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
    // A child a signal ended has no code: the signal says what ended it.
    const ended = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (done, fail) => {
        child.once("error", fail);
        child.once("exit", (code, signal) => done({ code, signal }));
      },
    );
    expect(ended, errors).toEqual({ code: 0, signal: null });
    const line = output.split("\n").find((each) => each.startsWith("LAYOUT "));
    const { desktop, phone, staged } = JSON.parse(line?.slice(7) ?? "null");

    // Desktop: zero shift across every phase; drop <2s shows nothing; live region announces & clears without stealing focus.
    for (const phase of [
      desktop.shortDrop,
      desktop.reconnecting,
      desktop.unreachable,
      desktop.trying,
      desktop.afterTry,
      desktop.back,
    ]) {
      expect(phase.transcriptTop).toBe(desktop.before.transcriptTop);
      expect(phase.transcriptHeight).toBe(desktop.before.transcriptHeight);
      expect(phase.boxTop).toBe(desktop.before.boxTop);
      expect(phase.boxHeight).toBe(desktop.before.boxHeight);
      expect(phase.sideways).toBe(false);
    }
    expect(desktop.shortDrop.statusText).toBeNull();
    // Reconnecting uses Matter's stepped WorkingDots (one moving sign, zero pulsing dot).
    expect(desktop.reconnecting).toMatchObject({
      statusState: "reconnecting",
      statusText: "Reconnecting",
      workingDots: 1,
      pulseDots: 0,
      live: "Reconnecting to Laptop…",
      focusedTag: "TEXTAREA",
    });
    expect(desktop.unreachable).toMatchObject({
      statusState: "unreachable",
      statusText: "Not reachableTry now",
      live: "Laptop isn't reachable.",
      focusedTag: "TEXTAREA",
      statusInsideHeader: true,
    });
    // Adjacent badge and Try now share height and vertical alignment in the unified capsule.
    expect(
      Math.abs(desktop.unreachable.badgeHeight - desktop.unreachable.tryRect.height),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(desktop.unreachable.badgeTop - desktop.unreachable.tryRect.top),
    ).toBeLessThanOrEqual(1);
    expect(desktop.popoverText).toContain("Check Matter there and Tailscale on both.");
    expect(desktop.popoverAfterEsc).toBe(false);
    // Pressing Try now keeps focus on Try now, holds exact width, shows busy dots, and announces the failed try.
    expect(desktop.trying).toMatchObject({
      statusState: "unreachable",
      tryBusy: true,
      focusedClass: "away-chrome-try",
      live: "Reconnecting to Laptop…",
    });
    expect(
      Math.abs(desktop.trying.statusWidth - desktop.unreachable.statusWidth),
    ).toBeLessThanOrEqual(0.5);
    expect(desktop.afterTry).toMatchObject({
      statusState: "unreachable",
      tryBusy: false,
      focusedClass: "away-chrome-try",
      live: "Laptop still isn't reachable.",
    });
    expect(
      Math.abs(desktop.afterTry.statusWidth - desktop.unreachable.statusWidth),
    ).toBeLessThanOrEqual(0.5);
    expect(desktop.back).toMatchObject({
      statusText: null,
      live: "Laptop is back.",
      focusedTag: "TEXTAREA",
    });
    // Narrow desktop headers (900, 640, 520, 420px) with 3 tabs + recording + away + back: zero item overlaps.
    expect(desktop.narrow900.overlaps).toEqual([]);
    expect(desktop.narrow900.outOfHeader).toEqual([]);
    expect(desktop.narrow900.sideways).toBe(false);
    for (const narrow of [desktop.narrow640, desktop.narrow520, desktop.narrow420]) {
      expect(narrow.overlaps).toEqual([]);
      expect(narrow.outOfHeader).toEqual([]);
      expect(narrow.sideways).toBe(false);
      expect(narrow.tryVisible).toBe(false);
      expect(narrow.recWidth).toBeLessThanOrEqual(20);
      expect(narrow.activeTabVisibleWidth).toBeGreaterThanOrEqual(100);
    }
    // 640px keeps full "Not reachable ?" badge while 520px and 420px shrink badge to its dot.
    expect(desktop.narrow640.badgeWidth).toBeGreaterThan(80);
    expect(desktop.narrow520.badgeWidth).toBeLessThanOrEqual(32);
    expect(desktop.narrow420.badgeWidth).toBeLessThanOrEqual(32);
    expect(desktop.narrow420Popover.text).toContain("Check Matter there and Tailscale on both.");
    expect(desktop.narrow420Popover.hasTry).toBe(true);

    // Phone: 0 px shift of content, box, pill leading edge, AND title x across EVERY state.
    for (const phase of [
      phone.shortDrop,
      phone.reconnecting,
      phone.unreachable,
      phone.trying,
      phone.afterTry,
      phone.back,
    ]) {
      expect(phase.transcriptTop).toBe(phone.before.transcriptTop);
      expect(phase.transcriptHeight).toBe(phone.before.transcriptHeight);
      expect(phase.boxTop).toBe(phone.before.boxTop);
      expect(phase.boxHeight).toBe(phone.before.boxHeight);
      expect(phase.pillLeft).toBe(phone.before.pillLeft);
      expect(phase.pillWidth).toBe(phone.before.pillWidth);
      expect(phase.titleX).toBe(phone.before.titleX);
      expect(phase.sideways).toBe(false);
    }
    // Compact 640px pill also moves 0 px.
    expect(phone.c640Unreachable.pillLeft).toBe(phone.c640Before.pillLeft);
    expect(phone.c640Unreachable.titleX).toBe(phone.c640Before.titleX);
    expect(phone.shortDrop.statusText).toBeNull();
    expect(phone.reconnecting).toMatchObject({
      statusState: "reconnecting",
      statusText: "Reconnecting",
      workingDots: 1,
      pulseDots: 0,
      live: "Reconnecting to Laptop…",
      focusedTag: "TEXTAREA",
    });
    expect(phone.unreachable).toMatchObject({
      statusState: "unreachable",
      statusText: "Not reachable",
      pillAwayBg: "rgba(0, 0, 0, 0)",
      live: "Laptop isn't reachable.",
      focusedTag: "TEXTAREA",
    });
    expect(phone.unreachable.tryRect.width).toBeGreaterThanOrEqual(44);
    expect(phone.unreachable.tryRect.height).toBeGreaterThanOrEqual(40);
    expect(phone.sheetAdvice).toBe("Not reachable. Check Matter there and Tailscale on both.");
    // Pairwise zero-intersection inside phone pill at 320, 360, and 390 px; center tap on Try now at 320 px tries.
    for (const pillCheck of [phone.pill390, phone.pill360, phone.pill320]) {
      expect(pillCheck.intersections, `${pillCheck.width}px`).toEqual([]);
      expect(pillCheck.tryCenterHitsTry, `${pillCheck.width}px`).toBe(true);
      expect(pillCheck.pillFits, `${pillCheck.width}px`).toBe(true);
      expect(pillCheck.sideways, `${pillCheck.width}px`).toBe(false);
      expect(pillCheck.tryRect.width, `${pillCheck.width}px`).toBeGreaterThanOrEqual(44);
      expect(pillCheck.tryRect.height, `${pillCheck.width}px`).toBeGreaterThanOrEqual(40);
    }
    expect(phone.try320).toEqual({
      tries: 1,
      sheetOpen: false,
      state: "unreachable",
      tryBusy: true,
    });
    expect(phone.trying).toMatchObject({
      statusState: "unreachable",
      tryBusy: true,
      live: "Reconnecting to Laptop…",
    });
    expect(phone.afterTry).toMatchObject({
      statusState: "unreachable",
      tryBusy: false,
      live: "Laptop still isn't reachable.",
    });
    expect(phone.back).toMatchObject({
      statusText: null,
      live: "Laptop is back.",
      focusedTag: "TEXTAREA",
    });
    expect(phone.keyboard).toMatchObject({
      sendInside: true,
      boxHeight: phone.before.boxHeight,
    });

    // Phone pill with long names: zero intersections, stays clear of screen edges, status shrinks to its dot, Try now stays whole.
    expect(phone.longPill).toMatchObject({
      pillFits: true,
      dotOnly: true,
      computerCut: true,
      tryCut: false,
      tryCenterHitsTry: true,
      intersections: [],
      sideways: false,
    });
    expect(phone.longPill.pillLeft).toBeGreaterThanOrEqual(60);
    expect(phone.longPill.placeVisible).toBeGreaterThanOrEqual(96);
    expect(phone.longPill.awayWidth).toBeLessThanOrEqual(26);
    expect(phone.longPill.tryRect.width).toBeGreaterThanOrEqual(44);
    expect(phone.longPill.tryRect.height).toBeGreaterThanOrEqual(40);

    // Real Chromium IndexedDB keeps staged attachment bytes across a page reload and deletes them on remove.
    expect(staged).toEqual({
      afterReload: { name: "spec.txt", text: "kept in indexeddb" },
      afterRemove: null,
    });
  },
  60_000,
);
