import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// The message box drawn in Chromium with its real CSS, under a mouse in a
// wide window, then compact, then under a finger.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "under a mouse in a wide window the message box rests at one line and its controls, grows to nine lines, and holds its controls, a chip and Stop whole; compact or under a finger it keeps its two lines",
  async () => {
    const folder = await tempFolder("composer-layout");
    await build({
      entryPoints: ["tests/fixtures/composer-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/composer-layout/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body,#root,.app-root{height:100%;margin:0}html{--matter-text:#ccc;--matter-text-secondary:#999;--matter-text-strong:#fff;--matter-text-faint:#888;--matter-window:#222;--matter-raised:#2a2a2a;--matter-accent:#5af;--matter-on-accent:#000;--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="page.js"></script>`,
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
    const line = output.split("\n").find((each) => each.startsWith("BOX "));
    const { rest, running, file, two, long, compact, finger } = JSON.parse(
      line?.slice(4) ?? "null",
    );
    // One line of 22 px and its padding, then the controls' row close under it.
    expect(rest).toEqual({
      box: 78,
      field: 26,
      between: 4,
      act: 29,
      inside: true,
      subagentsAbove: true,
    });
    expect(running).toEqual(rest);
    // A chip's row goes above the line, which keeps its height.
    expect(file).toMatchObject({ field: 26, between: 4, inside: true, subagentsAbove: true });
    expect(file.box).toBeGreaterThan(rest.box);
    // The words grow a line at a time, to nine as before.
    expect(two).toMatchObject({ box: 100, field: 48, inside: true });
    expect(long).toMatchObject({ field: 9 * 22 + 4, inside: true, subagentsAbove: true });
    // A compact page and a finger keep two lines and their larger controls.
    for (const scene of [compact, finger]) {
      expect(scene.field).toBe(48);
      expect(scene.act).toBeGreaterThanOrEqual(32);
    }
  },
);
