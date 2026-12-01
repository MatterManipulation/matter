import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { beforeAll, describe, expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { tempFolder } from "./temp-folder.ts";

/** Electron draws nothing on Linux without a display: run it under
 * `xvfb-run -a -s "-screen 0 1280x1024x24 -noreset"`. */
const drawable = process.platform !== "linux" || !!process.env.DISPLAY;
const electron = createRequire(import.meta.url)("electron") as string;
const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];

let main = "";
beforeAll(async () => {
  main = resolve("artifacts", "test", "page-downloads-main.cjs");
  await build({
    entryPoints: [resolve("tests/fixtures/page-downloads/main.ts")],
    outfile: main,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });
});

/** One run of Matter's page saving a copy, as `scenario` sets its session. */
async function saving(scenario: "bare" | "saved" | "frame", home: string) {
  const child = spawn(electron, [main, ...sandbox, `--user-data-dir=${join(home, "electron")}`], {
    env: { ...process.env, HOME_DIR: home, SCENARIO: scenario },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ended = new Promise<number | null>((done, reject) => {
    child.once("error", reject);
    child.once("close", done);
  });
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await ended;
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk: Buffer) => {
    out += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    err += chunk.toString();
  });
  const code = await ended;
  const line = out.split("\n").find((each) => each.startsWith("{"));
  if (code !== 0 || !line) throw new Error(`Electron ended ${code}: ${err.slice(-2000)}`);
  return JSON.parse(line);
}

describe.skipIf(!drawable)("a copy Matter's page saves, in Electron", () => {
  test("left to Electron, a copy from Matter's page starts and is never placed anywhere", async () => {
    const run = await saving("bare", await tempFolder("page-downloads-bare"));
    expect(run.savePath).toBe("");
  });

  test("Matter's page saves its copy into Downloads under a name no file there has, and says where it went", async () => {
    const home = await tempFolder("page-downloads-saved");
    const downloads = join(home, "Downloads");
    await mkdir(downloads);
    await writeFile(join(downloads, "bundle.zip"), "kept");
    const run = await saving("saved", home);
    expect(run.saved).toEqual({ name: "bundle (1).zip", path: join(downloads, "bundle (1).zip") });
    expect(await readFile(join(downloads, "bundle (1).zip"), "utf8")).toBe("zip bytes");
    expect(await readFile(join(downloads, "bundle.zip"), "utf8")).toBe("kept");
    expect((await readdir(downloads)).sort()).toEqual(["bundle (1).zip", "bundle.zip"]);
  });

  test("a file shown in a frame of Matter's page, sandboxed as the server serves it, saves nothing by starting a download of its own", async () => {
    const home = await tempFolder("page-downloads-frame");
    const downloads = join(home, "Downloads");
    await mkdir(downloads);
    const run = await saving("frame", home);
    expect(run.saved).toBeNull();
    expect(await readdir(downloads)).toEqual([]);
  });
});
