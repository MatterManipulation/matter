import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { backupsFolder, type Migrating, migratingFile } from "../src/home/migrating.ts";
import { openingHome } from "../src/shell/home-opening.ts";
import { manifestFile, readStart, writeStart } from "../src/updates/app-folder.ts";
import { choose } from "../src/updates/choose.ts";
import { LOADER_VERSION, unfit } from "../src/updates/eligible.ts";
import { signManifest } from "../src/updates/manifest.ts";
import { homeTree } from "./home-tree.ts";
import { restartsInto } from "./loader-gates.ts";
import { placeCode } from "./placed-code.ts";
import { testSigner, trustedKeys } from "./release-signers.ts";
import { tempFolder } from "./temp-folder.ts";

const release = testSigner("release-1");
const keys = trustedKeys(release);
const HERE = { platform: "linux-x64", electron: 43 } as const;
/** The app's own code, which opens format 7 alone. */
const OWN = "2026.11.01.10";
/** The version before the migration, which opens format 8 alone. */
const BEFORE = "2026.11.01.11";
/** The version migrating the home from 8 to 9, which opens both. */
const MIGRATING = "2026.11.01.12";
const SNAPSHOT = "format-8-20261129-1819";

/** A home `MIGRATING` has migrated to format 9 (its `home.json` says so),
 * with the code before it and itself downloaded. */
async function migratedHome(): Promise<string> {
  const home = await tempFolder("migrating");
  writeFileSync(join(home, "home.json"), `${JSON.stringify({ format: 9 })}\n`);
  place(home, BEFORE, 8, 8);
  place(home, MIGRATING, 8, 9);
  return home;
}

function place(home: string, version: string, minHomeFormat: number, homeFormat: number) {
  placeCode(home, version);
  writeFileSync(
    manifestFile(home, version),
    signManifest(
      {
        version,
        ...HERE,
        minLoader: LOADER_VERSION,
        minHomeFormat,
        homeFormat,
        archive: { url: "https://example.test/a.tar.gz", size: 10, sha256: "0".repeat(64) },
      },
      [release],
    ),
  );
}

/** Its record, and its snapshot's folder unless `snapshot` is false. */
function record(home: string, fields: Partial<Migrating> = {}, snapshot = true) {
  const written: Migrating = {
    from: 8,
    to: 9,
    by: MIGRATING,
    phase: "migrating",
    snapshot: SNAPSHOT,
    ...fields,
  };
  writeFileSync(migratingFile(home), `${JSON.stringify(written)}\n`);
  if (snapshot) mkdirSync(join(backupsFolder(home), written.snapshot), { recursive: true });
}

const options = (home: string, own = { minHomeFormat: 7, homeFormat: 7 }) => ({
  home,
  bundled: { root: "/app", version: OWN, ...own },
  here: HERE,
  keys,
  log: () => {},
});

const runs = (home: string, own?: { minHomeFormat: number; homeFormat: number }) => {
  const chosen = choose(options(home, own));
  return chosen.kind === "run" ? chosen.run.version : chosen.problem.code;
};

/** Its tries spent: the next pick marks it bad. */
const triedTwice = (home: string) => writeStart(home, MIGRATING, { state: "trying", tries: 2 });

test("under a migration, each version but the one migrating opens the home as its format before", () => {
  const home = { kind: "format", format: 9, pending: { from: 8, by: MIGRATING } } as const;
  const at = (version: string, minHomeFormat: number, homeFormat: number) =>
    unfit(
      { version, ...HERE, minLoader: LOADER_VERSION, minHomeFormat, homeFormat },
      { ...HERE, loader: LOADER_VERSION, home },
    );
  expect(at(MIGRATING, 9, 9)).toBeUndefined();
  expect(at(MIGRATING, 8, 8)).toBe("homeNewer");
  expect(at(BEFORE, 8, 8)).toBeUndefined();
  expect(at(BEFORE, 9, 9)).toBe("homeOlder");
  expect(at(OWN, 8, 8)).toBeUndefined();
});

test("a migration that never started well falls back to the code before it, as the home was", async () => {
  const home = await migratedHome();
  record(home);
  expect(runs(home)).toBe(MIGRATING);
  triedTwice(home);
  // home.json says 9, but the code before opens 8, the record's from.
  expect(runs(home)).toBe(BEFORE);
  expect(readStart(home, MIGRATING)).toEqual({ state: "bad" });
});

test("the app's own code falls back across a migration by the same rule", async () => {
  const home = await tempFolder("migrating");
  writeFileSync(join(home, "home.json"), `${JSON.stringify({ format: 8 })}\n`);
  place(home, MIGRATING, 7, 8);
  record(home, { from: 7, to: 8 });
  writeStart(home, MIGRATING, { state: "trying", tries: 2 });
  expect(openingHome(options(home)).kind).toBe("ready");
  expect(runs(home)).toBe(OWN);
});

