import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { identityOf } from "../src/contract/quark-identity.ts";
import { loadInstalledQuarks, removeQuark } from "./home.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { installerOn, type TestInstaller } from "./installer-services.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A promise and what settles it. */
function gate<T = void>() {
  let open = (_value: T) => {};
  const opened = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** A folder holding the smallest quark that builds, under `id`. */
async function quarkFolder(root: string, id: string): Promise<string> {
  const folder = join(root, id);
  await mkdir(join(folder, "src"), { recursive: true });
  await writeFile(
    join(folder, "quark.json"),
    JSON.stringify({
      id,
      title: id,
      description: "Install probe.",
      version: "1.0.0",
      kit: "2026.11.30.05",
    }),
  );
  await writeFile(
    join(folder, "src/index.ts"),
    `import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
export default defineQuark({ services: [], start: Effect.succeed([]) });`,
  );
  return folder;
}

const renamed = async (folder: string, id: string) => {
  const file = join(folder, "quark.json");
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), id }));
};

test("a folder that comes to hold another quark while its build waits for the kit installs nothing", async () => {
  const root = await tempFolder("install-target");
  const home = join(root, "home");
  const folder = await quarkFolder(root, "alpha");
  const kit = gate<string>();
  const building = gate();
  const installer: TestInstaller = installerOn({
    home,
    ...buildEnvironment,
    packages: kit.opened,
    installed: () => loadInstalledQuarks(home),
    changed: () => {
      if (installer.progress.length) building.open();
    },
  });
  cleanups.push(() => installer.stop());
  const installing = installer.installFolder(folder, { by: "person" });
  // Read as alpha and building: it waits for the kit, as on a first start.
  await building.opened;
  await renamed(folder, "beta");
  kit.open(buildEnvironment.packages);
  await expect(installing).rejects.toMatchObject({ code: "QUARK_CHANGED" });
  expect(await loadInstalledQuarks(home)).toEqual([]);
});

test("a folder's update that waited its turn installs over the same installation, and nothing once that was removed", async () => {
  const root = await tempFolder("install-target");
  const home = join(root, "home");
  const folder = await quarkFolder(root, "alpha");
  // Each change to the registry waits here, when the test holds it.
  let held: Promise<void> | undefined;
  let reached = () => {};
  /** Who asked for each build that started. */
  const built: string[] = [];
  const building = new Set<string>();
  const installer: TestInstaller = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
    changed: () => {
      for (const { id, by } of installer.progress) {
        if (!building.has(id)) built.push(by);
        building.add(id);
      }
    },
    commit: async (write) => {
      reached();
      await held;
      return write();
    },
  });
  cleanups.push(() => installer.stop());
  const installedNow = async () => {
    const [quark] = await loadInstalledQuarks(home);
    if (!quark) throw new Error("Nothing installed");
    return quark;
  };
  /** Two updates asked one after the other: the first held as it stores, the second waiting behind it. */
  const twoUpdates = async (version: string) => {
    const file = join(folder, "quark.json");
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), version }));
    const storing = gate();
    const release = gate();
    reached = storing.open;
    held = release.opened;
    const first = installer.installFolder(folder, { by: "person" });
    await storing.opened;
    // Asked now, over what is installed now; built once the first has ended.
    const asked = await installer.prepareFolder(folder, { by: "agent" });
    const second = asked.install(new AbortController().signal);
    return { first, second, release: release.open };
  };
  await installer.installFolder(folder, { by: "person" });
  const original = await installedNow();

  // The first's own install moved the package on: the second still updates that installation.
  built.length = 0;
  const both = await twoUpdates("1.1.0");
  both.release();
  expect([(await both.first).version, (await both.second).version]).toEqual(["1.1.0", "1.1.0"]);
  expect(built).toEqual(["person", "agent"]);
  const updated = await installedNow();
  expect(updated.installation).toBe(original.installation);
  expect(updated.revision).not.toBe(original.revision);

  // Removed while both waited: neither brings it back as a new installation,
  // and the one still waiting its turn is refused before it builds.
  built.length = 0;
  const gone = await twoUpdates("1.2.0");
  await removeQuark(home, identityOf(updated));
  gone.release();
  await expect(gone.first).rejects.toMatchObject({ code: "QUARK_CHANGED" });
  await expect(gone.second).rejects.toMatchObject({ code: "QUARK_CHANGED" });
  expect(built).toEqual(["person"]);
  expect(await loadInstalledQuarks(home)).toEqual([]);
});
