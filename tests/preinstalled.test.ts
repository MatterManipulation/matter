import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import {
  type InstalledQuark,
  idTakenError,
  packageHash,
  InstalledQuarks as Registry,
} from "../src/home/registry.ts";
import { installPreinstalledQuarks } from "../src/installer/preinstalled.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import type { ConfirmationInput } from "../src/sdk/confirmations.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { agentRemovals } from "../src/server/agent-removals.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { unmoved } from "../src/unmoved.ts";
import { confirmationsOf } from "./confirmations-of.ts";
import { installQuark, loadInstalledQuarks, removeQuark, setQuarkEnabled } from "./home.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { installerOn, runInstaller } from "./installer-services.ts";
import { writePackage } from "./package-fixture.ts";
import { loadedOn, snapshotOn } from "./quarks-snapshot.ts";
import { tempFolder } from "./temp-folder.ts";

/** A Matter that ships one quark, `sample`, and the home it starts on. */
async function fixture() {
  const root = await tempFolder("preinstalled");
  const home = join(root, "home");
  const directory = join(root, "preinstalled");
  const packagePath = join(directory, "sample");
  await writePackage(packagePath, { id: "sample", title: "Sample" });
  await writeFile(join(directory, "index.json"), JSON.stringify(["sample"]));
  return { root, home, directory, packagePath, run: runInstaller(home) };
}

async function installedSample(home: string): Promise<InstalledQuark> {
  const [installed] = await loadInstalledQuarks(home);
  if (installed?.manifest.id !== "sample") throw new Error("Sample isn't installed");
  return installed;
}

test("a start installs what Matter ships, from Matter, and the next start changes nothing", async () => {
  const { home, directory, run } = await fixture();
  expect(await run(installPreinstalledQuarks(directory))).toEqual([]);
  expect(await installedSample(home)).toMatchObject({
    source: { kind: "matter" },
    enabled: true,
  });
  const registry = await readFile(join(home, "installed.json"), "utf8");
  expect(await run(installPreinstalledQuarks(directory))).toEqual([]);
  expect(await readFile(join(home, "installed.json"), "utf8")).toBe(registry);
});

test("a quark Matter comes with can't be removed, by the person or an agent, who isn't asked", async () => {
  const { home, directory, run } = await fixture();
  await run(installPreinstalledQuarks(directory));
  const { revision, installation } = await installedSample(home);
  await expect(removeQuark(home, { id: "sample", revision, installation })).rejects.toMatchObject({
    code: "QUARK_COMES_WITH_MATTER",
  });
  const asked: string[] = [];
  const remove = agentRemovals({
    home,
    installed: unmoved(() => loadInstalledQuarks(home)),
    remove: (target, source) =>
      unmoved(async () => {
        await run(Registry.use((quarks) => quarks.remove(target, source)));
        return { ok: true as const, quarks: { installed: [], building: [], failed: [] } };
      }),
  });
  const confirmations = confirmationsOf((input: ConfirmationInput) => {
    asked.push(input.title);
    return { waiting: true, outcome: Promise.resolve({ decision: "confirmed" as const }) };
  });
  expect(
    await Effect.runPromise(
      remove({ quark: "sample" }, {}).pipe(Effect.provideService(Confirmations, confirmations)),
    ),
  ).toMatchObject({
    ok: false,
    code: "QUARK_COMES_WITH_MATTER",
  });
  expect(asked).toEqual([]);
  expect(await installedSample(home)).toMatchObject({ source: { kind: "matter" } });
});

test("nothing installed from elsewhere replaces it, not even an install meant to replace", async () => {
  const { root, home, directory, run } = await fixture();
  await run(installPreinstalledQuarks(directory));
  const own = join(root, "own");
  await writePackage(own, { id: "sample", title: "My sample" });
  await expect(installQuark(home, own)).rejects.toMatchObject({ code: "QUARK_COMES_WITH_MATTER" });
  await expect(installQuark(home, own, { replace: () => Effect.void })).rejects.toMatchObject({
    code: "QUARK_COMES_WITH_MATTER",
  });
  expect(await installedSample(home)).toMatchObject({
    manifest: { title: "Sample" },
    source: { kind: "matter" },
  });
});

