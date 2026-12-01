import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// A renderer layout check of what waits over the message box, with real
// components and CSS; no main graph or engine.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a card's title is whole in a narrow pane with whose under it, a call's late line moves no button, and a helper's name never hides the tool",
  async () => {
    const folder = await tempFolder("pending-layout");
    await build({
      entryPoints: ["tests/fixtures/pending-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/pending-layout/main.ts"],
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
    const { before, after } = JSON.parse(line?.slice(7) ?? "null");
    // Narrow: the title whole on the lines it needs, whose under it.
    expect(before.narrow).toMatchObject({ cut: false, whoseUnder: true });
    expect(before.narrow.lines).toBeGreaterThan(1);
    // Wide: one line, whose beside it, as before.
    expect(before.wide).toEqual({ lines: 1, cut: false, whoseUnder: false, whoseBeside: true });
    // The approval reads as before its line, then as its line, its buttons where they were.
    expect(before).toMatchObject({ title: "Use Projects", aside: null });
    expect(after).toMatchObject({
      title: "Move Matter test from Backlog to Testing",
      aside: "Projects · Edit a project",
    });
    expect(after.allow).toEqual(before.allow);
    // A helper's long task never pushes the tool off its line: whole beside
    // it at 760, whole under it at 360.
    expect(before.helperWide).toEqual({
      text: "Projects · Edit a project",
      whole: true,
      inside: true,
      under: false,
    });
    expect(before.helperNarrow).toEqual({
      text: "Projects · Edit a project",
      whole: true,
      inside: true,
      under: true,
    });
  },
);
