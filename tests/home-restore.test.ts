// Proof of the Alpha's permanent v1 home restorer:
// - golden snapshot fixture & test snapshot maker round-trip
// - rehearsal B stopped before and after the header rises
// - restore killed midway (SIGKILL at multiple checkpoints) and re-run
// - disk full (injected ENOSPC) during restore, cleaned up and re-run once space returns
// - corrupt / missing evidence refused BEFORE any live file changes
// - symlinks planted under roots (never followed, never kept) and on ancestors (refused)
// - case-folded and NFC collisions, Windows-illegal names, overlapping roots, all 8 reserved roots
// - earlier recorded processes reaped before restore, or restore refused if any still runs
// - second owner while a restore runs (HOME_IN_USE)
// - owners without a shell refuse with HOME_MIGRATION_PENDING and tell the person to open Matter
// - committed records never trigger a restore
// - shell's restoring notice, refusal box with both paths & Get Matter, and real server-process IPC
import { type ChildProcess, fork, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "vitest";
import { serverProgram } from "../scripts/build-steps.mjs";
import type { ServerSaid } from "../src/contract/server.ts";
import { Home, type OpenHomeOptions } from "../src/home/home.ts";
import { claimHome, openHome, startHome } from "../src/home/home-format.ts";
import {
  backupsFolder,
  type Migrating,
  migratingFile,
  readMigrating,
} from "../src/home/migrating.ts";
import { isRecorded, processRecords, seen } from "../src/home/processes.ts";
import {
  BLOBS_FOLDER,
  fixRootSpelling,
  HomeRestoreFailed,
  RESERVED_ROOTS,
  RESTORE_FILE,
  type RestoreHooks,
  type RestoreInventoryV1,
  restoreHome,
} from "../src/home/restore.ts";
import { ownHome } from "../src/sdk/build/own-home.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { startingPage } from "../src/shell/electron-desks.ts";
import { openingHome } from "../src/shell/home-opening.ts";
import { refusalBox } from "../src/shell/refusal.ts";
import { failedStart } from "../src/shell/server-child.ts";
import { RESTORING_NOTICE, STARTING_SHOWN_MS, Starting } from "../src/shell/starting.ts";
import { homeTree } from "./home-tree.ts";
import { owners, testStart } from "./main-owners.ts";
import { pidOf } from "./pids.ts";
import { assertRestoredRehearsal, prepareRehearsalHome, runRehearsalB } from "./rehearsal-b.ts";
import { makeRestoreSnapshot } from "./restore-snapshot-maker.ts";
import { tempFolder } from "./temp-folder.ts";

const GOLDEN_SNAPSHOT = resolve("tests/fixtures/restore-snapshot-v1");
const WORKER = resolve("tests/fixtures/restore-worker.ts");

/** Runs `restoreHome` directly with test `hooks` on a pending migration home. */
async function restoreWithHooks(home: string, hooks: RestoreHooks) {
  const record = readMigrating(home);
  if (!record) throw new Error(`Expected migrating.json in ${home}`);
  await Effect.runPromise(restoreHome(home, record, hooks));
}

/** Opens `home` via `Home.layer` inside a scoped runtime and closes it cleanly. */
async function openViaHomeLayer(home: string, options: OpenHomeOptions = {}) {
  const scope = Effect.runSync(Scope.make());
  try {
    return await Effect.runPromise(Layer.buildWithScope(Home.layer(home, options), scope));
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}

/** Forks a child process and ensures this test cleans it up by PID. */
function trackChild<C extends ChildProcess>(child: C) {
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  return child;
}

/** Environment with `MATTER_HOME` removed unless explicitly overridden. */
const cleanEnv = (extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.MATTER_HOME;
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
};

// ---------------------------------------------------------------------------
// 1. Golden fixture & test snapshot maker honesty check
// ---------------------------------------------------------------------------

test("the test snapshot maker produces a valid v1 snapshot matching the golden fixture's layout and restores cleanly", async () => {
  const rootDir = await tempFolder("restore-golden-maker");
  const home = join(rootDir, "home");
  const goldenDest = join(backupsFolder(home), "golden-v1");
  await cp(GOLDEN_SNAPSHOT, goldenDest, { recursive: true });
  await writeFile(join(home, "home.json"), '{\n  "format": 8\n}\n');
  await writeFile(
    migratingFile(home),
    JSON.stringify({
      from: 7,
      to: 8,
      by: "2026.12.01.00",
      phase: "migrating",
      snapshot: "golden-v1",
    }),
  );

  await openViaHomeLayer(home, { mayRestore: true });

  // Running the test maker on the restored home produces the exact same roots & hashes.
  const { inventory } = await makeRestoreSnapshot(home, "remade-v1", [
    "created-by-migration.json",
    "view-preferences.json",
    "nested-tree",
  ]);
  const golden = JSON.parse(
    await readFile(join(GOLDEN_SNAPSHOT, RESTORE_FILE), "utf8"),
  ) as RestoreInventoryV1;
  expect(inventory.version).toBe(1);
  expect(inventory.homeJson.base64).toBe(golden.homeJson.base64);
  expect(inventory.roots.map((r) => ({ path: r.path, kind: r.kind }))).toEqual(
    golden.roots.map((r) => ({ path: r.path, kind: r.kind })),
  );
  const remadeTree = inventory.roots[2];
  const goldenTree = golden.roots[2];
  expect(remadeTree?.kind).toBe("directory");
  expect(goldenTree?.kind).toBe("directory");
  if (remadeTree?.kind === "directory" && goldenTree?.kind === "directory") {
    expect(remadeTree.directories.map((d) => d.path)).toEqual(
      goldenTree.directories.map((d) => d.path),
    );
    expect(remadeTree.files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.size }))).toEqual(
      goldenTree.files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.size })),
    );
  }
});

// ---------------------------------------------------------------------------
// 2. Rehearsal B: stopped BEFORE header rose, and AFTER header rose
// ---------------------------------------------------------------------------

test("rehearsal B stopped BEFORE home.json rose to 8 is restored completely", async () => {
  const prepared = await prepareRehearsalHome(await tempFolder("restore-before-header"));
  const run = await runRehearsalB(prepared, { stopAt: "before-header" });
  expect(JSON.parse(await readFile(join(prepared.home, "home.json"), "utf8"))).toEqual({
    format: 7,
  });

  let noticed = 0;
  await openViaHomeLayer(prepared.home, {
    mayRestore: true,
    onRestoring: () =>
      Effect.sync(() => {
        noticed += 1;
      }),
  });
  expect(noticed).toBe(1);
  await assertRestoredRehearsal(prepared, run);
});

test("rehearsal B stopped AFTER home.json rose to 8 is restored completely", async () => {
  const prepared = await prepareRehearsalHome(await tempFolder("restore-after-header"));
  const run = await runRehearsalB(prepared, { stopAt: "after-header" });
  expect(JSON.parse(await readFile(join(prepared.home, "home.json"), "utf8"))).toEqual({
    format: 8,
  });

  let noticed = 0;
  await openViaHomeLayer(prepared.home, {
    mayRestore: true,
    onRestoring: () =>
      Effect.sync(() => {
        noticed += 1;
      }),
  });
  expect(noticed).toBe(1);
  await assertRestoredRehearsal(prepared, run);
});

// ---------------------------------------------------------------------------
// 3. Restore killed midway (SIGKILL) and run again
// ---------------------------------------------------------------------------

