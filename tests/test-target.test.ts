import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { testTarget } from "../src/sdk/build/test-target.ts";
import { tempFolder } from "./temp-folder.ts";

test("matter-quark test runs a project named by its folder, and filters by any other folder", async () => {
  const repository = await tempFolder("test-target");
  await writeFile(join(repository, "package.json"), "{}");
  await mkdir(join(repository, "notes/test"), { recursive: true });
  await writeFile(join(repository, "notes/quark.json"), "{}");
  // A quark's folder and a repository's are projects.
  expect(await Effect.runPromise(testTarget(["notes", "saves"], repository))).toEqual({
    folder: join(repository, "notes"),
    filters: ["saves"],
  });
  expect(await Effect.runPromise(testTarget([repository], "/"))).toEqual({
    folder: repository,
    filters: [],
  });
  // A quark's test folder, a file or a pattern filters the tests of the project here.
  expect(await Effect.runPromise(testTarget(["notes/test"], repository))).toEqual({
    folder: repository,
    filters: ["notes/test"],
  });
  expect(await Effect.runPromise(testTarget(["--", "notes"], repository))).toEqual({
    folder: repository,
    filters: ["notes"],
  });
});

// Windows has no folder modes to take away.
test.skipIf(process.platform === "win32")(
  "matter-quark test fails on a folder it can't read, rather than run the tests here",
  async () => {
    const repository = await tempFolder("test-target-unread");
    await writeFile(join(repository, "package.json"), "{}");
    await mkdir(join(repository, "closed"));
    await chmod(join(repository, "closed"), 0o000);
    try {
      await expect(Effect.runPromise(testTarget(["closed"], repository))).rejects.toMatchObject({
        code: "EACCES",
      });
    } finally {
      await chmod(join(repository, "closed"), 0o755);
    }
  },
);
