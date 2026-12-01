import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { writeHomeLaunchers } from "../src/installer/launchers.ts";
import { KIT_PACKAGES } from "../src/sdk/build/kit-packages.ts";
import { readyFor, SNAPSHOT_READY } from "../src/sdk/build/snapshot-path.ts";

/** Places `<home>/bin/matter` and `<home>/bin/matter-quark` backed by this
 * run's built kit commands, as `prepareKit` places them, so tests run the
 * real launchers without unpacking the full kit archive. */
export async function installHomeLaunchers(home: string) {
  const snapshot = join(home, "kit", "test");
  const packages = join(snapshot, "node_modules");
  const sdk = join(packages, "@matter", "sdk");
  await mkdir(join(sdk, "dist"), { recursive: true });
  // Where `prepareKit` writes the private Node tools the launchers put first on PATH.
  await mkdir(join(snapshot, "bin"));
  await writeFile(join(snapshot, SNAPSHOT_READY), readyFor("kit"));
  await cp(resolve("src/sdk/package.json"), join(sdk, "package.json"));
  await cp(resolve("src/sdk/dist/matter.mjs"), join(sdk, "dist", "matter.mjs"));
  await cp(resolve("src/sdk/dist/matter-quark.mjs"), join(sdk, "dist", "matter-quark.mjs"));
  const linkKind = process.platform === "win32" ? "junction" : "dir";
  for (const { name } of KIT_PACKAGES) {
    if (name === "@matter/sdk") continue;
    const target = join(packages, name);
    await mkdir(dirname(target), { recursive: true });
    await symlink(resolve("node_modules", name), target, linkKind);
  }
  await Effect.runPromise(
    writeHomeLaunchers(home, packages, process.execPath, join(snapshot, "bin")),
  );
  return {
    snapshot,
    packages,
    matter: join(home, "bin", process.platform === "win32" ? "matter.cmd" : "matter"),
    matterQuark: join(
      home,
      "bin",
      process.platform === "win32" ? "matter-quark.cmd" : "matter-quark",
    ),
  };
}
