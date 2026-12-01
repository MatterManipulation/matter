import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// A renderer layout check, with real components and CSS; no main graph or engine.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "the picker stays above Scroll to end; finished cards show one or two lines and return focus",
  async () => {
    const folder = await tempFolder("conversation-layout");
    await build({
      entryPoints: ["tests/fixtures/conversation-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/conversation-layout/main.ts"],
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
      <style>html,body,#root{height:100%;margin:0}body{--matter-text:#ccc;--matter-text-secondary:#999;--matter-text-strong:#fff;--matter-raised:#222;--matter-solid-window:#222;--matter-font:sans-serif;--matter-font-mono:monospace}</style>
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
    const line = output.split("\n").find((line) => line.startsWith("LAYOUT "));
    expect(line).toBeDefined();
    expect(JSON.parse(line?.slice(7) ?? "null")).toMatchObject({
      pickerAbovePill: true,
      focusWasMark: true,
      focusReturned: true,
      shortCard: {
        lines: 1,
        ownerAbove: true,
        muted: true,
        clamped: false,
        prefixLines: 1,
        prefixWhole: true,
        actionsCentred: true,
      },
      longCard: {
        lines: 2,
        ownerAbove: true,
        muted: true,
        clamped: true,
        prefixLines: 2,
        prefixWhole: true,
        actionsCentred: true,
      },
    });
  },
);
