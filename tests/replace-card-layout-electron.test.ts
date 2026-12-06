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

// Renderer geometry only: the card replacing a quark with the person's own
// version, with its real styles.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "the replace card names each allowed action that stays on whole, above Replace, at 320, 390 and 1280",
  async () => {
    const folder = await tempFolder("replace-card-layout");
    await build({
      entryPoints: ["tests/fixtures/replace-card-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/replace-card-layout/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    const [{ palette }] = appearanceSnapshot().themes;
    const theme = Object.entries(themeVariables(palette))
      .map(([name, value]) => `${name}:${value}`)
      .join(";");
    const page = join(folder, "page.html");
    await writeFile(
      page,
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body{margin:0}body{${theme};--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="page.js"></script>`,
    );
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(electron, [...sandbox, join(folder, "main.cjs"), page], {
      stdio: ["ignore", "pipe", "pipe"],
      env: programEnv(process.env, {}),
    });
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
    const line = output.split("\n").find((each) => each.startsWith("CARD "));
    const scenes = JSON.parse(line?.slice(5) ?? "[]");
    expect(scenes).toHaveLength(6);
    for (const { name, scene: _scene, keeps, text, ...drawn } of scenes) {
      // Every title, in full, in the words drawn.
      for (const title of keeps)
        expect([name, text]).toEqual([name, expect.stringContaining(`“${title}”`)]);
      // Never clamped, wholly in view and uncovered, above Replace, which stays pressable.
      expect([name, drawn]).toEqual([
        name,
        {
          found: true,
          clamped: false,
          whole: true,
          uncovered: true,
          above: true,
          replace: true,
          sideways: false,
        },
      ]);
    }
  },
);
