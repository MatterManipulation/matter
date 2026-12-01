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

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "Settings → About has no horizontal overflow or clipped controls at 390 px and 320 px",
  async () => {
    const folder = await tempFolder("about-layout");
    const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
      .map(([name, value]) => `${name}:${value}`)
      .join(";");

    await build({
      entryPoints: ["tests/fixtures/about-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/about-layout/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });

    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="page.css"><style>html,body,#root{height:100%;margin:0}body{${theme};--matter-font:sans-serif;--matter-font-mono:monospace;background:var(--matter-surface);color:var(--matter-text)}</style><div id="root"></div><script src="page.js"></script>`,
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

    const line = output.split("\n").find((l) => l.startsWith("ABOUT_LAYOUT "));
    expect(line).toBeDefined();
    const results = JSON.parse(line?.slice("ABOUT_LAYOUT ".length) ?? "[]") as {
      width: number;
      scenario: string;
      docOverflow: number;
      contentOverflow: number;
      contentHeight: number;
      clippedButtons: string[];
      clippedCards: number;
    }[];

    expect(results).toHaveLength(6);
    for (const row of results) {
      expect(row.docOverflow, `${row.width}px ${row.scenario} docOverflow`).toBe(0);
      expect(row.contentOverflow, `${row.width}px ${row.scenario} contentOverflow`).toBe(0);
      expect(row.clippedButtons, `${row.width}px ${row.scenario} clippedButtons`).toEqual([]);
      expect(row.clippedCards, `${row.width}px ${row.scenario} clippedCards`).toBe(0);
    }
    const default390 = results.find((r) => r.width === 390 && r.scenario === "default");
    expect(
      default390?.contentHeight ?? 9999,
      "390px default height ≤ ~2 screens (1688px)",
    ).toBeLessThanOrEqual(1688);
  },
);
