// The person's zoom of Matter's page in a real Electron: its keys zoom it
// wherever the focus is and whatever page is drawn in it, and it is kept
// across a look change, a load and a restart, the density multiplying it.
// The same menu's Quit key, Cmd+Q on a Mac and Ctrl+Q elsewhere, asks Quit.
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

const electron = createRequire(import.meta.url)("electron") as string;
const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];

interface Said {
  step: string;
  page: number;
  guest: number;
  firstPaint: number;
}

const run = (main: string, env: Record<string, string>) =>
  new Promise<Said[]>((done, failed) => {
    const child = spawn(electron, [...sandbox, main], {
      env: programEnv(process.env, env),
      stdio: ["ignore", "pipe", "inherit"],
    });
    onTestFinished(() => void child.kill("SIGKILL"));
    let text = "";
    child.stdout.on("data", (chunk) => {
      text += chunk;
    });
    child.once("close", (code) => {
      const said = text.split("\n").filter((line) => line.startsWith("{"));
      if (code === 0) done(said.map((line) => JSON.parse(line) as Said));
      else failed(new Error(`The fixture ended (${code}): ${text}`));
    });
  });

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "the person's zoom is Matter's page's alone, by its keys, and stays theirs",
  async () => {
    const folder = await tempFolder("matter-zoom");
    const main = join(folder, "main.cjs");
    await build({
      entryPoints: ["tests/fixtures/matter-zoom/main.ts"],
      outfile: main,
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    const userData = join(folder, "electron");
    const home = join(folder, "home");
    const env = { ZOOM_USER_DATA: userData, ZOOM_HOME: home };
    const first = await run(main, env);
    const step = (name: string, page: number) => ({ step: name, page, guest: 2 });
    expect(
      first.slice(0, 11).map(({ step: name, page, guest }) => ({ step: name, page, guest })),
    ).toEqual([
      { step: "opened", page: 1, guest: 1 },
      step("in, from its own field", 1.1),
      step("Plus, from the guest", 1.2),
      step("=, from the guest", 1.31),
      step("numadd, from the guest", 1.44),
      step("-, from the guest", 1.31),
      step("numsub, from the guest", 1.2),
      step("0, from the guest", 1),
      step("Plus, from the guest", 1.1),
      step("num0, from the guest", 1),
      step("Plus, from the guest", 1.1),
    ]);
    expect(first.slice(11).map(({ step: name, page }) => [name, page])).toEqual([
      ["a look change", 1.1],
      ["loaded again", 1.1],
      ["compact", 0.99],
      ["actual size in compact", 0.9],
      ["in, in compact", 0.99],
      ["Quit's key asks Quit", 0.99],
    ]);
    // The home keeps zoom beside density; Chromium writes no per-origin copy.
    const saved = JSON.parse(await readFile(join(home, "appearance.json"), "utf8"));
    expect(saved.density).toBe("compact");
    expect(saved.zoom).toBeCloseTo(0.5, 4);
    const prefsFile = join(userData, "Preferences");
    const prefs = JSON.parse(await readFile(prefsFile, "utf8").catch(() => "{}"));
    expect(prefs.partition?.per_host_zoom_levels).toBeUndefined();
    // Even a stale Chromium per-origin zoom in Preferences neither paints first nor overrides the home.
    await writeFile(
      prefsFile,
      JSON.stringify({
        ...prefs,
        partition: { per_host_zoom_levels: { "1": { matter: 3.8017840169239308 } } },
      }),
    );
    const second = await run(main, { ...env, ZOOM_AGAIN: "1" });
    expect(second[0]?.firstPaint).toBe(0.99);
    expect(second.map(({ step: name, page }) => [name, page])).toEqual([
      ["opened again", 0.99],
      ["comfortable again", 1.1],
    ]);
  },
);
