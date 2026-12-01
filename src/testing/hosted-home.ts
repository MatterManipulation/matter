// The home a hosted run's Matter has: a temp folder holding the built quark,
// its providers and its data, and the process entry Matter starts quarks with.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, readlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import { Home } from "../home/home.ts";
import { HomeFiles } from "../home/home-files.ts";
import { startHome } from "../home/home-format.ts";
import { InstalledQuarks, readManifest } from "../home/registry.ts";
import { ledgerOf, ownProcess, ProcessLedger } from "../owned-process.ts";
import { quarkDataDir } from "../quark-host/data-folder.ts";
import { ReadFailed, reading, writing } from "../sdk/build/effects.ts";
import { SCRATCH } from "../sdk/build/generated.ts";
import { commandPackages } from "../sdk/build/links.ts";
import { isBuiltPackage } from "../sdk/build/package-manifest.ts";
import { HOST_ENTRIES_FOLDER, TEST_BUILDS_VARIABLE } from "../sdk/build/test-target.ts";
import { byName, fileCause, removeTree } from "../sdk/files.ts";
import type { RunQuarkOptions } from "./api.ts";

const here = dirname(fileURLToPath(import.meta.url));
/** The quark process entry: the package ships one beside this file. Inside
 * Matter's checkout, the suite's global setup builds them once for its run,
 * into the run's builds folder in the checkout, where their packages
 * resolve, Effect among them, so the host and the quark share one; another
 * run building its own removes nothing from under this one. */
const quarkProcessEntry = Effect.sync(() => {
  const shipped = join(here, "quark-process.mjs");
  if (existsSync(shipped)) return shipped;
  const builds = process.env[TEST_BUILDS_VARIABLE];
  if (!builds) throw new Error(`${TEST_BUILDS_VARIABLE} isn't set: run the suite's global setup`);
  return join(builds, HOST_ENTRIES_FOLDER, "quark-process.mjs");
});

/** The folder Matter's process entries are in (`HOST_ENTRIES`): the quark
 * process's, and the command launcher and PTY host beside it. */
export const hostEntriesFolder = () => quarkProcessEntry.pipe(Effect.map(dirname));

/** Builds the quark in `folder` with the kit that owns this testing runtime
 * into `out`. */
const build = Effect.fn("testing.build")(function* (folder: string, out: string) {
  const packages = commandPackages(fileURLToPath(import.meta.url));
  yield* Effect.scoped(
    Effect.gen(function* () {
      const ended = yield* Deferred.make<void, ReadFailed>();
      const child = yield* ownProcess((leader) =>
        execFile(
          process.execPath,
          [join(packages, "@matter/sdk/dist/matter-quark.mjs"), "build", folder, "--out", out],
          leader,
          (cause, stdout, stderr) => {
            // promisify(execFile), which this replaced, preserves both streams.
            if (cause) Object.assign(cause, { stdout, stderr });
            Deferred.doneUnsafe(ended, cause ? Exit.fail(new ReadFailed({ cause })) : Exit.void);
          },
        ),
      );
      const result = yield* Effect.exit(Deferred.await(ended));
      if (Exit.hasInterrupts(result)) return yield* result;
      yield* child.release;
      yield* result.pipe(Effect.catch(({ cause }) => Effect.die(cause)));
    }).pipe(
      Effect.provideService(
        ProcessLedger,
        ledgerOf(() => () => {}),
      ),
    ),
  );
});

/** What a build reads of `folder`: where it is, and each file's path and
 * bytes, apart from what tools keep there. A build's scratch is one of them:
 * its files come and go while another test process of the run builds. */
export const sourceKey = Effect.fn("testing.sourceKey")(function* (folder: string) {
  const hash = createHash("sha256").update(`${folder}\0`);
  const visit = function* (inside: string): Effect.fn.Return<void, ReadFailed> {
    const entries = yield* reading(() => readdir(join(folder, inside), { withFileTypes: true }));
    for (const entry of entries.sort(byName)) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === SCRATCH)
        continue;
      const path = join(inside, entry.name);
      if (entry.isDirectory()) {
        yield* visit(path);
        continue;
      }
      const at = join(folder, path);
      const bytes = yield* reading<string | Uint8Array>(() =>
        entry.isSymbolicLink() ? readlink(at) : readFile(at),
      );
      hash.update(`${path}\0`).update(bytes);
    }
  };
  yield* visit("");
  return hash.digest("hex");
});

