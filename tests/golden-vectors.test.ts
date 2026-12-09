import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp, lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { FIRST_PUBLIC_HOME_FORMAT, stampHome } from "../src/home/home-format.ts";
import {
  backupsFolder,
  type Migrating,
  migratingFile,
  readMigrating,
} from "../src/home/migrating.ts";
import { restoreHome, validateSnapshot } from "../src/home/restore.ts";
import { DEFAULT_PREFERENCES, toolCallsShown } from "../src/sdk/preferences.ts";
import { openingHome } from "../src/shell/home-opening.ts";
import { choose } from "../src/updates/choose.ts";
import { LOADER_VERSION, readHomeAt } from "../src/updates/eligible.ts";
import { signManifest, verifyManifest } from "../src/updates/manifest.ts";
import { GOLDEN_ID, GOLDEN_LATEST, GOLDEN_PRIVATE, GOLDEN_PUBLIC } from "./golden-vectors.ts";
import { homeTree } from "./home-tree.ts";
import { tempFolder } from "./temp-folder.ts";

const TRUSTING = { [GOLDEN_ID]: GOLDEN_PUBLIC };

/** What the loader reads of the golden latest.json: its signed fields but the unknown ones. */
const MANIFEST = {
  version: "2026.11.29.18",
  platform: "darwin-arm64",
  electron: 43,
  minLoader: 1,
  homeFormat: 8,
  minHomeFormat: 7,
  archive: {
    url: "https://mattermanipulation.com/updates/darwin-arm64/Matter-2026.11.29.18.tar.gz",
    size: 123456789,
    sha256: "8f14e45fceea167a5a36dedd4bea2543c6f3d8a4e0f5c3b2a1908f7e6d5c4b3a",
  },
};

test("the loader's version and the public floor are what every Alpha loader holds", () => {
  expect(LOADER_VERSION).toBe(1);
  expect(FIRST_PUBLIC_HOME_FORMAT).toBe(7);
});

test("the golden latest.json verifies by its literal key, its unknown fields kept out", () => {
  expect(verifyManifest(GOLDEN_LATEST, TRUSTING)).toEqual(MANIFEST);
});

test("signing its fields again with the literal key gives its exact bytes", () => {
  const { signatures: _, ...fields } = JSON.parse(GOLDEN_LATEST);
  expect(signManifest(fields, [{ id: GOLDEN_ID, pem: GOLDEN_PRIVATE }])).toBe(GOLDEN_LATEST);
});

test("the same document with other spacing and key order verifies: the signature is over its canonical bytes", () => {
  const document = JSON.parse(GOLDEN_LATEST);
  const reordered = Object.fromEntries(Object.entries(document).reverse());
  expect(verifyManifest(JSON.stringify(reordered), TRUSTING)).toEqual(MANIFEST);
});

test("a change to any signed byte, an unknown field's deep inside it among them, refuses it", () => {
  const document = JSON.parse(GOLDEN_LATEST);
  document.later.nested.deep[1][1].three = 3;
  expect(() => verifyManifest(JSON.stringify(document), TRUSTING)).toThrow(
    expect.objectContaining({ code: "UPDATE_UNTRUSTED" }),
  );
  // A field named twice is read as JSON reads it, the last, which is what is verified.
  const twice = GOLDEN_LATEST.replace('"electron": 43', '"electron": 44,\n  "electron": 43');
  expect(verifyManifest(twice, TRUSTING)).toEqual(MANIFEST);
  const lastChanged = GOLDEN_LATEST.replace('"electron": 43', '"electron": 43,\n  "electron": 44');
  expect(() => verifyManifest(lastChanged, TRUSTING)).toThrow(
    expect.objectContaining({ code: "UPDATE_UNTRUSTED" }),
  );
});

/** home.json as the stamp writes it, and as a later Matter might. */
const HOME_JSON = '{\n  "format": 7\n}\n';
const LATER_HOME_JSON = '{"format":8,"since":"a later Matter"}';
const PENDING = `{"from":7,"to":8,"by":"2026.11.29.18","phase":"migrating","snapshot":"format-7-2026-11-29-1819"}`;
const COMMITTED = `{"from":7,"to":8,"by":"2026.11.29.18","phase":"committed","snapshot":"format-7-2026-11-29-1819","removedAfter":"a good start"}`;