/** A home whose header says `format`, `MIGRATING` migrating it from 8 to 9,
 * its snapshot lost as `lost` says. */
type Lost = "missing" | "file" | "link" | "linked backups";
async function lostSnapshot(format: number, lost: Lost) {
  const home = await tempFolder("migrating");
  writeFileSync(join(home, "home.json"), `${JSON.stringify({ format })}\n`);
  place(home, BEFORE, 8, 8);
  place(home, MIGRATING, 8, 9);
  record(home, {}, false);
  const real = join(home, "kept-elsewhere", SNAPSHOT);
  mkdirSync(real, { recursive: true });
  if (lost === "file") {
    mkdirSync(backupsFolder(home));
    writeFileSync(join(backupsFolder(home), SNAPSHOT), "not a folder");
  }
  if (lost === "link") {
    mkdirSync(backupsFolder(home));
    symlinkSync(real, join(backupsFolder(home), SNAPSHOT));
  }
  if (lost === "linked backups") symlinkSync(join(home, "kept-elsewhere"), backupsFolder(home));
  return home;
}

// Windows makes links only with privileges a test doesn't have.
const LOST: readonly Lost[] = [
  "missing",
  "file",
  ...(process.platform === "win32" ? [] : (["link", "linked backups"] as const)),
];

describe.each(LOST)("a pending migration whose snapshot is %s", (lost) => {
  test.each([8, 9])("lets only code that opens its to run, its header at %i", async (format) => {
    const home = await lostSnapshot(format, lost);
    // The code before never opens what the newer one may have changed.
    expect(runs(home)).toBe(MIGRATING);
    triedTwice(home);
    const before = await homeTree(home);
    const opened = openingHome(options(home));
    expect(opened).toMatchObject({
      kind: "refused",
      problem: { code: "HOME_FORMAT_MISMATCH" },
    });
    if (opened.kind === "refused") {
      expect(opened.problem.message).toMatch(/interrupted/i);
      expect(opened.problem.guidance).toContain(join(backupsFolder(home), SNAPSHOT));
      expect(opened.problem.guidance).toContain(home);
      expect(opened.problem.guidance).not.toMatch(/format 9/);
    }
    expect(runs(home)).toBe("HOME_FORMAT_MISMATCH");
    expect(await homeTree(home)).toEqual(before);
  });
});

test.each([
  ["a from that isn't below its to", { from: 9, to: 9 }, 9],
  ["a from above its to", { from: 9, to: 8 }, 9],
  ["a pending record beside a header at neither end", { from: 7, to: 8 }, 9],
  [
    "a committed record beside a header that isn't its to",
    { phase: "committed", from: 8, to: 9 },
    8,
  ],
] as const)("%s refuses the start unchanged", async (_name, fields, format) => {
  const home = await migratedHome();
  writeFileSync(join(home, "home.json"), `${JSON.stringify({ format })}\n`);
  record(home, fields);
  const before = await homeTree(home);
  expect(openingHome(options(home))).toMatchObject({
    kind: "refused",
    problem: { code: "HOME_MIGRATION_UNREADABLE" },
  });
  expect(runs(home)).toBe("HOME_MIGRATION_UNREADABLE");
  expect(await homeTree(home)).toEqual(before);
});

test("a pending record whose header is still at its from holds as one at its to", async () => {
  const home = await migratedHome();
  writeFileSync(join(home, "home.json"), `${JSON.stringify({ format: 8 })}\n`);
  record(home);
  expect(runs(home)).toBe(MIGRATING);
  triedTwice(home);
  expect(runs(home)).toBe(BEFORE);
});

test.each(["../elsewhere", "a/b", "a\\b", "/tmp", "C:\\backups", "..", ".", "", "a\u0000b"])(
  "a snapshot named %j, no folder name in backups/, refuses the start unchanged",
  async (name) => {
    const home = await migratedHome();
    // A folder the name would reach, were it taken as a path.
    mkdirSync(join(home, "elsewhere"));
    writeFileSync(
      migratingFile(home),
      JSON.stringify({ from: 8, to: 9, by: MIGRATING, phase: "migrating", snapshot: name }),
    );
    const before = await homeTree(home);
    expect(openingHome(options(home))).toMatchObject({
      kind: "refused",
      problem: { code: "HOME_MIGRATION_UNREADABLE", home },
    });
    expect(runs(home)).toBe("HOME_MIGRATION_UNREADABLE");
    expect(await homeTree(home)).toEqual(before);
  },
);

test.each([
  ".hidden",
  "snapshot with spaces",
  "format-8-données",
  ...(process.platform === "win32" ? [] : ["format-8-2026-11-29T18:19:00Z"]),
])("a snapshot named %j, a folder name in backups/, holds the record", async (name) => {
  const home = await migratedHome();
  record(home, { snapshot: name });
  triedTwice(home);
  expect(runs(home)).toBe(BEFORE);
});

