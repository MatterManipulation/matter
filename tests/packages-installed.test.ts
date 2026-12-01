import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { packagesInstalled } from "../src/installer/build.ts";
import { tempFolder } from "./temp-folder.ts";

/** A folder whose package.json asks for `asks`, with `has` in its node_modules. */
async function folderWith(
  asks: Record<string, Record<string, string>>,
  has: readonly string[],
  { lockfile = true, npmRecord = false } = {},
): Promise<string> {
  const folder = await tempFolder("packages-installed");
  await writeFile(join(folder, "package.json"), JSON.stringify(asks));
  if (lockfile) await writeFile(join(folder, "package-lock.json"), "{}");
  for (const name of has) await mkdir(join(folder, "node_modules", name), { recursive: true });
  if (npmRecord) {
    await mkdir(join(folder, "node_modules"), { recursive: true });
    await writeFile(join(folder, "node_modules", ".package-lock.json"), "{}");
  }
  return folder;
}

test("a folder's packages are installed once each one it needs is there, dev tooling included", async () => {
  const asks = { dependencies: { word: "1.0.0" }, devDependencies: { "@scope/tool": "1.0.0" } };
  expect(
    await Effect.runPromise(packagesInstalled(await folderWith(asks, ["word", "@scope/tool"]))),
  ).toBe(true);
  expect(await Effect.runPromise(packagesInstalled(await folderWith(asks, ["word"])))).toBe(false);
  expect(await Effect.runPromise(packagesInstalled(await folderWith(asks, [])))).toBe(false);
  // With no package.json there is nothing to install.
  expect(await Effect.runPromise(packagesInstalled(await tempFolder("packages-installed")))).toBe(
    true,
  );
});

test("an optional package that is missing is installed, unless npm installed there and left it out", async () => {
  const asks = { optionalDependencies: { extra: "1.0.0" } };
  // A fresh checkout: nothing was installed, so npm installs what this system takes.
  expect(await Effect.runPromise(packagesInstalled(await folderWith(asks, [])))).toBe(false);
  expect(await Effect.runPromise(packagesInstalled(await folderWith(asks, ["extra"])))).toBe(true);
  // npm's own record of an install: it left the package out, as one for another system.
  expect(
    await Effect.runPromise(packagesInstalled(await folderWith(asks, [], { npmRecord: true }))),
  ).toBe(true);
  // With no lockfile nothing can install it, and its absence is the quark's to handle.
  expect(
    await Effect.runPromise(packagesInstalled(await folderWith(asks, [], { lockfile: false }))),
  ).toBe(true);
  // One the folder needs is never left out, whatever npm recorded.
  const both = { dependencies: { word: "1.0.0" }, ...asks };
  expect(
    await Effect.runPromise(packagesInstalled(await folderWith(both, [], { npmRecord: true }))),
  ).toBe(false);
  // Named as a dependency too, it is optional, as npm reads it; named as dev
  // tooling too, the build needs it, as npm installs it.
  const twice = { dependencies: { extra: "1.0.0" }, ...asks };
  expect(
    await Effect.runPromise(packagesInstalled(await folderWith(twice, [], { npmRecord: true }))),
  ).toBe(true);
  const tooling = { devDependencies: { extra: "1.0.0" }, ...asks };
  expect(
    await Effect.runPromise(packagesInstalled(await folderWith(tooling, [], { npmRecord: true }))),
  ).toBe(false);
});
