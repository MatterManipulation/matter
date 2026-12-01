import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// A renderer layout check of Matter's compact conversation in landscape with
// Subagents open and the message box focused, with real components and CSS.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "on a short compact page with the box focused, Subagents isn't drawn, the box takes its short form, and Send stays whole",
  async () => {
    const folder = await tempFolder("phone-composer-layout");
    await build({
      entryPoints: ["tests/fixtures/phone-composer-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/phone-composer-layout/main.ts"],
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
    const line = output.split("\n").find((each) => each.startsWith("LAYOUT "));
    expect(line, errors).toBeDefined();
    const { landscape, landscapeFocused, keyboard180, keyboard150, portraitFocused } = JSON.parse(
      line?.slice(7) ?? "null",
    );
    // Unfocused at 800x360: Subagents is drawn and the box keeps its regular height.
    expect(landscape.subagents).toBeGreaterThan(0);
    expect(landscape.sendInside).toBe(true);
    // Focused on a short page (800x360 and keyboard-up heights): Subagents isn't drawn,
    // the box takes its short form, and Send stays whole and tappable.
    expect(landscapeFocused.subagents).toBe(0);
    expect(landscapeFocused.boxHeight).toBeLessThan(landscape.boxHeight);
    for (const scene of [landscapeFocused, keyboard180, keyboard150]) {
      expect(scene.subagents).toBe(0);
      expect(scene.sendInside).toBe(true);
      expect(scene.sendHit).toBe(true);
      expect(scene.sendHeight).toBeGreaterThanOrEqual(40);
    }
    // Tall portrait page: focusing the box keeps Subagents visible.
    expect(portraitFocused.subagents).toBeGreaterThan(0);
    expect(portraitFocused.sendInside).toBe(true);
  },
);