describe.each([
  ["after absent roots removed", "absentRemoved", ""],
  ["mid-staging file write (leaves .mr.* temp file)", "writeStaging", "view-preferences.json"],
  ["after restoring first present root", "wroteRoot", "view-preferences.json"],
  ["after writing home.json before removing migrating.json", "wroteHomeJson", ""],
] as const)("restore killed with SIGKILL %s", (_label, pauseAt, matchPath) => {
  test("running the restore again finishes cleanly with no leftover temp files", async () => {
    const prepared = await prepareRehearsalHome(await tempFolder(`restore-kill-${pauseAt}`));
    const run = await runRehearsalB(prepared, { stopAt: "after-header" });

    const worker = trackChild(
      fork(WORKER, [prepared.home, pauseAt, matchPath], {
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: cleanEnv(),
      }),
    );
    const messages: { type: string; step?: { staging?: string } }[] = [];
    const paused = new Promise<{ staging?: string }>((resolvePaused, rejectPaused) => {
      worker.on("message", (msg: { type: string; step?: { staging?: string } }) => {
        messages.push(msg);
        if (msg.type === "paused") resolvePaused(msg.step ?? {});
        if (msg.type === "failed" || msg.type === "done")
          rejectPaused(new Error(`Unexpected worker message: ${JSON.stringify(msg)}`));
      });
      worker.once("exit", (code, signal) =>
        rejectPaused(new Error(`Worker exited early: code=${code} signal=${signal}`)),
      );
    });
    const step = await paused;
    expect(messages[0]?.type).toBe("restoring");
    if (pauseAt === "writeStaging" && step.staging) {
      // Prove the temporary sibling genuinely exists on disk when killed.
      expect((await lstat(step.staging)).isFile()).toBe(true);
    }

    worker.kill("SIGKILL");
    await once(worker, "exit");

    // `migrating.json` is still pending and snapshot is untouched.
    expect((await lstat(migratingFile(prepared.home))).isFile()).toBe(true);
    expect(await homeTree(run.snapshotPath)).toEqual(run.snapshotTreeBefore);

    // Second run completes cleanly and leaves zero `.mr.*` temp files.
    await openViaHomeLayer(prepared.home, { mayRestore: true });
    await assertRestoredRehearsal(prepared, run);
  });
});

// ---------------------------------------------------------------------------
// 4. Disk full during the restore (injected ENOSPC), then space back -> retry
// ---------------------------------------------------------------------------

