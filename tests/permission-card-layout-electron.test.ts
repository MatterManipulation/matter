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

/** Where the pictures go when a person asks for them; none otherwise. */
const SHOTS = process.env.PERMISSION_CARD_SHOTS ?? "";

// Renderer geometry only: Matter's card turning an allowed action on, with a
// long call and an action that covers many tools, with its real styles.
test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "Matter's card turning an action on fits at 320, 390 and 1280, dark and light: one box scrolls at most, its answers stay in view and uncovered",
  async () => {
    const folder = await tempFolder("permission-card-layout");
    await build({
      entryPoints: ["tests/fixtures/permission-card-layout/page.tsx"],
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
      entryPoints: ["tests/fixtures/permission-card-layout/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    const pages = await Promise.all(
      appearanceSnapshot().themes.map(async ({ palette }, at) => {
        const theme = Object.entries(themeVariables(palette))
          .map(([name, value]) => `${name}:${value}`)
          .join(";");
        const page = join(folder, `page-${at}.html`);
        await writeFile(
          page,
          `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body{margin:0}body{${theme};--matter-font:sans-serif;--matter-font-mono:monospace}</style><div id="root"></div><script src="page.js"></script>`,
        );
        return page;
      }),
    );
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(electron, [...sandbox, join(folder, "main.cjs"), SHOTS, ...pages], {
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
    expect(scenes).toHaveLength(42);
    for (const each of scenes) {
      const { name, scene, width, card, viewport, sideways, scrolling, answers, leftOut } = each;
      if (scene === "endings") continue;
      // The card inside the window, nothing of the page scrolling sideways.
      expect([name, card.left >= 0, card.right <= viewport.width, sideways]).toEqual([
        name,
        true,
        true,
        false,
      ]);
      // A one-line call's card is small at a desktop's width.
      if (width === 1280 && scene === "waiting-one")
        expect([name, card.height <= 245]).toEqual([name, true]);
      // What a long call's card doesn't list is said in full, with nothing pressed.
      if (scene.startsWith("waiting-long")) expect([name, leftOut]).toEqual([name, true]);
      // Its content scrolls in one box at most: the answers never scroll away.
      expect([name, scrolling.length <= 1]).toEqual([name, true]);
      // Keep off first, then the yes, both in view and pressable where they are drawn.
      expect([name, ...answers.map(({ label }: { label: string }) => label)]).toEqual([
        name,
        "Keep off",
        scene === "waiting-asks" ? "Turn on" : "Turn on and do this",
      ]);
      for (const { label, inView, uncovered } of answers)
        expect([name, label, inView, uncovered]).toEqual([name, label, true, true]);
    }
  },
);
