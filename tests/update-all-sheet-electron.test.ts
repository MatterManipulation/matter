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

// Restart's sheet that updates several computers, with its real styles:
// it fits a wide window and a phone's width, dark and light, in each state.
// `UPDATE_ALL_SHOTS` names a folder for a shot of each.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "the sheet fits at 1440 and 360, dark and light: every line read, after Update, and a restart refused here",
  async () => {
    const folder = await tempFolder("update-all-sheet");
    const [dark, light] = appearanceSnapshot().themes.map((each) =>
      Object.entries(themeVariables(each.palette))
        .map(([name, value]) => `${name}:${value}`)
        .join(";"),
    );
    await build({
      entryPoints: ["tests/fixtures/update-all-sheet/page.tsx"],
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
      entryPoints: ["tests/fixtures/update-all-sheet/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html:root{--matter-motion-quick:0ms}html,body{margin:0}body{--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="page.js"></script>`,
    );
    const looks = JSON.stringify({
      dark: `${dark};--matter-font:sans-serif;--matter-font-mono:monospace`,
      light: `${light};--matter-font:sans-serif;--matter-font-mono:monospace`,
    });
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(
      electron,
      [
        ...sandbox,
        join(folder, "main.cjs"),
        join(folder, "page.html"),
        looks,
        process.env.UPDATE_ALL_SHOTS ?? "-",
      ],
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
    const line = output.split("\n").find((each) => each.startsWith("SHEET "));
    const scenes = JSON.parse(line?.slice(6) ?? "null");
    expect(scenes).toHaveLength(12);
    for (const { width, look, state, inside, sideways, lines, buttons } of scenes) {
      expect([width, look, state, inside, sideways]).toEqual([width, look, state, true, false]);
      if (state === "read") {
        expect(lines).toHaveLength(6);
        expect(buttons).toEqual(["Cancel", "Update"]);
      }
      if (state === "after") {
        expect(lines).toEqual([
          "studioUpdating…",
          "tower in the back roomStill on 2026.11.21.09. It has nothing to update to yet.",
          "miniNo answer: update it from its row if it didn't.",
          "laptopAlready up to date.",
          "old deskIts disk is too full for it.",
          "atticNot connected.",
        ]);
        expect(buttons).toEqual(["Close", "Restart now"]);
      }
      if (state === "refused") expect(buttons).toEqual(["Close"]);
    }
  },
  60_000,
);