test.each([
  ["not JSON", "{not json"],
  [
    "a phase this loader doesn't know",
    JSON.stringify({ from: 8, to: 9, by: MIGRATING, phase: "later", snapshot: SNAPSHOT }),
  ],
  ["no to", JSON.stringify({ from: 8, by: MIGRATING, phase: "migrating", snapshot: SNAPSHOT })],
  [
    "a by that is no version",
    JSON.stringify({ from: 8, to: 9, by: "latest", phase: "migrating", snapshot: SNAPSHOT }),
  ],
])(
  "a record that can't be read (%s) refuses the start unchanged, in every gate",
  async (_name, text) => {
    const home = await migratedHome();
    mkdirSync(join(backupsFolder(home), SNAPSHOT), { recursive: true });
    writeFileSync(migratingFile(home), text);
    const before = await homeTree(home);
    expect(openingHome(options(home))).toMatchObject({
      kind: "refused",
      problem: { code: "HOME_MIGRATION_UNREADABLE" },
    });
    expect(runs(home)).toBe("HOME_MIGRATION_UNREADABLE");
    expect(await homeTree(home)).toEqual(before);
    expect(
      await restartsInto({
        home,
        running: OWN,
        version: MIGRATING,
        keys,
        electron: 43,
        platform: "linux-x64",
      }),
    ).toBe(false);
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a record Matter may not read refuses the start",
  async () => {
    const home = await migratedHome();
    record(home);
    chmodSync(migratingFile(home), 0o000);
    try {
      expect(runs(home)).toBe("HOME_MIGRATION_UNREADABLE");
    } finally {
      chmodSync(migratingFile(home), 0o600);
    }
  },
);

test("a record that keys a later Matter added is read for what the loader reads", async () => {
  const home = await migratedHome();
  mkdirSync(join(backupsFolder(home), SNAPSHOT), { recursive: true });
  writeFileSync(
    migratingFile(home),
    JSON.stringify({
      from: 8,
      to: 9,
      by: MIGRATING,
      phase: "migrating",
      snapshot: SNAPSHOT,
      steps: [9],
    }),
  );
  triedTwice(home);
  expect(runs(home)).toBe(BEFORE);
});

test("a committed record changes no format, and the version that committed is never marked bad for the tries before", async () => {
  const home = await migratedHome();
  record(home, { phase: "committed" });
  triedTwice(home);
  const chosen = choose(options(home));
  expect(chosen).toMatchObject({ kind: "run", run: { version: MIGRATING, tries: 0 } });
  expect(chosen.kind === "run" && chosen.trying).toBeUndefined();
  // Its good start is written, so the record retired after it leaves it good.
  expect(readStart(home, MIGRATING)).toEqual({ state: "good" });
  rmSync(migratingFile(home));
  expect(runs(home)).toBe(MIGRATING);
  expect(readStart(home, MIGRATING)).toEqual({ state: "good" });

  // Committed by another version: the one tried twice gives way, and the
  // code before, which opens 8, can't open home.json's 9.
  const other = await migratedHome();
  record(other, { phase: "committed", by: "2026.11.01.13" });
  triedTwice(other);
  expect(runs(other)).toBe("HOME_FORMAT_MISMATCH");
});

test("a committed version is marked started only when its manifest checks for its folder", async () => {
  const home = await migratedHome();
  record(home, { phase: "committed" });
  triedTwice(home);
  // Its manifest signed by a key this loader doesn't hold.
  const stranger = testSigner("release-9");
  writeFileSync(
    manifestFile(home, MIGRATING),
    signManifest(
      {
        version: MIGRATING,
        ...HERE,
        minLoader: LOADER_VERSION,
        minHomeFormat: 8,
        homeFormat: 9,
        archive: { url: "https://example.test/a.tar.gz", size: 10, sha256: "0".repeat(64) },
      },
      [stranger],
    ),
  );
  expect(runs(home, { minHomeFormat: 9, homeFormat: 9 })).toBe(OWN);
  expect(readStart(home, MIGRATING)).toEqual({ state: "trying", tries: 2 });
});

test("the restart gate reads the same record", async () => {
  const home = await tempFolder("migrating");
  writeFileSync(join(home, "home.json"), `${JSON.stringify({ format: 9 })}\n`);
  place(home, BEFORE, 8, 8);
  const into = () =>
    restartsInto({
      home,
      running: OWN,
      version: BEFORE,
      keys,
      electron: 43,
      platform: "linux-x64",
    });
  expect(await into()).toBe(false);
  record(home);
  expect(await into()).toBe(true);
  record(home, { phase: "committed" });
  expect(await into()).toBe(false);
});
