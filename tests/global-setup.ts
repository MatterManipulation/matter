import { mkdir, mkdtemp, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { build } from "esbuild";
import { buildKitCli, buildTesting } from "../scripts/kit-build.mjs";
import { HOST_ENTRIES } from "../src/quark-host/entries.ts";
import { buildHostEffect, hostEffectImports } from "../src/quark-host/host-effect.ts";
import { HOST_ENTRIES_FOLDER, TEST_BUILDS_VARIABLE } from "../src/sdk/build/test-target.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";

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

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

const removeDir = (path: string) =>
  Effect.runPromise(
    removeTree(path).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
  );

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
  const previousTmpdir = process.env.TMPDIR;
  const previousTemp = process.env.TEMP;
  const previousTmp = process.env.TMP;
  const runTemp = await mkdtemp(join(outerTemp, "m-"));
  const restoreTempEnv = () => {
    restoreEnv("TMPDIR", previousTmpdir);
    if (process.platform === "win32") {
      restoreEnv("TEMP", previousTemp);
      restoreEnv("TMP", previousTmp);
    }
  };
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
    // Where each test process keeps the quarks it built, as `matter-quark test`
    // gives one, and the process entries @matter/testing starts quarks with:
    // this run's own, in the checkout, where their packages resolve.
    await mkdir(resolve("artifacts"), { recursive: true });
    builds = await mkdtemp(resolve("artifacts", "test-builds-"));
    // Shared process entries for tests that launch helpers directly, plus the
    // run's own host entries, dev kit CLI, and @matter/testing bundle — all
    // independent outputs, built in parallel. Settling all before cleanup avoids
    // removing `builds` while a sibling build is still writing. The two suites
    // that need a packed kit (`tests/kit.test.ts` and
    // `tests/computer-install-screenshot-join.test.ts`) pack it on demand via
    // `packTestKit` so every other suite avoids the ~14 s kit pack.
    const results = await Promise.allSettled([
      hostEntries(resolve("artifacts/test")),
      hostEntries(join(builds, HOST_ENTRIES_FOLDER)),
      buildKitCli(),
      buildTesting(),
    ]);
    const failed = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failed) throw failed.reason;
    process.env[TEST_BUILDS_VARIABLE] = builds;
  } catch (error) {
    const errors: unknown[] = [error];
    try {
      if (builds) await removeDir(builds);
    } catch (cleanupError) {
      errors.push(cleanupError);
    } finally {
      restoreTempEnv();
      try {
        await removeDir(runTemp);
      } catch (cleanupError) {
        errors.push(cleanupError);
      }
    }
    throw errors.length === 1
      ? error
      : new AggregateError(errors, "Global setup and cleanup failed");
  }
  return async () => {
    const errors: unknown[] = [];
    try {
      await removeDir(builds);
    } catch (cleanupError) {
      errors.push(cleanupError);
    }
    let leftover: string[] = [];
    try {
      leftover = (await readdir(runTemp)).sort();
    } catch (readError) {
      errors.push(readError);
    } finally {
      restoreTempEnv();
      try {
        await removeDir(runTemp);
      } catch (cleanupError) {
        errors.push(cleanupError);
      }
    }
    if (leftover.length > 0)
      errors.push(
        new Error(
          `Test run left ${leftover.length} temporary ${leftover.length === 1 ? "entry" : "entries"} behind: ${leftover.join(", ")}`,
        ),
      );
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Global teardown failed");
  };
}