const options = (home: string) => ({
  home,
  bundled: { root: "/app", version: "2026.11.01.10", minHomeFormat: 7, homeFormat: 8 },
  here: { platform: "darwin-arm64", electron: 43 },
  keys: undefined,
  log: () => {},
});

test("the stamp writes home.json's header as it is frozen", async () => {
  const home = await tempFolder("golden");
  stampHome(home, 7);
  expect(readFileSync(join(home, "home.json"), "utf8")).toBe(HOME_JSON);
});

test.each([
  ["the stamp's home.json", HOME_JSON, undefined, { kind: "format", format: 7 }],
  ["a later Matter's home.json", LATER_HOME_JSON, undefined, { kind: "format", format: 8 }],
  [
    "a pending migrating.json",
    LATER_HOME_JSON,
    PENDING,
    { kind: "format", format: 8, pending: { from: 7, by: "2026.11.29.18" } },
  ],
  [
    "a committed migrating.json",
    LATER_HOME_JSON,
    COMMITTED,
    { kind: "format", format: 8, committed: "2026.11.29.18" },
  ],
] as const)("%s, as literal text, is read by every gate", async (_name, header, record, read) => {
  const home = await tempFolder("golden");
  writeFileSync(join(home, "home.json"), header);
  if (record) {
    writeFileSync(migratingFile(home), record);
    mkdirSync(join(backupsFolder(home), "format-7-2026-11-29-1819"), { recursive: true });
  }
  expect(readHomeAt(home)).toEqual(read);
  expect(openingHome(options(home))).toMatchObject({ kind: "ready" });
  expect(choose(options(home))).toMatchObject({ kind: "run", run: { kind: "bundled" } });
});

test("migrating.json with extra top-level keys from a later version is read identically to one without them", async () => {
  const plainPending = await tempFolder("golden-mig-plain");
  const extraPending = await tempFolder("golden-mig-extra");
  writeFileSync(migratingFile(plainPending), PENDING);
  writeFileSync(
    migratingFile(extraPending),
    JSON.stringify({
      ...JSON.parse(PENDING),
      digest: "sha256:future",
      steps: [8],
      note: "added by a later Matter",
    }),
  );
  const expectedPending: Migrating = {
    from: 7,
    to: 8,
    by: "2026.11.29.18",
    phase: "migrating",
    snapshot: "format-7-2026-11-29-1819",
  };
  expect(readMigrating(plainPending)).toEqual(expectedPending);
  expect(readMigrating(extraPending)).toEqual(readMigrating(plainPending));

  const plainCommitted = await tempFolder("golden-mig-committed-plain");
  const extraCommitted = await tempFolder("golden-mig-committed-extra");
  const { removedAfter: _, ...withoutExtra } = JSON.parse(COMMITTED);
  writeFileSync(migratingFile(plainCommitted), JSON.stringify(withoutExtra));
  writeFileSync(migratingFile(extraCommitted), COMMITTED);
  expect(readMigrating(extraCommitted)).toEqual(readMigrating(plainCommitted));
  expect(readMigrating(extraCommitted)).toEqual({ ...expectedPending, phase: "committed" });
});

const GOLDEN_SNAPSHOT = resolve("tests/fixtures/restore-snapshot-v1");

test("the golden restore.json's unknown top-level keys are ignored identically to a minimal v1 inventory", async () => {
  const raw = JSON.parse(readFileSync(join(GOLDEN_SNAPSHOT, "restore.json"), "utf8")) as Record<
    string,
    unknown
  >;
  // The committed golden fixture carries unknown top-level keys.
  expect(raw.createdBy).toBe("2026.12.01.00");
  expect(raw.note).toBe("golden v1 snapshot");

  const homeWithExtra = await tempFolder("golden-restore-extra");
  const homeMinimal = await tempFolder("golden-restore-minimal");
  await cp(GOLDEN_SNAPSHOT, join(backupsFolder(homeWithExtra), "snap"), { recursive: true });
  await cp(GOLDEN_SNAPSHOT, join(backupsFolder(homeMinimal), "snap"), { recursive: true });
  const minimal = { version: raw.version, homeJson: raw.homeJson, roots: raw.roots };
  await writeFile(
    join(backupsFolder(homeMinimal), "snap", "restore.json"),
    `${JSON.stringify(minimal, null, 2)}\n`,
  );

  const a = await Effect.runPromise(validateSnapshot(homeWithExtra, "snap", 7));
  const b = await Effect.runPromise(validateSnapshot(homeMinimal, "snap", 7));
  expect({
    homeJsonBytes: a.homeJsonBytes,
    homeJsonMode: a.homeJsonMode,
    roots: a.roots,
    blobs: a.blobs,
  }).toEqual({
    homeJsonBytes: b.homeJsonBytes,
    homeJsonMode: b.homeJsonMode,
    roots: b.roots,
    blobs: b.blobs,
  });
});

