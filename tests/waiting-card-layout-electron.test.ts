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

// Renderer geometry only: the card under the mark for another computer's
// ask, with its real styles, at 1440 and at a phone's width.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "the card for another computer's ask names its quark once and its computer whole, wide and at a phone's width; the conversation's words give way",
  async () => {
    const folder = await tempFolder("waiting-card-layout");
    const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
      .map(([name, value]) => `${name}:${value}`)
      .join(";");
    await build({
      entryPoints: ["tests/fixtures/waiting-card-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/waiting-card-layout/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    await writeFile(
      join(folder, "page.html"),
      `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body{margin:0}body{${theme};--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="page.js"></script>`,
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
    const line = output.split("\n").find((each) => each.startsWith("CARD "));
    expect(line).toBeDefined();
    const scenes = JSON.parse(line?.slice(5) ?? "null");
    expect(scenes).toHaveLength(6);
    for (const { width, computer, asks, words, title, who, on, about, inside } of scenes) {
      const scene = [width, computer, asks];
      // Code once, then the computer, then the thread: the computer is never cut.
      expect([...scene, words]).toEqual([
        ...scene,
        `Code ·\u00a0${computer} ·\u00a0Answer in two words: which computer are you on?`,
      ]);
      expect(title).toBe(`Code · ${computer} · Answer in two words: which computer are you on?`);
      // Nothing overlaps when it was asked, Code stays whole, and the thread's
      // words give way, still showing their start.
      expect([...scene, who.whole, on.whole, inside, about.shown > 40]).toEqual([
        ...scene,
        true,
        true,
        true,
        true,
      ]);
    }
    // One line wherever who asks and its computer fit beside a few letters of
    // the thread; a long name at a phone's width, alone or beside Previous,
    // Next and the count, wraps between its words and the thread goes under it.
    const lines = scenes.map(({ lines }: { lines: number }) => lines);
    expect(lines.slice(0, 4)).toEqual([1, 1, 1, 1]);
    for (const more of lines.slice(4)) expect(more).toBeGreaterThan(1);
  },
);
