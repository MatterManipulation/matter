import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { bundleMain, drawable, jsonLines, runElectron } from "./electron-page.ts";

describe.skipIf(!drawable)("an agent's page framed on a paired device", () => {
  let folder = "";
  let stop: (() => Promise<void>) | undefined;
  afterAll(async () => {
    await stop?.();
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  test("it says its own height as it grows and shrinks in its frame, passes on the wheel and Escape, and reaches nothing outside itself", async () => {
    folder = await mkdtemp(join(tmpdir(), "matter-framed-page-"));
    await bundleMain("tests/fixtures/framed-page/main.ts", join(folder, "main.cjs"));
    const output = await runElectron(
      [join(folder, "main.cjs"), `--user-data-dir=${join(folder, "electron")}`],
      {},
      (end) => {
        stop = end;
      },
    );
    expect(jsonLines(output)).toEqual([
      {
        short: { kind: "height", height: 120 },
        tall: { kind: "height", height: 900 },
        shrunk: { kind: "height", height: 80 },
        wheel: { kind: "wheel" },
        escaped: { kind: "escape" },
        reached: [],
        leaks: [],
      },
    ]);
  });
});
