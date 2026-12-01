import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// Renderer geometry only: a window with a sidebar opened at a phone's
// width, under a frame that makes it a drawer there, with the real styles.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a sidebar opened too narrow to sit beside its page opens shut, from its first frame, and nothing slides; widened then, it eases open beside its page",
  async () => {
    const folder = await tempFolder("sidebar-layout");
    await build({
      entryPoints: ["tests/fixtures/sidebar-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/sidebar-layout/main.ts"],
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
      <style>html,body,#root{height:100%;margin:0}</style>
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
    const line = output.split("\n").find((each) => each.startsWith("SIDEBAR "));
    type Frame = { sidebar: number; moving: number };
    const { opened, widened }: { opened: Frame[]; widened: { eased: boolean; sidebar: number } } =
      JSON.parse(line?.slice(8) ?? "null");
    expect(opened).toHaveLength(12);
    for (const frame of opened) expect(frame).toEqual({ sidebar: 0, moving: 0 });
    // The window widened then, it eases open beside the page, as ever.
    expect(widened).toEqual({ eased: true, sidebar: 180 });
  },
);