test("it can be turned off, and a changed package updates it in place, still off", async () => {
  const { home, directory, packagePath, run } = await fixture();
  await run(installPreinstalledQuarks(directory));
  await setQuarkEnabled(home, "sample", false);
  const before = await installedSample(home);
  await writePackage(packagePath, { id: "sample", title: "Sample", version: "2.0.0" });
  expect(await run(installPreinstalledQuarks(directory))).toEqual([]);
  const after = await installedSample(home);
  expect(after).toMatchObject({
    manifest: { version: "2.0.0" },
    source: { kind: "matter" },
    installation: before.installation,
    enabled: false,
  });
  expect(after.revision).not.toBe(before.revision);
});

test("a quark Matter no longer ships goes as it starts, and its data stays", async () => {
  const { home, directory, run } = await fixture();
  await run(installPreinstalledQuarks(directory));
  const data = quarkDataDir(home, "sample");
  await mkdir(data, { recursive: true });
  await writeFile(join(data, "kept.json"), "{}");
  await writeFile(join(directory, "index.json"), "[]");
  expect(await run(installPreinstalledQuarks(directory))).toEqual([]);
  expect(await loadInstalledQuarks(home)).toEqual([]);
  expect(await readFile(join(data, "kept.json"), "utf8")).toBe("{}");
});

test("a package damaged since it was installed is installed again as Matter starts", async () => {
  const { home, directory, run } = await fixture();
  await run(installPreinstalledQuarks(directory));
  const before = await installedSample(home);
  await rm(join(before.directory, QUARK_PACKAGE.renderer));
  expect(await run(installPreinstalledQuarks(directory))).toEqual([]);
  const after = await installedSample(home);
  expect(after).toMatchObject({ revision: before.revision, installation: before.installation });
  expect(await Effect.runPromise(packageHash(after.directory))).toBe(before.revision);
});

test("an ID installed from elsewhere before is left as it is, and the Quarks page says why", async () => {
  const { root, home, directory, run } = await fixture();
  const own = join(root, "own");
  await writePackage(own, { id: "sample", title: "My sample" });
  await installQuark(home, own);
  const registry = await readFile(join(home, "installed.json"), "utf8");
  const problems = await run(installPreinstalledQuarks(directory));
  expect(problems).toMatchObject([{ code: "PREINSTALLED_ID_TAKEN" }]);
  expect(await readFile(join(home, "installed.json"), "utf8")).toBe(registry);
  expect((await snapshotOn(home, problems)).preinstalledProblems).toEqual(problems);
  const { revision, installation } = await installedSample(home);
  await removeQuark(home, { id: "sample", revision, installation });
  expect(await run(installPreinstalledQuarks(directory))).toEqual([]);
  expect(await installedSample(home)).toMatchObject({ source: { kind: "matter" } });
});

test("a failed install shows on the Quarks page, and the next start tries again", async () => {
  const { home, directory, packagePath, run } = await fixture();
  await rename(packagePath, `${packagePath}.saved`);
  const problems = await run(installPreinstalledQuarks(directory));
  expect(problems).toMatchObject([{ code: "PREINSTALLED_INSTALL_FAILED" }]);
  const snapshot = await snapshotOn(home, problems);
  expect(snapshot.installed).toEqual([]);
  expect(snapshot.preinstalledProblems).toEqual(problems);
  await rename(`${packagePath}.saved`, packagePath);
  expect(await run(installPreinstalledQuarks(directory))).toEqual([]);
  expect(await loadInstalledQuarks(home)).toHaveLength(1);
});

