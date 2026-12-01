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
  "on a computer the Subagents line rests on the box, and the list it opens is one piece with the box and never scrolls sideways",
  async () => {
    const folder = await tempFolder("subagents-layout");
    await build({
      entryPoints: ["tests/fixtures/subagents-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/subagents-layout/main.ts"],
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
    const line = output.split("\n").find((each) => each.startsWith("LAYOUT "));
    expect(line, errors).toBeDefined();
    type Read = Record<"left" | "right" | "top" | "bottom" | "height", number> &
      Record<"ground" | "line" | "border", string>;
    type Strip = Record<"card" | "row" | "box", Read>;
    const read = JSON.parse(line?.slice(7) ?? "null") as Record<
      "folded" | "opened" | "foldedAgain",
      Strip
    > &
      Record<
        "running" | "endedOpen",
        Record<"scrollWidth" | "clientWidth" | "scrollHeight" | "clientHeight", number>
      >;
    const { folded, opened, foldedAgain, running, endedOpen } = read;
    // One line, with no card and no border, just over the box.
    for (const { card, row, box } of [folded, foldedAgain]) {
      expect([card.height, row.height]).toEqual([32, 32]);
      expect([card.border, row.border]).toEqual(["0px", "0px"]);
      expect(card.ground).toBe("rgba(0, 0, 0, 0)");
      expect(box.top - card.bottom).toBeGreaterThanOrEqual(0);
      expect(box.top - card.bottom).toBeLessThanOrEqual(8);
    }
    // Open, the box's edge and ground, and nothing between them.
    const { card, box } = opened;
    expect(Math.abs(box.top - card.bottom)).toBeLessThanOrEqual(0.5);
    expect([card.left, card.right]).toEqual([box.left, box.right]);
    expect([card.line, card.ground]).toEqual([box.line, box.ground]);
    expect(running.scrollWidth).toBe(running.clientWidth);
    // Nor down with room for every row, however its rings stand.
    expect(running.scrollHeight).toBe(running.clientHeight);
    expect(endedOpen.scrollWidth).toBe(endedOpen.clientWidth);
  },
);
