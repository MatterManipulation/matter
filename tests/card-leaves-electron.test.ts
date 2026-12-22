import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// A renderer layout check of a card over the message box going, with real
// components and CSS; no main graph or engine.
// At device scales 1 and 3 (as a phone's) in a single Electron boot: where
// the view is placed lands on a whole device pixel, so nothing in view moves by one.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a card over the box that goes moves nothing in view, nor does a row that comes and goes at once after it; the agent's next words fill its room (device scales 1 and 3)",
  async () => {
    const folder = await tempFolder("card-leaves");
    await build({
      entryPoints: ["tests/fixtures/card-leaves/page.tsx"],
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
      entryPoints: ["tests/fixtures/card-leaves/main.ts"],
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
      <style>html,body,#root{height:100%;margin:0}body{--matter-text:#ccc;--matter-text-secondary:#999;--matter-text-strong:#fff;--matter-text-faint:#888;--matter-window:#222;--matter-font:sans-serif;--matter-font-mono:monospace}</style>
      <div id="root"></div><script src="page.js"></script>`,
    );
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(
      electron,
      [
        ...sandbox,
        "--force-device-scale-factor=1",
        join(folder, "main.cjs"),
        join(folder, "page.html"),
      ],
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
    const line = output.split("\n").find((line) => line.startsWith("LAYOUT "));
    const runs = JSON.parse(line?.slice(7) ?? "null");
    for (const scale of [1, 3] as const) {
      const { dpr, asked, gone, settled, flickered, down, more, drag } = runs[scale];
      expect(dpr).toBe(scale);
      expect(asked.card).toBe(true);
      expect(gone.card).toBe(false);
      // The dock shrank by the card, and the rows in view stayed where they were.
      expect(gone.dock).toBeGreaterThan(asked.dock + 40);
      // Still means within half a device pixel: the layout engine places finer
      // than a device pixel (1/64 px), and which of the compositor's and the
      // page's scroll positions is read first can differ by a step or two of
      // that, which crosses no pixel and nobody sees.
      const still = (now: number, before: number) =>
        expect(Math.abs(now - before)).toBeLessThan(0.5 / scale);
      still(gone.answer, asked.answer);
      still(gone.question, asked.question);
      still(settled.answer, asked.answer);
      // A row drawn at the end and gone the next frame, before the view followed it, moves nothing.
      still(flickered.answer, asked.answer);
      // Scrolled down as far as it goes, the view moves by the room's spare
      // pixel or two, no more, and the room stays: the row is still kept.
      expect(down.room).toBe(flickered.room);
      expect(down.room).toBeGreaterThan(40);
      expect(down.top - flickered.top).toBeGreaterThanOrEqual(0);
      expect(down.top - flickered.top).toBeLessThanOrEqual(2);
      expect(flickered.answer - down.answer).toBeCloseTo(down.top - flickered.top, 3);
      // The agent's next words fill the room it left and end above the box.
      expect(more.next).toBeLessThanOrEqual(more.dock);
      expect(more.next).toBeGreaterThan(more.dock - 60);
      // Dragged up by the scrollbar's thumb, let go before the drag's scroll
      // is reported, as a word comes: the glide stops, and the view is where
      // the person put it in the next frame.
      expect(drag.before - drag.top).toBeGreaterThan(200);
      still(drag.stepped, drag.top);
    }
  },
);
