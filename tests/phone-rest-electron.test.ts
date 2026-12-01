import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// A renderer layout check of a phone's conversation, with real components and
// CSS and a finger's own taps: its box at rest, open, and closed again, and
// the list over the page.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a phone's message box rests as one line, opens at a touch, closes as the person leaves it, and the conversation holds its place; a list fills the screen",
  async () => {
    const folder = await tempFolder("phone-rest");
    await build({
      entryPoints: ["tests/fixtures/phone-rest/page.tsx"],
      outfile: join(folder, "page.js"),
      bundle: true,
      platform: "browser",
      jsx: "automatic",
      alias: { "@matter/ui": resolve("src/ui/index.tsx") },
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
      loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
    });
    await build({
      entryPoints: ["tests/fixtures/phone-rest/main.ts"],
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
      <style>html,body,#root,.app-root{height:100%;margin:0}body{--matter-text:#ccc;--matter-text-secondary:#999;--matter-text-strong:#fff;--matter-text-faint:#888;--matter-window:#222;--matter-raised:#2a2a2a;--matter-accent:#5af;--matter-on-accent:#000;--matter-font:sans-serif;--matter-font-mono:monospace}</style>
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
    const code = await new Promise<number | null>((done, fail) => {
      child.once("error", fail);
      child.once("exit", done);
    });
    expect(code, errors).toBe(0);
    const line = output.split("\n").find((each) => each.startsWith("REST "));
    expect(line, errors).toBeDefined();
    const scene = JSON.parse(line?.slice(5) ?? "null");
    // At rest: one line, Send beside it, nothing else of the box.
    expect(scene.rest).toMatchObject({ open: false, usage: false, send: true, focused: false });
    expect(scene.rest.boxHeight).toBeLessThanOrEqual(56);
    expect(scene.rest.atEnd).toBe(true);
    // The pill's glass, with no blur of its own; whole where a card is tucked behind it.
    expect(scene.rest).toMatchObject({ boxGlass: "none", boxClear: true });
    expect(scene.card).toMatchObject({ boxGlass: "none", boxClear: false });
    // What is brought into view keeps clear of the box and of the fade over it.
    expect(scene.rest.clears).toBe(`${scene.rest.dock + 24}px`);
    // What a message carried stays in its column at any width, its name cut short.
    for (const { chips } of scene.carried) {
      expect(chips).toHaveLength(2);
      for (const chip of chips) {
        expect(chip).toMatchObject({ inside: true, cut: true, dots: "ellipsis" });
        expect(chip.wide).toBeLessThanOrEqual(240);
      }
      expect(chips.some((chip: { ends: number }) => chip.ends === 0)).toBe(true);
    }
    // Touched, all of it, the words ready to take the keys and the end still in view above it.
    expect(scene.open).toMatchObject({ open: true, usage: true, send: true, focused: true });
    expect(scene.open.boxHeight).toBeGreaterThan(scene.rest.boxHeight + 30);
    expect(scene.open.boxBottom).toBe(scene.rest.boxBottom);
    expect(scene.open.gap).toBe(scene.rest.gap);
    expect(scene.keyboard).toMatchObject({ open: true, focused: true, gap: scene.rest.gap });
    // The keyboard dismissed, one line again, with nothing left under the last row.
    expect(scene.keyboardGone).toEqual(scene.rest);
    // Reading back, what is read stays where it is.
    expect(scene.readingOpen.open).toBe(true);
    expect(scene.readingClosed.open).toBe(false);
    expect(scene.readingOpen.readTop).toBe(scene.reading.readTop);
    expect(scene.readingClosed.readTop).toBe(scene.reading.readTop);
    // A card answered leaves the last row where it was, over an open box too.
    expect(scene.cardOpen.gap).toBe(scene.card.gap);
    expect(scene.cardGone.room).toBeGreaterThan(0);
    expect(scene.cardGoneClosed).toMatchObject({ open: false, room: 0, gap: scene.rest.gap });
    // A draft's first words, and Send from the line.
    expect(scene.draftOpen.boxHeight).toBeGreaterThan(scene.open.boxHeight);
    expect(scene.draft).toMatchObject({ open: false, boxHeight: scene.rest.boxHeight });
    expect(scene.draft.field.scroll).toBe(0);
    expect(scene.sentFromLine.open).toBe(false);
    expect(scene.running).toMatchObject({ open: false, stop: true, send: false });
    expect(scene.stopped.open).toBe(false);
    // A box that takes no words opens at a touch on its line too.
    expect(scene.blocked.open).toBe(false);
    expect(scene.blockedOpen.usage).toBe(true);
    // The list is the page, not a drawer beside a strip of it.
    expect(scene.list).toMatchObject({ listWidth: 360, listShown: true, listOver: true });
    expect(scene.landscape.boxHeight).toBeLessThanOrEqual(56);
    // Tilted and back, the end stays in view above the box, with no room left under it.
    for (const tilt of [scene.tilt1, scene.tilt2, scene.tilt3])
      expect(tilt).toMatchObject({ open: false, room: 0, atEnd: true, gap: scene.upright.gap });
    for (const tilt of [scene.tilt1Back, scene.tilt2Back, scene.tilt3Back])
      expect(tilt).toEqual(scene.upright);
    expect(scene.openTilted).toMatchObject({ open: true, atEnd: true });
    expect(scene.openTiltedBack).toMatchObject({ open: true, atEnd: true, room: 0 });
    // The open thread's own row closes the list and leaves the thread as it is.
    expect(scene.pickedAtEnd).toMatchObject({ listShown: false, gap: scene.upright.gap });
    expect(scene.picked).toMatchObject({ listShown: false, readTop: scene.beforePick.readTop });
    // Stop stands where Send stands, and nothing moves as a turn starts and ends.
    for (const each of [scene.turn, scene.turnDraft, scene.idleDraft])
      expect([each.glyphLeft, each.actRight]).toEqual([scene.idle.glyphLeft, scene.idle.actRight]);
    expect(scene.stoppedTwice).toMatchObject({ open: false, sends: scene.turnDraft.sends });
    expect(scene.sentLater.sends).toBe(scene.turnDraft.sends + 1);
    expect(scene.turnDraft).toMatchObject({ stop: true, send: false });
    // A question with the keyboard up has the room the open box doesn't need: an option and
    // most of the next, where a whole box left 1.4.
    expect(scene.question.options).toBeGreaterThan(1.7);
    expect(scene.addMenu.menuRows).not.toEqual([]);
    for (const height of scene.addMenu.menuRows) expect(height).toBeGreaterThanOrEqual(44);
  },
);