test("the golden v1 restore snapshot fixture validates and restores a home exactly, leaving the snapshot untouched", async () => {
  const home = await tempFolder("golden-restore");
  const snapshotName = "golden-v1";
  const snapshotPath = join(backupsFolder(home), snapshotName);
  await cp(GOLDEN_SNAPSHOT, snapshotPath, { recursive: true });
  const snapshotBefore = await homeTree(snapshotPath);

  // Dirty format-8 state: modified settings, created absent file, corrupted tree, unrelated sibling.
  await writeFile(join(home, "home.json"), '{\n  "format": 8\n}\n');
  await writeFile(join(home, "view-preferences.json"), '{"format8":true}\n');
  await writeFile(join(home, "created-by-migration.json"), '{"created":true}\n');
  await mkdir(join(home, "nested-tree", "extra"), { recursive: true });
  await writeFile(join(home, "nested-tree", "extra", "junk.txt"), "remove me");
  await writeFile(join(home, "nested-tree", "hello.txt"), "overwritten");
  await writeFile(join(home, "untouched.txt"), "stays byte-identical\n");

  const record: Migrating = {
    from: 7,
    to: 8,
    by: "2026.12.01.00",
    phase: "migrating",
    snapshot: snapshotName,
  };
  await writeFile(migratingFile(home), `${JSON.stringify(record)}\n`);

  const validated = await Effect.runPromise(validateSnapshot(home, snapshotName, 7));
  expect(validated.roots).toHaveLength(3);

  await Effect.runPromise(restoreHome(home, record));

  expect(await readFile(join(home, "home.json"), "utf8")).toBe(HOME_JSON);
  expect(await readFile(join(home, "view-preferences.json"), "utf8")).toBe(
    '{\n  "notify": "both",\n  "timeFormat": "24h"\n}\n',
  );
  await expect(lstat(join(home, "created-by-migration.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(lstat(join(home, "nested-tree", "extra"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(home, "nested-tree", "hello.txt"), "utf8")).toBe(
    "Hello from format 7.\n",
  );
  expect(await readFile(join(home, "nested-tree", "sub", "empty.txt"), "utf8")).toBe("");
  expect((await lstat(join(home, "nested-tree", "empty-dir"))).isDirectory()).toBe(true);
  expect(await readdir(join(home, "nested-tree", "empty-dir"))).toEqual([]);
  expect((await lstat(join(home, "nested-tree", "sub", "deep-empty"))).isDirectory()).toBe(true);
  expect(await readdir(join(home, "nested-tree", "sub", "deep-empty"))).toEqual([]);
  expect(await readFile(join(home, "untouched.txt"), "utf8")).toBe("stays byte-identical\n");
  await expect(lstat(migratingFile(home))).rejects.toMatchObject({ code: "ENOENT" });
  if (process.platform !== "win32") {
    expect((await lstat(join(home, "home.json"))).mode & 0o777).toBe(0o600);
    expect((await lstat(join(home, "view-preferences.json"))).mode & 0o777).toBe(0o600);
    expect((await lstat(join(home, "nested-tree", "sub", "empty.txt"))).mode & 0o777).toBe(0o644);
    expect((await lstat(join(home, "nested-tree", "empty-dir"))).mode & 0o777).toBe(0o700);
  }
  expect(await homeTree(snapshotPath)).toEqual(snapshotBefore);
});

test("format 7 sparse preference defaults are frozen: changing a default requires migrating absent keys first", () => {
  expect(DEFAULT_PREFERENCES).toEqual({
    notify: "notification",
    timeFormat: "system",
    resume: "always",
    send: "enter",
    toolCalls: "showAll",
    wrapCode: false,
    fallback: "wait",
    shortcuts: [],
    favourites: [],
    agentChoices: [],
    quickAnswers: undefined,
    idleCompaction: "auto",
    autoCompactTargets: [],
  });
  expect(toolCallsShown({}, {})).toBe("showAll");
  expect(toolCallsShown({}, { codes: true })).toBe("showAll");
  expect(toolCallsShown({}, { codes: false })).toBe("zen");
});
