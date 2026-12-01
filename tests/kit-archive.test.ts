// The kit's archive as the system tar packs it: on a Mac, no file's extended
// attributes become `._` entries of their own (`kitArchiveArgs`).
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { kitArchiveArgs, packKitArchive } from "../src/installer/kit.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { systemTar } from "../src/sdk/commands.ts";
import { tempFolder } from "./temp-folder.ts";

test("on a Mac the kit is packed without its files' metadata, as pax with its names' bytes", () => {
  expect(kitArchiveArgs("darwin", "/staged", "/out/kit.tgz")).toEqual([
    "-czf",
    "/out/kit.tgz",
    "--format=pax",
    "--options",
    "hdrcharset=BINARY",
    "--no-mac-metadata",
    "-C",
    "/staged",
    ".",
  ]);
});

test("elsewhere the system tar is given no flag of the Mac's", () => {
  for (const platform of ["linux", "win32"] as const)
    expect(kitArchiveArgs(platform, "/staged", "/out/kit.tgz")).toEqual([
      "-czf",
      "/out/kit.tgz",
      "-C",
      "/staged",
      ".",
    ]);
});

test.skipIf(process.platform !== "darwin")(
  "a file carrying an extended attribute packs as itself alone, with no ._ entry beside it",
  async () => {
    const folder = await tempFolder("kit-archive");
    const staged = join(folder, "staged");
    await mkdir(join(staged, "lib"), { recursive: true });
    const file = join(staged, "lib", "encode.d.ts.map");
    await writeFile(file, '{"version":3,"sources":[]}');
    execFileSync("xattr", ["-w", "com.matter.kit-archive-test", "held", file]);
    const archive = join(folder, "kit.tgz");
    await Effect.runPromise(
      Effect.scoped(packKitArchive(staged, archive)).pipe(
        Effect.provideService(
          ProcessLedger,
          ledgerOf(() => () => {}),
        ),
      ),
    );
    const entries = execFileSync(systemTar(), ["-tzf", archive], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    expect(
      entries.filter((entry) => entry.split("/").some((name) => name.startsWith("._"))),
    ).toEqual([]);
    expect(entries).toContain("./lib/encode.d.ts.map");
  },
);
