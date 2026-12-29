import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { bundleMain, drawable, jsonLines, runElectron } from "./electron-page.ts";
import { tempFolder } from "./temp-folder.ts";

let main = "";
beforeAll(async () => {
  main = resolve("artifacts", "test", "page-downloads-main.cjs");
  await bundleMain("tests/fixtures/page-downloads/main.ts", main);
});

/** One run of Matter's page saving a copy, as `scenario` sets its session. */
async function saving(scenario: "saved" | "frame", home: string) {
  const args = [main, `--user-data-dir=${join(home, "electron")}`];
  const [run] = jsonLines(await runElectron(args, { HOME_DIR: home, SCENARIO: scenario }));
  return run;
}

describe.skipIf(!drawable)("a copy Matter's page saves, in Electron", () => {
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
