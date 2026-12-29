import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import * as Effect from "effect/Effect";
import { describe, expect, test } from "vitest";
import { inspectHomeCommands } from "../src/server/about.ts";
import { tempFolder } from "./temp-folder.ts";

async function writeExecutable(file: string, content = "#!/bin/sh\n"): Promise<void> {
  await writeFile(file, content);
  if (process.platform !== "win32") await chmod(file, 0o755);
}

/** The cases that don't name a platform read this machine's files, so they
 * take its rule: a Windows file has no execute bit, and its launcher is `.cmd`. */
const platform = process.platform === "win32" ? "win32" : "linux";
const launcherName = (name: string) => (platform === "win32" ? `${name}.cmd` : name);

describe("inspectHomeCommands", () => {
  test("reports onPath when <home>/bin is on the login shell PATH", async () => {
    const dir = await tempFolder("about-commands-on-path");
    const binDir = join(dir, "bin");
    await mkdir(binDir, { recursive: true });
    await writeExecutable(join(binDir, launcherName("matter")));
    await writeExecutable(join(binDir, launcherName("matter-quark")));

    const result = await Effect.runPromise(inspectHomeCommands(dir, { path: binDir }, platform));

    expect(result).toEqual({
      binDir,
      platform,
      commands: [
        { name: "matter", status: "onPath", path: join(binDir, launcherName("matter")) },
        {
          name: "matter-quark",
          status: "onPath",
          path: join(binDir, launcherName("matter-quark")),
        },
      ],
    });
  });

  test.skipIf(process.platform === "win32")(
    "reports onPath with target when a PATH symlink points to Matter's launcher",
    async () => {
      const dir = await tempFolder("about-commands-symlink");
      const binDir = join(dir, "bin");
      const localBin = join(dir, "local-bin");
      await mkdir(binDir, { recursive: true });
      await mkdir(localBin, { recursive: true });
      await writeExecutable(join(binDir, "matter"));
      await writeExecutable(join(binDir, "matter-quark"));
      await symlink(join(binDir, "matter"), join(localBin, "matter"));

      const result = await Effect.runPromise(inspectHomeCommands(dir, { path: localBin }, "linux"));

      expect(result.commands).toEqual([
        {
          name: "matter",
          status: "onPath",
          path: join(localBin, "matter"),
          target: join(binDir, "matter"),
        },
        {
          name: "matter-quark",
          status: "notOnPath",
          launcher: join(binDir, "matter-quark"),
        },
      ]);
    },
  );

  test("reports shadowed when an earlier PATH entry resolves to a different executable", async () => {
    const dir = await tempFolder("about-commands-shadowed");
    const binDir = join(dir, "bin");
    const otherBin = join(dir, "other-bin");
    await mkdir(binDir, { recursive: true });
    await mkdir(otherBin, { recursive: true });
    await writeExecutable(join(binDir, launcherName("matter")));
    await writeExecutable(join(binDir, launcherName("matter-quark")));
    await writeExecutable(join(otherBin, launcherName("matter")));

    const result = await Effect.runPromise(
      inspectHomeCommands(dir, { path: [otherBin, binDir].join(delimiter) }, platform),
    );

    expect(result.commands).toEqual([
      {
        name: "matter",
        status: "shadowed",
        path: join(otherBin, launcherName("matter")),
        launcher: join(binDir, launcherName("matter")),
      },
      {
        name: "matter-quark",
        status: "onPath",
        path: join(binDir, launcherName("matter-quark")),
      },
    ]);
  });

  test("reports notOnPath and missing and forwards pathUnread", async () => {
    const dir = await tempFolder("about-commands-missing");
    const binDir = join(dir, "bin");
    const emptyBin = join(dir, "empty-bin");
    await mkdir(binDir, { recursive: true });
    await mkdir(emptyBin, { recursive: true });
    await writeExecutable(join(binDir, launcherName("matter")));

    const result = await Effect.runPromise(
      inspectHomeCommands(dir, { path: emptyBin, unread: "shell timed out" }, platform),
    );

    expect(result).toEqual({
      binDir,
      platform,
      pathUnread: true,
      commands: [
        { name: "matter", status: "notOnPath", launcher: join(binDir, launcherName("matter")) },
        {
          name: "matter-quark",
          status: "missing",
          launcher: join(binDir, launcherName("matter-quark")),
        },
      ],
    });
  });

  test("finds .cmd launchers on win32", async () => {
    const dir = await tempFolder("about-commands-win32");
    const binDir = join(dir, "bin");
    await mkdir(binDir, { recursive: true });
    await writeFile(join(binDir, "matter.cmd"), "@echo off\r\n");
    await writeFile(join(binDir, "matter-quark.cmd"), "@echo off\r\n");
    // The shell scripts beside them, which Windows doesn't run.
    await writeFile(join(binDir, "matter"), "#!/bin/sh\n");
    await writeFile(join(binDir, "matter-quark"), "#!/bin/sh\n");

    const result = await Effect.runPromise(
      inspectHomeCommands(dir, { path: binDir }, "win32", ".EXE;.CMD"),
    );

    expect(result.commands).toEqual([
      { name: "matter", status: "onPath", path: join(binDir, "matter.cmd") },
      { name: "matter-quark", status: "onPath", path: join(binDir, "matter-quark.cmd") },
    ]);
  });
});
