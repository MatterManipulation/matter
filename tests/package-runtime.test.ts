import { chmod, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { PACKAGE_EPOCH, packageRuntime, recordRuntime } from "../src/installer/package-runtime.ts";
import { QUARK_FILE } from "../src/sdk/build/source-manifest.ts";
import { tempFolder } from "./temp-folder.ts";

const built = { id: "notes", title: "Notes", views: { main: { title: "Main" } } };
const read = async (folder: string) => JSON.parse(await readFile(join(folder, QUARK_FILE), "utf8"));

test("a package's runtime is the epoch and what Matter's build resolved, both", () => {
  // vitest.config.ts gives the build's part as "tests".
  expect(packageRuntime()).toBe(`${PACKAGE_EPOCH} tests`);
});

test("recording a runtime changes that one field of the built quark.json, over the one it had", async () => {
  const folder = await tempFolder("runtime");
  await writeFile(join(folder, QUARK_FILE), JSON.stringify({ ...built, runtime: "1 before" }));
  await Effect.runPromise(recordRuntime(folder, "2 asked"));
  expect(await read(folder)).toEqual({ ...built, runtime: "2 asked" });
  // With none named, this Matter's own.
  await Effect.runPromise(recordRuntime(folder));
  expect(await read(folder)).toEqual({ ...built, runtime: packageRuntime() });
});

test("a folder with no quark.json isn't given one that says it was built", async () => {
  const folder = await tempFolder("runtime");
  await expect(Effect.runPromise(recordRuntime(folder, "2 asked"))).rejects.toMatchObject({
    cause: { code: "ENOENT" },
  });
  expect(await readdir(folder)).toEqual([]);
});

// Root writes a file whatever its mode says.
test.skipIf(process.getuid?.() === 0)(
  "a quark.json that can't be written fails the record, and keeps the runtime it had",
  async () => {
    const folder = await tempFolder("runtime");
    const before = JSON.stringify({ ...built, runtime: "1 before" });
    await writeFile(join(folder, QUARK_FILE), before);
    await chmod(join(folder, QUARK_FILE), 0o444);
    await expect(Effect.runPromise(recordRuntime(folder, "2 asked"))).rejects.toThrow();
    expect(await readFile(join(folder, QUARK_FILE), "utf8")).toBe(before);
  },
);