/** The packages this test process built, by what each build read
 * (`sourceKey`): the same files are built once, and a test that changes them
 * gets a build of its own. They are kept in the folder the run gives
 * (`TEST_BUILDS_VARIABLE`), which ends with it; a run that gives none builds
 * into each test's home. */
const builds = new Map<string, string>();
const buildsLock = Semaphore.makeUnsafe(1);

/** The quark in `folder` built, unless it is a built package already: this
 * process's build of the same source, or a new one (into `out` when the run
 * keeps no builds). Resolves to the package. */
const built = Effect.fn("testing.built")(function* (folder: string, out: string) {
  if (yield* isBuiltPackage(folder)) return folder;
  const kept = process.env[TEST_BUILDS_VARIABLE];
  if (!kept) {
    yield* build(folder, out);
    return out;
  }
  return yield* buildsLock.withPermit(
    Effect.gen(function* () {
      const key = yield* sourceKey(folder).pipe(Effect.orDie);
      const known = builds.get(key);
      if (known !== undefined) return known;
      const into = yield* writing(() => mkdtemp(join(kept, "package-")));
      yield* build(folder, into);
      builds.set(key, into);
      return into;
    }),
  );
});

/** A home of the test's own with the quark built and installed in it, its
 * providers before it, and its data files in place; gone with the scope. */
export const hostedHome = (options: RunQuarkOptions) =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "matter-quark-"))),
      (folder) =>
        removeTree(folder).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    const folder = resolve(options.folder ?? process.cwd());
    const home = join(root, "home");
    const { installed, id, seeded } = yield* Effect.gen(function* () {
      startHome(home);
      const quarks = yield* InstalledQuarks;
      const install = (from: string, out: string) =>
        Effect.gen(function* () {
          const directory = yield* built(from, join(root, out));
          // A home of the test's own, made just now: nothing holds its ID.
          const { id } = yield* readManifest(directory).pipe(
            Effect.catch(({ cause }) => Effect.die(cause)),
          );
          return yield* quarks.install(directory, {
            source: { kind: "folder", path: from },
            target: { id, over: null },
          });
        });
      // Its providers first, so its build finds their contracts installed,
      // each with the data files a test gives it.
      const seeded: { id: string; data: NonNullable<RunQuarkOptions["data"]> }[] = [];
      for (const [index, provider] of (options.providers ?? []).entries()) {
        const { folder: from, data } =
          typeof provider === "string" ? { folder: provider, data: undefined } : provider;
        const { id } = yield* install(resolve(folder, from), `provider-${index}`);
        if (data) seeded.push({ id, data });
      }
      const own = yield* install(folder, "package");
      return { installed: yield* quarks.load, id: own.id, seeded };
    }).pipe(
      Effect.provide(
        InstalledQuarks.layer.pipe(
          Layer.provide(HomeFiles.layer),
          Layer.provide(Home.layerTest(home)),
        ),
      ),
      // A quark under test that doesn't install is the test's to fix.
      Effect.orDie,
    );
    const quark = installed.find((each) => each.manifest.id === id);
    if (!quark) return yield* Effect.die(new Error(`${id} wasn't installed`));
    const dataDir = quarkDataDir(home, id);
    // What a tool keeps in the person's home it keeps in the test's folder instead.
    const person = join(root, "person");
    for (const { id: owner, data } of [...seeded, { id, data: options.data ?? {} }]) {
      const into = quarkDataDir(home, owner);
      yield* writing(() => mkdir(into, { recursive: true }));
      for (const [name, content] of Object.entries(data))
        yield* writing(() => writeFile(join(into, name), content));
    }
    yield* writing(() => mkdir(person));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HISTFILE: join(person, ".history"),
      AWS_SHARED_CREDENTIALS_FILE: join(person, ".aws", "credentials"),
      AWS_CONFIG_FILE: join(person, ".aws", "config"),
      GIT_CONFIG_GLOBAL: join(person, ".gitconfig"),
      GIT_CONFIG_SYSTEM: join(person, "gitconfig"),
    };
    return {
      home,
      installed,
      quark,
      dataDir,
      /** How Matter starts each quark's process in this home. */
      launch: {
        node: process.execPath,
        entry: yield* quarkProcessEntry,
        resolveFrom: folder,
        env,
      },
    };
  });