test("disk full (ENOSPC) during restore cleans up temp file, refuses naming both paths, and succeeds once space is back", async () => {
  const prepared = await prepareRehearsalHome(await tempFolder("restore-enospc"));
  const run = await runRehearsalB(prepared, { stopAt: "after-header" });

  let stagingPath: string | undefined;
  let injected = false;
  const failure = await restoreWithHooks(prepared.home, {
    onStep: async (step) => {
      if (!injected && step.kind === "writeStaging" && step.path === "rehearsal-db/app.db") {
        injected = true;
        stagingPath = step.staging;
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      }
    },
  }).then(() => undefined, problemOf);

  expect(injected).toBe(true);
  expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
  expect(failure?.guidance).toContain("disk is full");
  expect(failure?.guidance).toContain(prepared.home);
  expect(failure?.guidance).toContain(run.snapshotPath);

  // Staging file was unlinked on ENOSPC, absent roots already freed space,
  // home.json still says 8, migrating.json still pending, snapshot untouched.
  if (stagingPath) await expect(lstat(stagingPath)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(lstat(join(prepared.home, "format-8-index.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(JSON.parse(await readFile(join(prepared.home, "home.json"), "utf8"))).toEqual({
    format: 8,
  });
  expect((await lstat(migratingFile(prepared.home))).isFile()).toBe(true);
  expect(await homeTree(run.snapshotPath)).toEqual(run.snapshotTreeBefore);

  // Space is back: running restore again succeeds completely.
  await openViaHomeLayer(prepared.home, { mayRestore: true });
  await assertRestoredRehearsal(prepared, run);
});

test("a file root's abandoned temporary sibling is swept BEFORE its replacement is staged so a retry on a tight disk does not hit ENOSPC", async () => {
  const prepared = await prepareRehearsalHome(await tempFolder("restore-sweep-before-stage"));
  const run = await runRehearsalB(prepared, { stopAt: "after-header" });

  // Kill a first restore mid-staging on file root `view-preferences.json` so a
  // real `.mr.*` temporary sibling is left behind holding space on disk.
  const worker = trackChild(
    fork(WORKER, [prepared.home, "writeStaging", "view-preferences.json"], {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: cleanEnv(),
    }),
  );
  const abandoned = await new Promise<string>((resolveStaging, rejectStaging) => {
    worker.on("message", (msg: { type: string; step?: { staging?: string } }) => {
      if (msg.type === "paused" && msg.step?.staging) resolveStaging(msg.step.staging);
      if (msg.type === "failed" || msg.type === "done")
        rejectStaging(new Error(`Unexpected worker message: ${JSON.stringify(msg)}`));
    });
    worker.once("exit", (code, signal) =>
      rejectStaging(new Error(`Worker exited early: code=${code} signal=${signal}`)),
    );
  });
  expect((await lstat(abandoned)).isFile()).toBe(true);
  worker.kill("SIGKILL");
  await once(worker, "exit");

  // Retry on a tight disk: if the abandoned sibling is still on disk when the
  // replacement starts staging, inject ENOSPC.
  let checkedDuringStage = false;
  await restoreWithHooks(prepared.home, {
    onStep: async (step) => {
      if (step.kind === "writeStaging" && step.path === "view-preferences.json") {
        checkedDuringStage = true;
        const stillThere = await lstat(abandoned).then(
          () => true,
          () => false,
        );
        if (stillThere)
          throw Object.assign(new Error("ENOSPC: abandoned sibling still holding space"), {
            code: "ENOSPC",
          });
      }
    },
  });
  expect(checkedDuringStage).toBe(true);
  await assertRestoredRehearsal(prepared, run);
});

test("on a retry where every file and folder already matches, every restored file and every root and containing folder is still flushed bottom-up before home.json", async () => {
  const rootDir = await tempFolder("restore-retry-flushes");
  const home = join(rootDir, "home");
  await mkdir(join(home, "settings", "nested"), { recursive: true, mode: 0o700 });
  await mkdir(join(home, "tree", "sub", "deep"), { recursive: true, mode: 0o700 });
  await mkdir(join(home, "tree", "empty"), { recursive: true, mode: 0o700 });
  await mkdir(join(home, "gone"), { recursive: true, mode: 0o700 });
  await writeFile(join(home, "home.json"), '{\n  "format": 7\n}\n', { mode: 0o600 });
  await writeFile(join(home, "settings", "nested", "stored.json"), '{"v":7}\n', { mode: 0o600 });
  await writeFile(join(home, "tree", "sub", "deep", "leaf.txt"), "leaf\n", { mode: 0o600 });

  await makeRestoreSnapshot(home, "snap-flushes", [
    "gone/removed.json",
    "settings/nested/stored.json",
    "tree",
  ]);
  // Pending migration where every root ALREADY matches the snapshot on disk
  // (as on a retry after a crash just before flushing folders).
  await writeFile(join(home, "home.json"), '{\n  "format": 8\n}\n', { mode: 0o600 });
  await writeFile(
    migratingFile(home),
    JSON.stringify({
      from: 7,
      to: 8,
      by: "2026.12.01.00",
      phase: "migrating",
      snapshot: "snap-flushes",
    }),
  );

  const flushesBeforeHome: { kind: "file" | "folder"; path: string }[] = [];
  let wroteHome = false;
  await restoreWithHooks(home, {
    onStep: async (step) => {
      if (step.kind === "writeStaging" && step.path === "home.json") wroteHome = true;
    },
    onFlush: (entry) => {
      if (!wroteHome) flushesBeforeHome.push(entry);
    },
  });

  const fileFlushes = flushesBeforeHome.filter((e) => e.kind === "file").map((e) => e.path);
  const folderFlushes = flushesBeforeHome.filter((e) => e.kind === "folder").map((e) => e.path);

  const storedFile = join(home, "settings", "nested", "stored.json");
  const leafFile = join(home, "tree", "sub", "deep", "leaf.txt");
  expect(fileFlushes).toContain(storedFile);
  expect(fileFlushes).toContain(leafFile);

  const expectedFolders = [
    join(home, "tree", "sub", "deep"),
    join(home, "tree", "sub"),
    join(home, "tree", "empty"),
    join(home, "tree"),
    join(home, "settings", "nested"),
    join(home, "settings"),
    join(home, "gone"),
    home,
  ];
  for (const folder of expectedFolders) expect(folderFlushes).toContain(folder);

  // Bottom-up ordering: every child folder flushed before its parent.
  expect(folderFlushes.indexOf(join(home, "tree", "sub", "deep"))).toBeLessThan(
    folderFlushes.indexOf(join(home, "tree", "sub")),
  );
  expect(folderFlushes.indexOf(join(home, "tree", "sub"))).toBeLessThan(
    folderFlushes.indexOf(join(home, "tree")),
  );
  expect(folderFlushes.indexOf(join(home, "tree", "empty"))).toBeLessThan(
    folderFlushes.indexOf(join(home, "tree")),
  );
  expect(folderFlushes.indexOf(join(home, "tree"))).toBeLessThan(folderFlushes.indexOf(home));
  expect(folderFlushes.indexOf(join(home, "settings", "nested"))).toBeLessThan(
    folderFlushes.indexOf(join(home, "settings")),
  );
  expect(folderFlushes.indexOf(join(home, "settings"))).toBeLessThan(folderFlushes.indexOf(home));
  expect(folderFlushes.indexOf(join(home, "gone"))).toBeLessThan(folderFlushes.indexOf(home));

  // Every restored file is flushed before its containing folder.
  expect(
    flushesBeforeHome.findIndex((e) => e.kind === "file" && e.path === storedFile),
  ).toBeLessThan(
    flushesBeforeHome.findIndex(
      (e) => e.kind === "folder" && e.path === join(home, "settings", "nested"),
    ),
  );
  expect(flushesBeforeHome.findIndex((e) => e.kind === "file" && e.path === leafFile)).toBeLessThan(
    flushesBeforeHome.findIndex(
      (e) => e.kind === "folder" && e.path === join(home, "tree", "sub", "deep"),
    ),
  );
});

// ---------------------------------------------------------------------------
// 5. Corrupt or invalid evidence: refused BEFORE any live file changes
// ---------------------------------------------------------------------------

describe("corrupt or invalid snapshot evidence is refused BEFORE any live file changes", () => {
  async function setupBroken(mutate: (home: string, snapshotPath: string) => Promise<void>) {
    const prepared = await prepareRehearsalHome(await tempFolder("restore-broken"));
    const run = await runRehearsalB(prepared, { stopAt: "after-header" });
    // Pre-create home.lock as a real Matter run already has, so homeTree checks
    // literally every entry in the home byte-for-byte.
    await writeFile(join(prepared.home, "home.lock"), "");
    await mutate(prepared.home, run.snapshotPath);
    const before = await homeTree(prepared.home);
    const failure = await openViaHomeLayer(prepared.home, { mayRestore: true }).then(
      () => undefined,
      problemOf,
    );
    return { prepared, run, before, after: await homeTree(prepared.home), failure };
  }

  test("a missing blob refuses before any live write", async () => {
    const { prepared, run, before, after, failure } = await setupBroken(async (_home, snap) => {
      const blobs = await readdir(join(snap, BLOBS_FOLDER));
      await rm(join(snap, BLOBS_FOLDER, blobs[0] as string));
    });
    expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
    expect(failure?.guidance).toContain(prepared.home);
    expect(failure?.guidance).toContain(run.snapshotPath);
    expect(after).toEqual(before);
  });

  test("a blob whose bytes differ (same size, hash mismatch) refuses before any live write", async () => {
    const { prepared, run, before, after, failure } = await setupBroken(async (_home, snap) => {
      const inv = JSON.parse(
        await readFile(join(snap, RESTORE_FILE), "utf8"),
      ) as RestoreInventoryV1;
      const fileRoot = inv.roots.find((r) => r.kind === "file");
      if (fileRoot?.kind !== "file") throw new Error("expected file root");
      const blobPath = join(snap, BLOBS_FOLDER, fileRoot.sha256);
      const bytes = await readFile(blobPath);
      bytes[0] = (bytes[0] ?? 0) ^ 0xff;
      await writeFile(blobPath, bytes);
    });
    expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
    expect(failure?.guidance).toContain(prepared.home);
    expect(failure?.guidance).toContain(run.snapshotPath);
    expect(after).toEqual(before);
  });

  test("a blob whose size differs refuses before any live write", async () => {
    const { before, after, failure } = await setupBroken(async (_home, snap) => {
      const inv = JSON.parse(
        await readFile(join(snap, RESTORE_FILE), "utf8"),
      ) as RestoreInventoryV1;
      const fileRoot = inv.roots.find((r) => r.kind === "file");
      if (fileRoot?.kind !== "file") throw new Error("expected file root");
      await writeFile(join(snap, BLOBS_FOLDER, fileRoot.sha256), "short");
    });
    expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
    expect(after).toEqual(before);
  });

  test("a restore.json that does not parse refuses before any live write", async () => {
    const { prepared, run, before, after, failure } = await setupBroken(async (_home, snap) => {
      await writeFile(join(snap, RESTORE_FILE), "{not valid json");
    });
    expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
    expect(failure?.guidance).toContain(prepared.home);
    expect(failure?.guidance).toContain(run.snapshotPath);
    expect(after).toEqual(before);
  });

  test("an unknown kind in restore.json refuses before any live write", async () => {
    const { prepared, run, before, after, failure } = await setupBroken(async (_home, snap) => {
      const inv = JSON.parse(await readFile(join(snap, RESTORE_FILE), "utf8"));
      inv.roots.push({ path: "weird-link", kind: "symlink", target: "/etc/passwd" });
      await writeFile(join(snap, RESTORE_FILE), JSON.stringify(inv));
    });
    expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
    expect(failure?.guidance).toContain(prepared.home);
    expect(failure?.guidance).toContain(run.snapshotPath);
    expect(after).toEqual(before);
  });

  test("an unknown version in restore.json refuses before any live write", async () => {
    const { before, after, failure } = await setupBroken(async (_home, snap) => {
      const inv = JSON.parse(await readFile(join(snap, RESTORE_FILE), "utf8"));
      inv.version = 2;
      await writeFile(join(snap, RESTORE_FILE), JSON.stringify(inv));
    });
    expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
    expect(after).toEqual(before);
  });

  test("a homeJson whose format does not match migrating.json from refuses before any live write", async () => {
    const { before, after, failure } = await setupBroken(async (_home, snap) => {
      const inv = JSON.parse(await readFile(join(snap, RESTORE_FILE), "utf8"));
      inv.homeJson.base64 = Buffer.from('{"format":8}\n').toString("base64");
      await writeFile(join(snap, RESTORE_FILE), JSON.stringify(inv));
    });
    expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
    expect(after).toEqual(before);
  });

  test("no real snapshot (missing folder or file) refuses on either side of header rise with matching true wording in openingHome and server, without creating home.lock", async () => {
    for (const headerFormat of [7, 8] as const) {
      for (const mode of ["missing", "file"] as const) {
        const prepared = await prepareRehearsalHome(
          await tempFolder(`restore-nosnap-${headerFormat}-${mode}`),
        );
        const run = await runRehearsalB(prepared, {
          stopAt: headerFormat === 7 ? "before-header" : "after-header",
        });
        await rm(run.snapshotPath, { recursive: true, force: true });
        if (mode === "file") await writeFile(run.snapshotPath, "not a folder");
        const before = await homeTree(prepared.home);

        // 1. Opening gate (loader) refusal: names both paths, never claims format 8, offers Get Matter.
        const opened = openingHome({
          home: prepared.home,
          bundled: { root: "/app", version: "2026.11.01.10", homeFormat: 7, minHomeFormat: 7 },
          here: { platform: "linux-x64", electron: 43 },
          keys: undefined,
          log: () => {},
        });
        expect(opened.kind).toBe("refused");
        if (opened.kind !== "refused") throw new Error("expected refusal");
        expect(opened.problem.code).toBe("HOME_FORMAT_MISMATCH");
        const gateBox = refusalBox("Matter couldn't start", opened.problem);
        expect(gateBox.options.buttons).toEqual(["Get Matter", "Quit"]);
        expect(gateBox.getMatter).toBe("https://mattermanipulation.com/#get");
        expect(opened.problem.message).toMatch(/interrupted/i);
        expect(opened.problem.guidance).toContain(run.snapshotPath);
        expect(opened.problem.guidance).toContain(prepared.home);
        expect(opened.problem.guidance).toMatch(/closed/i);
        expect(gateBox.options.detail).not.toMatch(/format 8/);
        expect(await homeTree(prepared.home)).toEqual(before);

        // 2. Server restorer refusal: identical true message and guidance, no self-contradiction.
        const failure = await openViaHomeLayer(prepared.home, { mayRestore: true }).then(
          () => undefined,
          problemOf,
        );
        expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
        expect(failure?.message).toBe(opened.problem.message);
        expect(failure?.guidance).toBe(opened.problem.guidance);
        expect(failure?.guidance).not.toMatch(/backup from before the update is in/i);
        // Not even home.lock was created.
        expect(await homeTree(prepared.home)).toEqual(before);
      }
    }
  });

  test.skipIf(process.platform === "win32")(
    "a symlinked restore.json, blobs folder, or blob file refuses before any live write",
    async () => {
      const outside = await tempFolder("restore-outside-snap");
      for (const target of ["restore.json", "blobs", "blob"] as const) {
        const { before, after, failure } = await setupBroken(async (_home, snap) => {
          if (target === "restore.json") {
            const real = join(outside, `restore-${randomUUID()}.json`);
            await cp(join(snap, RESTORE_FILE), real);
            await rm(join(snap, RESTORE_FILE));
            await symlink(real, join(snap, RESTORE_FILE));
          } else if (target === "blobs") {
            const real = join(outside, `blobs-${randomUUID()}`);
            await cp(join(snap, BLOBS_FOLDER), real, { recursive: true });
            await rm(join(snap, BLOBS_FOLDER), { recursive: true, force: true });
            await symlink(real, join(snap, BLOBS_FOLDER));
          } else {
            const blobs = await readdir(join(snap, BLOBS_FOLDER));
            const name = blobs[0] as string;
            const real = join(outside, `blob-${randomUUID()}`);
            await cp(join(snap, BLOBS_FOLDER, name), real);
            await rm(join(snap, BLOBS_FOLDER, name));
            await symlink(real, join(snap, BLOBS_FOLDER, name));
          }
        });
        expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
        expect(after).toEqual(before);
      }
    },
  );
});

// ---------------------------------------------------------------------------
// 6. Symlinks planted under roots (never followed, never kept) & on ancestors
// ---------------------------------------------------------------------------

test.skipIf(process.platform === "win32")(
  "symlinks planted under roots are never followed and never kept, leaving their outside targets untouched",
  async () => {
    const prepared = await prepareRehearsalHome(await tempFolder("restore-links"));
    const run = await runRehearsalB(prepared, { stopAt: "after-header" });

    // Targets completely outside the home: must stay byte-identical!
    const outside = await tempFolder("restore-outside-target");
    const outsideFile = join(outside, "secret.txt");
    const outsideDir = join(outside, "precious-dir");
    await mkdir(outsideDir);
    await writeFile(outsideFile, "DO NOT OVERWRITE OR DELETE\n");
    await writeFile(join(outsideDir, "precious.txt"), "DO NOT TRAVERSE OR DELETE\n");
    const outsideBefore = await homeTree(outside);

    // Plant symlinks in all 4 dangerous positions:
    // 1. Replacing a `file` root
    await rm(join(prepared.home, "view-preferences.json"));
    await symlink(outsideFile, join(prepared.home, "view-preferences.json"));
    // 2. Extra symlinked directory inside a `directory` root
    await symlink(outsideDir, join(prepared.home, "rehearsal-db", "escape-dir"));
    // 3. Replacing an expected file inside a `directory` root
    await rm(join(prepared.home, "rehearsal-db", "nested", "keep.txt"));
    await symlink(outsideFile, join(prepared.home, "rehearsal-db", "nested", "keep.txt"));
    // 4. Symlink inside an `absent` directory root
    await symlink(outsideDir, join(prepared.home, "profile", "escape-absent"));

    await openViaHomeLayer(prepared.home, { mayRestore: true });
    await assertRestoredRehearsal(prepared, run, { keepReplaced: true });

    // None of the restored paths are links, and outside targets are untouched.
    expect((await lstat(join(prepared.home, "view-preferences.json"))).isSymbolicLink()).toBe(
      false,
    );
    expect(
      (await lstat(join(prepared.home, "rehearsal-db", "nested", "keep.txt"))).isSymbolicLink(),
    ).toBe(false);
    await expect(lstat(join(prepared.home, "rehearsal-db", "escape-dir"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await homeTree(outside)).toEqual(outsideBefore);
  },
);

test.skipIf(process.platform === "win32")(
  "a symlink on an ancestor outside a declared root is refused before any live write",
  async () => {
    const rootDir = await tempFolder("restore-link-ancestor");
    const home = join(rootDir, "home");
    const outside = join(rootDir, "outside");
    await mkdir(home, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "target.json"), "outside-original");
    await writeFile(join(home, "home.json"), '{\n  "format": 7\n}\n');
    await mkdir(join(home, "sub"), { recursive: true });
    await writeFile(join(home, "sub", "target.json"), "inside-original");
    const { snapshotPath } = await makeRestoreSnapshot(home, "snap-anc", ["sub/target.json"]);

    // Replace ancestor `sub` with a symlink to `outside`, bump header and write pending record.
    await rm(join(home, "sub"), { recursive: true, force: true });
    await symlink(outside, join(home, "sub"));
    await writeFile(join(home, "home.json"), '{\n  "format": 8\n}\n');
    await writeFile(
      migratingFile(home),
      JSON.stringify({
        from: 7,
        to: 8,
        by: "2026.12.01.00",
        phase: "migrating",
        snapshot: "snap-anc",
      }),
    );
    await writeFile(join(home, "home.lock"), "");
    const beforeHome = await homeTree(home);
    const beforeOutside = await homeTree(outside);

    const failure = await openViaHomeLayer(home, { mayRestore: true }).then(
      () => undefined,
      problemOf,
    );
    expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
    expect(failure?.guidance).toContain(home);
    expect(failure?.guidance).toContain(snapshotPath);
    expect(await homeTree(home)).toEqual(beforeHome);
    expect(await homeTree(outside)).toEqual(beforeOutside);
  },
);

// ---------------------------------------------------------------------------
// 7. Path rules: case collisions, Unicode NFC/NFD collisions, reserved roots,
//    Windows-illegal names, confinement and overlapping roots
// ---------------------------------------------------------------------------

describe("path rules enforced identically on every platform before any live write", () => {
  async function testInvalidInventory(roots: unknown[]) {
    const home = await tempFolder("restore-path-rule");
    await writeFile(join(home, "home.json"), '{\n  "format": 8\n}\n');
    await writeFile(join(home, "home.lock"), "");
    const snap = join(backupsFolder(home), "snap");
    await mkdir(snap, { recursive: true });
    const inv = {
      version: 1,
      homeJson: { base64: Buffer.from('{\n  "format": 7\n}\n').toString("base64"), mode: 0o600 },
      roots,
    };
    await writeFile(join(snap, RESTORE_FILE), JSON.stringify(inv));
    await writeFile(
      migratingFile(home),
      JSON.stringify({
        from: 7,
        to: 8,
        by: "2026.12.01.00",
        phase: "migrating",
        snapshot: "snap",
      }),
    );
    const before = await homeTree(home);
    const failure = await openViaHomeLayer(home, { mayRestore: true }).then(
      () => undefined,
      problemOf,
    );
    expect(failure).toMatchObject({ code: "HOME_RESTORE_FAILED" });
    expect(failure?.guidance).toContain(home);
    expect(failure?.guidance).toContain(snap);
    expect(await homeTree(home)).toEqual(before);
    return failure;
  }

  test("two names differing only by case are refused (both as roots and inside a directory tree)", async () => {
    await testInvalidInventory([
      { path: "Settings.json", kind: "absent" },
      { path: "settings.json", kind: "absent" },
    ]);
    await testInvalidInventory([
      { path: "Agent/a.json", kind: "absent" },
      { path: "agent/b.json", kind: "absent" },
    ]);
    await testInvalidInventory([
      {
        path: "tree",
        kind: "directory",
        mode: 0o700,
        directories: [
          { path: "Sub", mode: 0o700 },
          { path: "sub", mode: 0o700 },
        ],
        files: [],
      },
    ]);
    await testInvalidInventory([
      {
        path: "tree",
        kind: "directory",
        mode: 0o700,
        directories: [],
        files: [
          {
            path: "Notes.txt",
            sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            size: 0,
            mode: 0o600,
          },
          {
            path: "notes.txt",
            sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            size: 0,
            mode: 0o600,
          },
        ],
      },
    ]);
  });

  test("two names differing only by Unicode normalisation (NFC vs NFD) are refused", async () => {
    const nfc = "caf\u00e9.json";
    const nfd = "cafe\u0301.json";
    expect(nfc).not.toBe(nfd);
    await testInvalidInventory([
      { path: nfc, kind: "absent" },
      { path: nfd, kind: "absent" },
    ]);
    await testInvalidInventory([
      {
        path: "tree",
        kind: "directory",
        mode: 0o700,
        directories: [
          { path: "donn\u00e9es", mode: 0o700 },
          { path: "donne\u0301es", mode: 0o700 },
        ],
        files: [],
      },
    ]);
  });

  test.each([
    ...RESERVED_ROOTS,
    "HOME.JSON",
    "Migrating.json",
    "Home.Lock",
    "BACKUPS",
    "backups/snap",
    "app/2026.11.29.00",
    "Processes.json",
    "Cache/compile",
    "logs/_matter.log",
    "Electron/Local State",
  ])("reserved root %j is refused before any live write", async (reservedPath) => {
    await testInvalidInventory([{ path: reservedPath, kind: "absent" }]);
  });

  test("roots under quarks/ (file and directory) are NOT reserved and restore cleanly", async () => {
    const rootDir = await tempFolder("restore-quarks-root");
    const home = join(rootDir, "home");
    await mkdir(join(home, "quarks", "test.quark"), { recursive: true, mode: 0o700 });
    await mkdir(join(home, "quarks", "other.quark", "sub"), { recursive: true, mode: 0o700 });
    await writeFile(join(home, "home.json"), '{\n  "format": 7\n}\n', { mode: 0o600 });
    await writeFile(join(home, "quarks", "test.quark", "stored.json"), '{"v":7}\n', {
      mode: 0o600,
    });
    await writeFile(join(home, "quarks", "other.quark", "sub", "data.txt"), "original\n", {
      mode: 0o600,
    });

    await makeRestoreSnapshot(home, "snap-quarks", [
      "quarks/test.quark/stored.json",
      "quarks/other.quark",
    ]);
    await writeFile(join(home, "quarks", "test.quark", "stored.json"), '{"v":8}\n');
    await writeFile(join(home, "quarks", "other.quark", "sub", "data.txt"), "mutated\n");
    await writeFile(join(home, "quarks", "other.quark", "extra.txt"), "delete me\n");
    await writeFile(join(home, "home.json"), '{\n  "format": 8\n}\n');
    await writeFile(
      migratingFile(home),
      JSON.stringify({
        from: 7,
        to: 8,
        by: "2026.12.01.00",
        phase: "migrating",
        snapshot: "snap-quarks",
      }),
    );

    await openViaHomeLayer(home, { mayRestore: true });
    expect(await readFile(join(home, "quarks", "test.quark", "stored.json"), "utf8")).toBe(
      '{"v":7}\n',
    );
    expect(await readFile(join(home, "quarks", "other.quark", "sub", "data.txt"), "utf8")).toBe(
      "original\n",
    );
    await expect(lstat(join(home, "quarks", "other.quark", "extra.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  test("root spelling on case-insensitive vs case-sensitive volumes", async () => {
    const rootDir = await tempFolder("restore-root-spelling");
    const probe = join(rootDir, "case-probe");
    await writeFile(probe, "probe");
    const caseInsensitive = await lstat(join(rootDir, "CASE-PROBE")).then(
      () => true,
      () => false,
    );

    const home = join(rootDir, "home");
    await mkdir(join(home, "notes-dir"), { recursive: true, mode: 0o700 });
    await writeFile(join(home, "home.json"), '{\n  "format": 7\n}\n', { mode: 0o600 });
    await writeFile(join(home, "person.json"), '{"name":"Ada"}\n', { mode: 0o600 });
    await writeFile(join(home, "notes-dir", "entry.txt"), "hello\n", { mode: 0o600 });
    await makeRestoreSnapshot(home, "snap-spelling", ["person.json", "notes-dir"]);

    await writeFile(join(home, "home.json"), '{\n  "format": 8\n}\n');
    await writeFile(
      migratingFile(home),
      JSON.stringify({
        from: 7,
        to: 8,
        by: "2026.12.01.00",
        phase: "migrating",
        snapshot: "snap-spelling",
      }),
    );

    if (caseInsensitive) {
      // Case-insensitive volume (APFS/NTFS): B renamed both roots by case with same bytes.
      await rename(join(home, "person.json"), join(home, "PERSON.json"));
      await rename(join(home, "notes-dir"), join(home, "NOTES-DIR"));
      await openViaHomeLayer(home, { mayRestore: true });
      const entries = await readdir(home);
      expect(entries).toContain("person.json");
      expect(entries).not.toContain("PERSON.json");
      expect(entries).toContain("notes-dir");
      expect(entries).not.toContain("NOTES-DIR");
      expect(await readFile(join(home, "person.json"), "utf8")).toBe('{"name":"Ada"}\n');
      expect(await readFile(join(home, "notes-dir", "entry.txt"), "utf8")).toBe("hello\n");
    } else {
      // Case-sensitive volume (Linux): distinct uppercase sibling stays distinct.
      await rename(join(home, "person.json"), join(home, "PERSON.json"));
      await openViaHomeLayer(home, { mayRestore: true });
      const entries = await readdir(home);
      expect(entries).toContain("person.json");
      expect(entries).toContain("PERSON.json");
      expect(await readFile(join(home, "person.json"), "utf8")).toBe('{"name":"Ada"}\n');
      expect(await readFile(join(home, "PERSON.json"), "utf8")).toBe('{"name":"Ada"}\n');
    }
  });

  test("fixRootSpelling renames a sole case-folded match to the expected spelling and leaves distinct siblings untouched", async () => {
    // Sole case-folded entry (the case-insensitive APFS/NTFS state where lstat(targetName) hit actual).
    const dirA = await tempFolder("restore-fix-spelling-a");
    await writeFile(join(dirA, "PERSON.json"), '{"name":"Ada"}\n');
    await mkdir(join(dirA, "NOTES-DIR"));
    await writeFile(join(dirA, "NOTES-DIR", "entry.txt"), "hello\n");

    await Effect.runPromise(fixRootSpelling(dirA, "person.json"));
    await Effect.runPromise(fixRootSpelling(dirA, "notes-dir"));
    const entriesA = await readdir(dirA);
    expect(entriesA).toContain("person.json");
    expect(entriesA).not.toContain("PERSON.json");
    expect(entriesA).toContain("notes-dir");
    expect(entriesA).not.toContain("NOTES-DIR");
    expect(await readFile(join(dirA, "person.json"), "utf8")).toBe('{"name":"Ada"}\n');
    expect(await readFile(join(dirA, "notes-dir", "entry.txt"), "utf8")).toBe("hello\n");

    // When the exact spelling is already present, a distinct sibling on a case-sensitive volume stays untouched.
    const dirB = await tempFolder("restore-fix-spelling-b");
    await writeFile(join(dirB, "person.json"), "lower\n");
    const caseSensitive = await lstat(join(dirB, "PERSON.json")).then(
      () => false,
      () => true,
    );
    if (caseSensitive) {
      await writeFile(join(dirB, "PERSON.json"), "upper\n");
      await Effect.runPromise(fixRootSpelling(dirB, "person.json"));
      expect((await readdir(dirB)).sort()).toEqual(["PERSON.json", "person.json"]);
      expect(await readFile(join(dirB, "person.json"), "utf8")).toBe("lower\n");
      expect(await readFile(join(dirB, "PERSON.json"), "utf8")).toBe("upper\n");
    }
  });

  test.each([
    "../outside",
    "sub/../outside",
    "/absolute",
    "a\\b",
    "a//b",
    "a/./b",
    ".",
    "..",
    "bad:name",
    "bad*name",
    "bad?name",
    "trailing.",
    "trailing ",
    "CON",
    "nul.txt",
    "sub/LPT1.json",
    "a\0b",
  ])("illegal or unconfined path %j is refused", async (badPath) => {
    await testInvalidInventory([{ path: badPath, kind: "absent" }]);
  });

  test("overlapping roots are refused", async () => {
    await testInvalidInventory([
      { path: "agent", kind: "absent" },
      { path: "agent/settings.json", kind: "absent" },
    ]);
    await testInvalidInventory([
      { path: "agent/settings.json", kind: "absent" },
      { path: "agent", kind: "absent" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// 8. Recorded processes of an earlier run: reaped before restore, or refused
// ---------------------------------------------------------------------------

test("a live recorded process from an earlier run is reaped before restore runs", async () => {
  const prepared = await prepareRehearsalHome(await tempFolder("restore-reap"));
  const run = await runRehearsalB(prepared, { stopAt: "after-header" });

  // Spawn an idle child and record it in processes.json as an earlier run's leftover.
  const child = trackChild(
    spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }),
  );
  const pid = pidOf(child);
  const records = processRecords(prepared.home);
  records.add({ pid, ends: "process" });
  const recorded = JSON.parse(await readFile(join(prepared.home, "processes.json"), "utf8")) as {
    pid: number;
    started: string;
  }[];
  expect(recorded).toHaveLength(1);

  await openViaHomeLayer(prepared.home, { mayRestore: true });
  expect(isRecorded(recorded[0] as { started: string }, await seen(pid))).toBe(false);
  expect(JSON.parse(await readFile(join(prepared.home, "processes.json"), "utf8"))).toEqual([]);
  await assertRestoredRehearsal(prepared, run);
});

test("an un-reapable recorded process or unreadable processes.json refuses restore before any live file changes", async () => {
  // Case A: an earlier process couldn't be ended.
  const preparedA = await prepareRehearsalHome(await tempFolder("restore-reap-stuck"));
  const runA = await runRehearsalB(preparedA, { stopAt: "after-header" });
  await writeFile(join(preparedA.home, "home.lock"), "");
  const beforeA = await homeTree(preparedA.home);
  const failA = await restoreWithHooks(preparedA.home, {
    reap: async () => [new Error("process 99999 still running")],
  }).then(() => undefined, problemOf);
  expect(failA).toMatchObject({ code: "HOME_RESTORE_FAILED" });
  expect(failA?.guidance).toContain(preparedA.home);
  expect(failA?.guidance).toContain(runA.snapshotPath);
  expect(await homeTree(preparedA.home)).toEqual(beforeA);

  // Case B: corrupt processes.json.
  const preparedB = await prepareRehearsalHome(await tempFolder("restore-reap-corrupt"));
  const runB = await runRehearsalB(preparedB, { stopAt: "after-header" });
  await writeFile(join(preparedB.home, "processes.json"), "{corrupt");
  await writeFile(join(preparedB.home, "home.lock"), "");
  const beforeB = await homeTree(preparedB.home);
  const failB = await openViaHomeLayer(preparedB.home, { mayRestore: true }).then(
    () => undefined,
    problemOf,
  );
  expect(failB).toMatchObject({ code: "HOME_RESTORE_FAILED" });
  expect(failB?.guidance).toContain(preparedB.home);
  expect(failB?.guidance).toContain(runB.snapshotPath);
  expect(await homeTree(preparedB.home)).toEqual(beforeB);
});

test("a zero-length processes.json is treated as empty during restoreHome", async () => {
  const prepared = await prepareRehearsalHome(await tempFolder("restore-reap-empty"));
  const run = await runRehearsalB(prepared, { stopAt: "after-header" });
  await writeFile(join(prepared.home, "processes.json"), "");
  await openViaHomeLayer(prepared.home, { mayRestore: true });
  await assertRestoredRehearsal(prepared, run);
});

// ---------------------------------------------------------------------------
// 9. Second owner while a restore runs gets HOME_IN_USE
// ---------------------------------------------------------------------------

test("a second owner opening the home while a restore runs gets HOME_IN_USE", async () => {
  const prepared = await prepareRehearsalHome(await tempFolder("restore-in-use"));
  const run = await runRehearsalB(prepared, { stopAt: "after-header" });

  const first = trackChild(
    fork(WORKER, [prepared.home, "absentRemoved"], {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: cleanEnv(),
    }),
  );
  await new Promise<void>((resolvePaused, rejectPaused) => {
    first.on("message", (msg: { type: string }) => {
      if (msg.type === "paused") resolvePaused();
      if (msg.type === "failed") rejectPaused(new Error(JSON.stringify(msg)));
    });
    first.once("exit", (code) => rejectPaused(new Error(`Exited early: ${code}`)));
  });

  // Second owner tries to open while first holds `home.lock` mid-restore.
  const secondFailure = await openViaHomeLayer(prepared.home, { mayRestore: true }).then(
    () => undefined,
    problemOf,
  );
  expect(secondFailure).toMatchObject({
    code: "HOME_IN_USE",
    message: "Matter already runs on this home.",
  });

  // Let the first owner finish cleanly.
  const done = new Promise<void>((resolveDone, rejectDone) => {
    first.on("message", (msg: { type: string }) => {
      if (msg.type === "done") resolveDone();
      if (msg.type === "failed") rejectDone(new Error(JSON.stringify(msg)));
    });
  });
  first.send("continue");
  await done;
  await once(first, "exit");
  await assertRestoredRehearsal(prepared, run);
});

// ---------------------------------------------------------------------------
// 10. Owners without a shell refuse pending migration, say to open Matter,
//     and change nothing
// ---------------------------------------------------------------------------

test("owners without a shell (claimHome, Home.layer default, test host, kit CLI) refuse a pending record, tell the person to open Matter, and change nothing", async () => {
  const prepared = await prepareRehearsalHome(await tempFolder("restore-no-shell"));
  await runRehearsalB(prepared, { stopAt: "after-header" });
  const before = await homeTree(prepared.home);

  // 1. claimHome / startHome / openHome
  const claimed = claimHome(prepared.home);
  expect(claimed).toMatchObject({ code: "HOME_MIGRATION_PENDING", home: prepared.home });
  expect(claimed?.guidance).toMatch(/Open Matter/);
  expect(() => startHome(prepared.home)).toThrow(
    expect.objectContaining({ code: "HOME_MIGRATION_PENDING" }),
  );
  await expect(Effect.runPromise(openHome(prepared.home))).rejects.toMatchObject({
    code: "HOME_MIGRATION_PENDING",
  });
  expect(await homeTree(prepared.home)).toEqual(before);

  // 2. Default Home.layer (mayRestore omitted -> false): no home.lock created!
  const layerFail = await openViaHomeLayer(prepared.home).then(() => undefined, problemOf);
  expect(layerFail).toMatchObject({ code: "HOME_MIGRATION_PENDING" });
  expect(layerFail?.guidance).toMatch(/Open Matter/);
  expect(await homeTree(prepared.home)).toEqual(before);

  // 3. Test host (`owners`): refuses before building any store.
  const host = await owners(prepared.home);
  const hostScope = Effect.runSync(Scope.make());
  const hostFail = await Effect.runPromise(Layer.buildWithScope(host.layer, hostScope)).then(
    () => undefined,
    problemOf,
  );
  await Effect.runPromise(Scope.close(hostScope, Exit.void));
  expect(hostFail).toMatchObject({ code: "HOME_MIGRATION_PENDING" });
  expect(host.watched.built).toBe(false);
  expect(await homeTree(prepared.home)).toEqual(before);

  // 4. Kit CLI (`ownHome` for matter-quark and matter mcp).
  const savedEnv = process.env.MATTER_HOME;
  delete process.env.MATTER_HOME;
  try {
    for (const cmd of ["matter-quark", "matter"] as const) {
      const cliFail = await Effect.runPromise(ownHome(prepared.home, cmd)).then(
        () => undefined,
        problemOf,
      );
      expect(cliFail).toMatchObject({ code: "HOME_MIGRATION_PENDING" });
      expect(cliFail?.guidance).toMatch(/Open Matter/);
    }
  } finally {
    if (savedEnv !== undefined) process.env.MATTER_HOME = savedEnv;
  }
  expect(await homeTree(prepared.home)).toEqual(before);
});

// ---------------------------------------------------------------------------
// 11. A committed record never causes a restore
// ---------------------------------------------------------------------------

test("a committed record never causes a restore (both at current format and at a newer format)", async () => {
  // Case A: header at 7, committed record (6 -> 7) beside a snapshot holding OLD bytes.
  const rootA = await tempFolder("restore-committed-7");
  const homeA = join(rootA, "home");
  await mkdir(homeA, { recursive: true });
  await writeFile(join(homeA, "home.json"), '{\n  "format": 7\n}\n');
  await writeFile(join(homeA, "note.txt"), "old-pre-commit-bytes\n");
  await makeRestoreSnapshot(homeA, "snap-6", ["note.txt"]);
  // Overwrite live file with post-commit bytes and mark record committed.
  await writeFile(join(homeA, "note.txt"), "new-post-commit-bytes\n");
  const committed7: Migrating = {
    from: 6,
    to: 7,
    by: "2026.11.29.20",
    phase: "committed",
    snapshot: "snap-6",
  };
  await writeFile(migratingFile(homeA), `${JSON.stringify(committed7)}\n`);

  let noticed = 0;
  expect(claimHome(homeA)).toBeUndefined();
  await openViaHomeLayer(homeA, {
    mayRestore: true,
    onRestoring: () =>
      Effect.sync(() => {
        noticed += 1;
      }),
  });
  expect(noticed).toBe(0);
  // Post-commit bytes kept (NO restore ran!), and migrating.json kept as-is.
  expect(await readFile(join(homeA, "note.txt"), "utf8")).toBe("new-post-commit-bytes\n");
  expect((await lstat(migratingFile(homeA))).isFile()).toBe(true);

  // Case B: header at 8, committed record (7 -> 8) beside a snapshot -> format mismatch, NO restore.
  const preparedB = await prepareRehearsalHome(await tempFolder("restore-committed-8"));
  const runB = await runRehearsalB(preparedB, { stopAt: "after-header" });
  await writeFile(
    migratingFile(preparedB.home),
    `${JSON.stringify({ ...runB.record, phase: "committed" })}\n`,
  );
  const beforeB = await homeTree(preparedB.home);
  let noticedB = 0;
  const failB = await openViaHomeLayer(preparedB.home, {
    mayRestore: true,
    onRestoring: () =>
      Effect.sync(() => {
        noticedB += 1;
      }),
  }).then(() => undefined, problemOf);
  expect(noticedB).toBe(0);
  expect(failB).toMatchObject({ code: "HOME_FORMAT_MISMATCH" });
  expect(await homeTree(preparedB.home)).toEqual(beforeB);
});

// ---------------------------------------------------------------------------
// 12. Refusals' words and the shell's restoring notice, tested as text
// ---------------------------------------------------------------------------

test("restore refusal box names both paths and offers Get Matter beside Quit, and failedStart forwards Get Matter", async () => {
  const home = "/tmp/example-matter-home";
  const snapshot = "/tmp/example-matter-home/backups/format-7-snap";
  const refusal = new HomeRestoreFailed({
    home,
    snapshot,
    why: "The backup from before the update is incomplete or damaged, so Matter didn't change your files.",
    report: "blob missing",
  });

  const box = refusalBox("Matter couldn't start", refusal);
  expect(box.options).toMatchObject({
    type: "error",
    title: "Matter couldn't start",
    message: "Matter couldn't start",
    buttons: ["Get Matter", "Quit"],
    defaultId: 0,
    cancelId: 1,
  });
  expect(box.options.detail).toContain(refusal.message);
  expect(box.options.detail).toContain(home);
  expect(box.options.detail).toContain(snapshot);
  expect(box.getMatter).toBe("https://mattermanipulation.com/#get");

  // failedStart passes the Get Matter address and both paths to tell.
  const told: { title: string; message: string; getMatter?: string }[] = [];
  const quit = Promise.withResolvers<void>();
  failedStart(refusal, {
    failed: () => {},
    log: () => {},
    tell: async (title, message, getMatter) => {
      told.push({ title, message, ...(getMatter ? { getMatter } : {}) });
    },
    quit: () => quit.resolve(),
    quitting: () => false,
  });
  await quit.promise;
  expect(told).toEqual([
    {
      title: "Matter couldn't start",
      message: box.options.detail,
      getMatter: "https://mattermanipulation.com/#get",
    },
  ]);
});

test("the restoring notice carries the exact text in the starting page HTML", () => {
  expect(RESTORING_NOTICE).toBe(
    "Matter is putting your files back as they were. This can take a few minutes.",
  );
  const html = startingPage(RESTORING_NOTICE);
  expect(html).toContain(
    `<span role="status">Matter is putting your files back as they were. This can take a few minutes.</span>`,
  );
});

it.effect(
  "Starting shows the restoring notice at once without waiting 2s, doesn't overwrite it at 2s, and hides on open or failure",
  () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const restoring = yield* Deferred.make<string>();
      const wait = {
        show: Effect.sync(() => void events.push("show:starting")),
        notice: (text: string) => Effect.sync(() => void events.push(`notice:${text}`)),
        hide: Effect.sync(() => void events.push("hide")),
      };
      const scope = yield* Scope.make();
      const ctx = yield* Layer.buildWithScope(
        Starting.layer(wait, Deferred.await(restoring)),
        scope,
      );
      yield* Deferred.succeed(restoring, RESTORING_NOTICE);
      yield* Effect.yieldNow;
      expect(events).toEqual([`notice:${RESTORING_NOTICE}`]);

      // Passing 2 seconds must NOT overwrite the restoring notice with "Starting Matter…".
      yield* TestClock.adjust(STARTING_SHOWN_MS * 2);
      expect(events).toEqual([`notice:${RESTORING_NOTICE}`]);

      // Window opens -> notice hides once.
      yield* Context.get(ctx, Starting).opened;
      yield* Effect.yieldNow;
      expect(events).toEqual([`notice:${RESTORING_NOTICE}`, "hide"]);
      yield* Scope.close(scope, Exit.void);
    }),
);

it.effect(
  "Starting updates an already-visible starting notice in place when restoring arrives after 2s, and hides if the start fails",
  () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const restoring = yield* Deferred.make<string>();
      const wait = {
        show: Effect.sync(() => void events.push("show:starting")),
        notice: (text: string) => Effect.sync(() => void events.push(`notice:${text}`)),
        hide: Effect.sync(() => void events.push("hide")),
      };
      const scope = yield* Scope.make();
      yield* Layer.buildWithScope(Starting.layer(wait, Deferred.await(restoring)), scope);
      yield* TestClock.adjust(STARTING_SHOWN_MS);
      expect(events).toEqual(["show:starting"]);

      yield* Deferred.succeed(restoring, RESTORING_NOTICE);
      yield* Effect.yieldNow;
      expect(events).toEqual(["show:starting", `notice:${RESTORING_NOTICE}`]);

      // Start fails without window opening -> scope closes and hides once.
      yield* Scope.close(scope, Exit.void);
      expect(events).toEqual(["show:starting", `notice:${RESTORING_NOTICE}`, "hide"]);
    }),
);

// ---------------------------------------------------------------------------
// 13. Real built `server-process.mjs`: IPC `restoring` before `listening` / `failed`,
//     and terminal-started server refuses pending migration
// ---------------------------------------------------------------------------

describe("real server-process IPC and terminal refusal", () => {
  const root = resolve("artifacts", `home-restore-server-${randomUUID()}`);
  const entry = join(root, "dist", "desktop", "server-process.mjs");

  beforeAll(async () => {
    await mkdir(join(root, "dist"), { recursive: true });
    await symlink(resolve("src/themes"), join(root, "dist", "themes"));
    await symlink(resolve("artifacts/test"), join(root, "dist", "quark-host"));
    await writeFile(join(root, "package.json"), JSON.stringify({ version: "2026.11.29.21" }));
    await build({
      ...serverProgram(entry, {
        __MATTER_BUILD__: JSON.stringify(__MATTER_BUILD__),
        __MATTER_RUNTIME__: JSON.stringify(__MATTER_RUNTIME__),
        __MATTER_TEST_SITE__: JSON.stringify(""),
      }),
      sourcemap: false,
      logLevel: "silent",
    });
  });

  afterAll(() =>
    Effect.runPromise(
      removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    ),
  );

  test("forked with shell: true, server-process sends restoring BEFORE listening and restores the home", async () => {
    const prepared = await prepareRehearsalHome(await tempFolder("restore-ipc-ok"));
    const run = await runRehearsalB(prepared, { stopAt: "after-header" });
    const values = { ...testStart(prepared.home, root), shell: true };
    const child = trackChild(
      fork(entry, [JSON.stringify(values)], {
        execArgv: [],
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: cleanEnv(),
      }),
    );
    const messages: ServerSaid[] = [];
    const settled = new Promise<ServerSaid[]>((resolveMsg) => {
      child.on("message", (msg: ServerSaid) => {
        messages.push(msg);
        if (msg.type === "listening" || msg.type === "failed") resolveMsg(messages);
      });
    });
    const received = await settled;
    expect(received.map((m) => m.type)).toEqual(["restoring", "listening"]);

    child.disconnect();
    expect(await once(child, "exit")).toEqual([0, null]);
    await assertRestoredRehearsal(prepared, run);
  });

  test("forked with shell: true on a broken snapshot, server-process sends restoring then failed HOME_RESTORE_FAILED", async () => {
    const prepared = await prepareRehearsalHome(await tempFolder("restore-ipc-fail"));
    const run = await runRehearsalB(prepared, { stopAt: "after-header" });
    await writeFile(join(run.snapshotPath, RESTORE_FILE), "{broken");
    const values = { ...testStart(prepared.home, root), shell: true };
    const child = trackChild(
      fork(entry, [JSON.stringify(values)], {
        execArgv: [],
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: cleanEnv(),
      }),
    );
    const messages: ServerSaid[] = [];
    const settled = new Promise<ServerSaid[]>((resolveMsg) => {
      child.on("message", (msg: ServerSaid) => {
        messages.push(msg);
        if (msg.type === "listening" || msg.type === "failed") resolveMsg(messages);
      });
    });
    const received = await settled;
    expect(received.map((m) => m.type)).toEqual(["restoring", "failed"]);
    const failed = received[1];
    expect(failed?.type).toBe("failed");
    if (failed?.type === "failed") {
      expect(failed.problem.code).toBe("HOME_RESTORE_FAILED");
      expect(failed.problem.guidance).toContain(prepared.home);
      expect(failed.problem.guidance).toContain(run.snapshotPath);
    }
    expect(await once(child, "exit")).toEqual([1, null]);
  });

  test("started from a terminal without a shell, server-process refuses a pending migration, tells the person to open Matter, and changes nothing", async () => {
    const prepared = await prepareRehearsalHome(await tempFolder("restore-terminal"));
    await runRehearsalB(prepared, { stopAt: "after-header" });
    const before = await homeTree(prepared.home);

    const child = trackChild(
      spawn(process.execPath, [entry], {
        stdio: ["ignore", "pipe", "pipe"],
        env: cleanEnv({ MATTER_HOME: prepared.home }),
      }),
    );
    let stderr = "";
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const [code] = await once(child, "exit");
    expect(code).toBe(1);
    expect(stderr).toMatch(/Open Matter/);
    expect(stderr).toContain(prepared.home);
    expect(await homeTree(prepared.home)).toEqual(before);
  });
});
