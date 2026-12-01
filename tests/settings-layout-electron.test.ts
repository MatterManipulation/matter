import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { themeVariables } from "../src/sdk/appearance.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

// Renderer geometry only: the actual tabs, settings rows and styles in a narrow pane.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a narrow Settings pane scrolls its tabs and sizes tool rows to their content",
  async () => {
    const folder = await tempFolder("settings-layout");
    const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
      .map(([name, value]) => `${name}:${value}`)
      .join(";");
    await build({
      entryPoints: ["tests/fixtures/settings-layout/page.tsx"],
      outfile: join(folder, "page.js"),
      bundle: true,
      platform: "browser",
      jsx: "automatic",
      alias: {
        "@matter/ui/host": resolve("src/ui/host.tsx"),
        "@matter/ui": resolve("src/ui/index.tsx"),
      },
      define: { "process.env.NODE_ENV": '"production"' },
      loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
      logLevel: "silent",
    });
    await build({
      entryPoints: ["tests/fixtures/settings-layout/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body,#root{height:100%;margin:0}body{${theme};--matter-font:sans-serif}.proof-columns{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));height:100%}</style><div id="root"></div><script src="page.js"></script>`,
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
    let output = "",
      errors = "";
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
    const line = output.split("\n").find((line) => line.startsWith("SETTINGS "));
    expect(line).toBeDefined();
    const result = JSON.parse(line?.slice(9) ?? "null");
    expect(result).toMatchObject({
      initial: { oneLine: true, overflows: true, centred: true, contentSized: true, before: 0 },
      chosen: { name: "Log", visible: true, scrolled: true, after: 0 },
      pressed: "Tools",
      tall: { natural: true },
    });
    expect(result.initial.after).toBeGreaterThan(0);
    expect(result.chosen.before).toBeGreaterThan(0);
    expect(result.initial.stripHeight).toBeGreaterThanOrEqual(result.initial.tabHeight);
    expect(result.tall.height).toBeCloseTo(result.initial.stripHeight, 0);
    // A page of another computer's in a narrow pane: what the page is stays
    // whole, and a long computer's name gives way, keeping its first letters.
    expect(result.narrowHead).toMatchObject({
      title: "Agent",
      titleWhole: true,
      nameCut: true,
      inside: true,
    });
    expect(result.narrowHead.nameShown).toBeGreaterThanOrEqual(40);
  },
);
