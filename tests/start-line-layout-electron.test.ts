import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { pageHead } from "../scripts/page-head.ts";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

// A renderer layout check of the start's waiting lines at a phone's width,
// with the real startup HTML, components and CSS; no main graph or engine.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "as a phone's page starts, its three waiting lines stand at one place and read at a phone's size: the startup HTML's, the frame's, and Matter's agent starting",
  async () => {
    const folder = await tempFolder("start-line");
    await build({
      entryPoints: ["tests/fixtures/start-line/page.tsx"],
      outfile: join(folder, "page.js"),
      bundle: true,
      platform: "browser",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"', __MATTER_BUILD__: '"test"' },
      logLevel: "silent",
      loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
    });
    await build({
      entryPoints: ["tests/fixtures/start-line/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    const vars = `<style>html,body,#root{height:100%;margin:0}body{--matter-text-secondary:#999;--matter-text-faint:#888;--matter-window:#222;--matter-font:sans-serif}</style>`;
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css">${vars}<div id="root"></div><script src="page.js"></script>`,
    );
    // The startup HTML as Matter serves it, its scripts left out.
    const served = pageHead(await readFile("src/renderer/index.html", "utf8"));
    await writeFile(
      join(folder, "startup.html"),
      served.replace(/<script[\s\S]*?<\/script>/g, "").replace('"__IMPORT_MAP__"', ""),
    );
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(
      electron,
      [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: programEnv(process.env, {}),
      },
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
    const line = output.split("\n").find((each) => each.startsWith("LINES "));
    const { html, frame, agent, wide } = JSON.parse(line?.slice(6) ?? "null");
    // Fonts differ before Matter's styles load: a pixel or two either way.
    expect(Math.abs(html.top - frame.top)).toBeLessThanOrEqual(2);
    expect(agent.top).toBe(frame.top);
    expect(agent.middle).toBe(frame.middle);
    // Compact, each reads at 13 px; a desktop's wide window keeps its 11.
    expect([html.size, frame.size, agent.size]).toEqual(["13px", "13px", "13px"]);
    expect([wide.html.size, wide.agent.size]).toEqual(["11px", "11px"]);
  },
);
