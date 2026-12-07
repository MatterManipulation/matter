import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { build } from "esbuild";
import { buildKitCli, buildTesting } from "../scripts/kit-build.mjs";
import { HOST_ENTRIES } from "../src/quark-host/entries.ts";
import { buildHostEffect, hostEffectImports } from "../src/quark-host/host-effect.ts";
import { HOST_ENTRIES_FOLDER, TEST_BUILDS_VARIABLE } from "../src/sdk/build/test-target.ts";

/** Matter's process entries (`HOST_ENTRIES`), built into `outdir`. */
async function hostEntries(outdir: string) {
  await build({
    entryPoints: HOST_ENTRIES.map((name) => resolve(`src/quark-host/${name}.ts`)),
    outdir,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    plugins: [hostEffectImports()],
    logLevel: "silent",
  });
  await Effect.runPromise(buildHostEffect(build, outdir, resolve(".")));
}

export default async function setup() {
  // A temporary folder of this run's own under the system's, so teardown can
  // tell anything this run left behind from other runs' live folders without
  // guessing, and remove the folder itself once checked. Node's compile cache
  // stays in the outer temporary folder, shared across runs.
  const outerTemp = tmpdir();
  if (process.env.NODE_COMPILE_CACHE === undefined)
    process.env.NODE_COMPILE_CACHE = join(outerTemp, "node-compile-cache");
  // Keep the prefix short so Chromium's ProcessSingleton socket path
  // (`<TMPDIR>/scoped_dirXXXXXX/SingletonSocket`) stays under Unix's limit.
  const runTemp = await mkdtemp(join(outerTemp, "m-"));
  process.env.TMPDIR = runTemp;
  if (process.platform === "win32") {
    process.env.TEMP = runTemp;
    process.env.TMP = runTemp;
  }
  let builds: string | undefined;
  try {
    // Electron's package fetches and unpacks its binary into its own folder
    // the first time it is required. Workers that each did so at once
    // unpacked over an Electron another had started, which then died by a
    // signal: here it happens once, before any worker starts.
    createRequire(import.meta.url)("electron");
    // Shared process entries for tests that launch helpers directly, plus the
    // dev kit CLI and @matter/testing bundle (independent outputs, built once
    // in parallel). `packKit(TEST_KIT)` runs in `tests/kit-global-setup.ts`
    // only for the `builds` project.
    const testEntries = resolve("artifacts/test");
    await Promise.all([hostEntries(testEntries), buildKitCli(), buildTesting()]);
    // Where each test process keeps the quarks it built, as `matter-quark test`
    // gives one, and the process entries @matter/testing starts quarks with:
    // this run's own, in the checkout, where their packages resolve.
    builds = await mkdtemp(resolve("artifacts", "test-builds-"));
    await cp(testEntries, join(builds, HOST_ENTRIES_FOLDER), { recursive: true });
    process.env[TEST_BUILDS_VARIABLE] = builds;
  } catch (error) {
    if (builds) await rm(builds, { recursive: true, force: true });
    await rm(runTemp, { recursive: true, force: true });
    throw error;
  }
  return async () => {
    await rm(builds, { recursive: true, force: true });
    const leftover = (await readdir(runTemp)).sort();
    await rm(runTemp, { recursive: true, force: true });
    if (leftover.length > 0)
      throw new Error(
        `Test run left ${leftover.length} temporary ${leftover.length === 1 ? "entry" : "entries"} behind: ${leftover.join(", ")}`,
      );
  };
}