test("a failed update keeps the installed quark, says why, and the next start tries again", async () => {
  const { home, directory, packagePath, run } = await fixture();
  await run(installPreinstalledQuarks(directory));
  const before = await installedSample(home);
  await writePackage(packagePath, { id: "other", title: "Other" });
  expect(await run(installPreinstalledQuarks(directory))).toMatchObject([
    { code: "PREINSTALLED_UPDATE_FAILED" },
  ]);
  expect(await installedSample(home)).toMatchObject({ revision: before.revision });
  await writePackage(packagePath, { id: "sample", title: "Sample", version: "2.0.0" });
  expect(await run(installPreinstalledQuarks(directory))).toEqual([]);
  expect(await installedSample(home)).toMatchObject({
    manifest: { version: "2.0.0" },
    installation: before.installation,
  });
});

test("one quark that fails doesn't keep another from installing", async () => {
  const { home, directory, run } = await fixture();
  await writeFile(join(directory, "index.json"), JSON.stringify(["missing", "absent", "sample"]));
  const problems = await run(installPreinstalledQuarks(directory));
  expect(problems).toMatchObject([
    { code: "PREINSTALLED_INSTALL_FAILED" },
    { code: "PREINSTALLED_INSTALL_FAILED" },
  ]);
  // Two that fail alike stay two, each with its own report.
  expect(problems[0]?.report).not.toBe(problems[1]?.report);
  expect(await loadInstalledQuarks(home)).toMatchObject([{ manifest: { id: "sample" } }]);
});

test("an unreadable shipped index fails without hiding or blocking installed quarks", async () => {
  const { home, directory, run } = await fixture();
  await run(installPreinstalledQuarks(directory));
  await writeFile(join(directory, "index.json"), "{}");
  const problem = await run(installPreinstalledQuarks(directory)).then(() => undefined, problemOf);
  expect(problem).toMatchObject({ code: "PREINSTALLED_PACKAGES_UNREADABLE" });

  await run(Registry.use((quarks) => quarks.setEnabled("sample", false)));
  expect(await loadedOn(home)).toMatchObject({ quarks: [{ enabled: false }] });
  expect((await loadedOn(home)).error).toBeUndefined();
  expect((await snapshotOn(home, problem ? [problem] : [])).preinstalledProblems).toMatchObject([
    { code: "PREINSTALLED_PACKAGES_UNREADABLE" },
  ]);
});

test("a shipped index naming a quark twice is refused", async () => {
  const { home, directory, run } = await fixture();
  await writeFile(join(directory, "index.json"), JSON.stringify(["sample", "sample"]));
  await expect(run(installPreinstalledQuarks(directory))).rejects.toMatchObject({
    code: "PREINSTALLED_PACKAGES_UNREADABLE",
  });
  expect(await loadInstalledQuarks(home)).toEqual([]);
});

test("a package with another ID fails without installing either ID", async () => {
  const { home, directory, packagePath, run } = await fixture();
  await writePackage(packagePath, { id: "other", title: "Other" });
  expect(await run(installPreinstalledQuarks(directory))).toMatchObject([
    { code: "PREINSTALLED_INSTALL_FAILED" },
  ]);
  expect(await loadInstalledQuarks(home)).toEqual([]);
});

test("Matter refuses to build again a quark it comes with", async () => {
  const { home, directory, run } = await fixture();
  await run(installPreinstalledQuarks(directory));
  const installer = installerOn({
    home,
    ...buildEnvironment,
    installed: () => loadInstalledQuarks(home),
  });
  await expect(installer.rebuild(await installedSample(home))).rejects.toMatchObject({
    code: "QUARK_PREINSTALLED",
  });
});

test("a shipped quark's installation report retains the agent's diagnosis and recovery", async () => {
  const { directory, run } = await fixture();
  const refused = idTakenError({
    title: "Sample",
    source: { kind: "folder", path: "/shipped/source-notes" },
  });
  const problems = await run(
    Registry.use((quarks) =>
      installPreinstalledQuarks(directory).pipe(
        Effect.provideService(Registry, {
          ...quarks,
          install: () => Effect.fail(refused),
        }),
      ),
    ),
  );
  expect(problems).toMatchObject([
    {
      code: "PREINSTALLED_INSTALL_FAILED",
      report: expect.stringContaining("/shipped/source-notes"),
    },
  ]);
  expect(problems[0]?.report).toContain("Give this quark another ID");
});
