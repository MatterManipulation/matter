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

// Renderer geometry only: the agent picker under a finger at a phone's size,
// upright and on its side, with its real styles.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "at a phone's size under a finger the agent picker takes the room the screen has, keeps Effort in sight, raises no keyboard and has 40 px tabs",
  async () => {
    const folder = await tempFolder("picker-layout");
    const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
      .map(([name, value]) => `${name}:${value}`)
      .join(";");
    await build({
      entryPoints: ["tests/fixtures/picker-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/picker-layout/main.ts"],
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
    const line = output.split("\n").find((each) => each.startsWith("PICKER "));
    expect(line).toBeDefined();
    const { upright, keyboard, side, short } = JSON.parse(line?.slice(7) ?? "null");
    // Inside the page each time.
    for (const { height, ...shown } of [upright, keyboard, side, short])
      for (const each of Object.values(shown) as { top: number; bottom: number }[]) {
        expect(each.top).toBeGreaterThanOrEqual(0);
        expect(each.bottom).toBeLessThanOrEqual(height);
      }
    // Upright: Claude's models have the room the screen has, and every
    // effort is in sight beside them, with no scrolling; Codex's eight show
    // five at least. Nothing overprints Plan.
    expect(upright.opened.models.seen).toBeGreaterThanOrEqual(3);
    expect(upright.opened.effort).toEqual({ rows: 5, seen: 5 });
    expect(upright.opened).toMatchObject({ paneAboveFoot: true, planHit: true, fastMode: true });
    expect(upright.looking.models.seen).toBeGreaterThanOrEqual(5);
    // Upright with keyboard up at 360px: Plan is never overprinted, and while
    // search holds words Effort and Fast mode aren't drawn so models show.
    expect(keyboard.opened).toMatchObject({
      paneAboveFoot: true,
      planHit: true,
      fastMode: true,
      effortShown: true,
    });
    expect(keyboard.searched).toMatchObject({
      paneAboveFoot: true,
      planHit: true,
      fastMode: false,
      effortShown: false,
      effort: { seen: 0 },
    });
    expect(keyboard.searched.models.seen).toBeGreaterThanOrEqual(1);
    expect(keyboard.cleared).toMatchObject({
      paneAboveFoot: true,
      planHit: true,
      fastMode: true,
      effortShown: true,
    });
    expect(keyboard.cleared.effort.rows).toBe(5);
    // On its side it takes the height there is: several models in sight,
    // and the efforts beside them.
    expect(side.opened.models.seen).toBeGreaterThanOrEqual(3);
    expect(side.opened.effort.seen).toBeGreaterThanOrEqual(3);
    // Opened by a finger, the focus stays where it was, so no keyboard rises;
    // each of the rail's five tabs is a 40 px target, the rail scrolling where
    // the picker is shorter than they are.
    expect(short.opened.height).toBeLessThan(222);
    expect(short.opened.tabCount).toBe(5);
    for (const [name, shown] of Object.entries({
      upright: upright.opened,
      looking: upright.looking,
      side: side.opened,
      short: short.opened,
    }))
      expect([name, shown.focusMoved, shown.tabs]).toEqual([name, false, true]);
  },
);
