import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, test } from "vitest";
import { HOME_FORMAT, MIN_HOME_FORMAT, openHome, startHome } from "../src/home/home-format.ts";
import { compareVersions, isVersion, versionAt } from "../src/sdk/date-version.ts";
import { openingHome } from "../src/shell/home-opening.ts";
import {
  codeOf,
  flushFolder,
  manifestFile,
  readStart,
  writeStart,
} from "../src/updates/app-folder.ts";
import {
  choose,
  markGoodStart,
  markStarted,
  ownVersion,
  uncountStart,
} from "../src/updates/choose.ts";
import { LOADER_VERSION } from "../src/updates/eligible.ts";
import { signManifest } from "../src/updates/manifest.ts";
import { pick } from "../src/updates/pick.ts";
import { startWatch } from "../src/updates/start-watch.ts";
import { homeTree } from "./home-tree.ts";
import { placeCode } from "./placed-code.ts";
import { type TestSigner, testSigner, trustedKeys } from "./release-signers.ts";

const signer = testSigner("release-1");
const keys = trustedKeys(signer);
/** Another key under the trusted ID. */
const other = { ...testSigner("other"), id: "release-1" };

let home: string;
const lines: string[] = [];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "matter-updates-start-"));
  startHome(home);
  lines.length = 0;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const bundled = {
  root: "/app/resources/app",
  version: "2026.11.01.10",
  homeFormat: HOME_FORMAT,
  minHomeFormat: MIN_HOME_FORMAT,
};
const here = { platform: "linux-x64", electron: 43 } as const;
const manifest = (version: string, electron = 43, homeFormat = HOME_FORMAT) => ({
  version,
  platform: "linux-x64",
  electron,
  minLoader: 1,
  homeFormat,
  minHomeFormat: homeFormat,
  archive: { url: "https://example.test/a.tar.gz", size: 10, sha256: "0".repeat(64) },
});

/** A downloaded version in place, as a finished download leaves it. */
function place(
  version: string,
  options: { electron?: number; homeFormat?: number; signer?: TestSigner } = {},
) {
  placeCode(home, version);
  writeFileSync(
    manifestFile(home, version),
    signManifest(manifest(version, options.electron, options.homeFormat), [
      options.signer ?? signer,
    ]),
  );
}

const start = () => choose({ home, bundled, here, keys, log: (line) => lines.push(line) });
/** A start that runs, as most do. */
function ran() {
  const chosen = start();
  if (chosen.kind !== "run") throw new Error(`refused: ${chosen.problem.report}`);
  return chosen;
}

test("the pick is the newest version that checks, wants this Electron and isn't bad; the app's own otherwise", () => {
  const placed = (version: string, start?: Parameters<typeof writeStart>[2], electron = 43) => ({
    version,
    manifest: manifest(version, electron),
    start,
  });
  const input = (list: ReturnType<typeof placed>[]) => ({
    bundled: { ...here, ...bundled, minLoader: LOADER_VERSION },
    here: {
      ...here,
      loader: LOADER_VERSION,
      home: { kind: "format", format: HOME_FORMAT } as const,
    },
    placed: list,
  });

  expect(pick(input([])).run).toEqual({
    kind: "bundled",
    version: bundled.version,
    homeFormat: HOME_FORMAT,
  });
  expect(pick(input([placed("2026.11.01.11"), placed("2026.11.01.12")])).run).toMatchObject({
    kind: "placed",
    version: "2026.11.01.12",
    tries: 1,
  });
  expect(
    pick(input([placed("2026.11.01.11"), placed("2026.11.01.12", { state: "bad" })])).run,
  ).toMatchObject({
    version: "2026.11.01.11",
  });
  expect(
    pick(input([placed("2026.11.01.11"), placed("2026.11.01.12", undefined, 44)])).run,
  ).toMatchObject({
    version: "2026.11.01.11",
  });
  // Not newer than the app's own: the app's own runs.
  expect(pick(input([placed("2026.11.01.10"), placed("2026.10.30.09")])).run?.kind).toBe("bundled");
  // One whose manifest didn't check is never run.
  expect(
    pick({
      ...input([]),
      placed: [{ version: "2026.11.01.11", manifest: undefined, start: undefined }],
    }).run?.kind,
  ).toBe("bundled");
  // A version that started well isn't counted again.
  expect(pick(input([placed("2026.11.01.11", { state: "good" })])).run).toMatchObject({ tries: 0 });
  // Tried twice without starting well: marked bad, and the one before runs.
  expect(
    pick(
      input([
        placed("2026.11.01.11", { state: "good" }),
        placed("2026.11.01.12", { state: "trying", tries: 2 }),
      ]),
    ),
  ).toEqual({
    run: { kind: "placed", version: "2026.11.01.11", homeFormat: HOME_FORMAT, tries: 0 },
    failed: ["2026.11.01.12"],
  });
});

test("a newer app beats an older download, and a tie goes to the app", () => {
  place("2026.11.01.11");
  writeStart(home, "2026.11.01.11", { state: "good" });
  const run = (version: string) =>
    choose({ home, bundled: { ...bundled, version }, here, keys, log: () => {} });
  expect(run("2026.11.01.10")).toMatchObject({
    run: { kind: "placed", version: "2026.11.01.11" },
  });
  // Reinstalled from a newer download: the app's own code runs.
  expect(run("2026.11.01.11")).toMatchObject({
    run: { kind: "bundled", version: "2026.11.01.11", homeFormat: HOME_FORMAT },
  });
  expect(run("2026.11.02.09")).toMatchObject({
    run: { kind: "bundled", version: "2026.11.02.09" },
  });
});

test("versions are a UTC date and hour, compared part by part as numbers", () => {
  expect(versionAt(new Date("2026-11-01T21:59:00Z"))).toBe("2026.11.01.21");
  expect(versionAt(new Date("2026-01-05T03:00:00+05:00"))).toBe("2026.01.04.22");
  expect(compareVersions("2026.11.01.09", "2026.11.01.10")).toBeLessThan(0);
  expect(compareVersions("2026.12.01.00", "2026.11.30.23")).toBeGreaterThan(0);
  expect(compareVersions("2026.11.01.21", "2026.11.01.21")).toBe(0);
  // As text, "2026.11.1.9" would sort after "2026.11.01.10".
  expect(compareVersions("2026.11.1.9", "2026.11.01.10")).toBeLessThan(0);
  // A checkout's own version, whatever it is, is older than any stamped one.
  expect(compareVersions("0.1.0-dev", "2026.11.01.10")).toBeLessThan(0);
  expect(isVersion("2026.11.01.21")).toBe(true);
  for (const other of ["0.1.0", "2026.11.1.21", "2026.13.01.00", "2026.11.01.24", "2026.11.01-21"])
    expect(isVersion(other)).toBe(false);
});

test("the app's own version is its stamp once packaged, and the hour it started from a checkout", () => {
  const root = mkdtempSync(join(tmpdir(), "matter-own-version-"));
  try {
    writeFileSync(join(root, "package.json"), JSON.stringify({ version: "2026.11.02.09" }));
    const started = new Date("2026-11-14T09:20:00Z");
    expect(ownVersion(root, true, started)).toBe("2026.11.02.09");
    // A checkout's package.json holds a version nothing was released with.
    writeFileSync(join(root, "package.json"), JSON.stringify({ version: "0.1.0" }));
    expect(ownVersion(root, false, started)).toBe("2026.11.14.09");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the loader makes a missing home at today's format", async () => {
  const made = join(home, "missing");
  expect(choose({ home: made, bundled, here, keys, log: () => {} })).toMatchObject({
    kind: "run",
    run: { homeFormat: HOME_FORMAT },
  });
  await Effect.runPromise(openHome(made));
  expect(JSON.parse(readFileSync(join(made, "home.json"), "utf8"))).toEqual({
    format: HOME_FORMAT,
  });
});

test.each([3, undefined, HOME_FORMAT + 1])(
  "the loader refuses home format %s before counting or marking a version",
  async (format) => {
    place("2026.11.01.12");
    writeStart(home, "2026.11.01.12", { state: "trying", tries: 2 });
    if (format === undefined) rmSync(join(home, "home.json"));
    else writeFileSync(join(home, "home.json"), JSON.stringify({ format }));
    const before = await homeTree(home);
    expect(start()).toMatchObject({ kind: "refused" });
    expect(await homeTree(home)).toEqual(before);
  },
);

test("two starts that stop before the good start mark the version bad, and the one before runs", () => {
  place("2026.11.01.11");
  writeStart(home, "2026.11.01.11", { state: "good" });
  place("2026.11.01.12");

  expect(start()).toEqual({
    kind: "run",
    root: codeOf(home, "2026.11.01.12"),
    run: { kind: "placed", version: "2026.11.01.12", homeFormat: HOME_FORMAT, tries: 1 },
    trying: "2026.11.01.12",
  });
  expect(start()).toMatchObject({ trying: "2026.11.01.12", run: { tries: 2 } });
  expect(start()).toEqual({
    kind: "run",
    root: codeOf(home, "2026.11.01.11"),
    run: { kind: "placed", version: "2026.11.01.11", homeFormat: HOME_FORMAT, tries: 0 },
  });
  expect(readStart(home, "2026.11.01.12")).toEqual({ state: "bad" });
  expect(
    lines.some((line) => line.includes("2026.11.01.12") && line.includes("won't run again")),
  ).toBe(true);
  // Never picked again.
  expect(ran().run.version).toBe("2026.11.01.11");
});

test("a good start ends the counting, and a start that only handed over isn't counted", () => {
  place("2026.11.01.12");
  start();
  uncountStart(home, "2026.11.01.12");
  expect(readStart(home, "2026.11.01.12")).toBeUndefined();
  start();
  start();
  uncountStart(home, "2026.11.01.12");
  expect(readStart(home, "2026.11.01.12")).toEqual({ state: "trying", tries: 1 });
  markStarted(home, "2026.11.01.12");
  for (let each = 0; each < 3; each++) expect(ran().run.version).toBe("2026.11.01.12");
  expect(readStart(home, "2026.11.01.12")).toEqual({ state: "good" });
});

test("a version signed by another key, or whose manifest names another version, isn't run", () => {
  place("2026.11.01.12", { signer: other });
  mkdirSync(codeOf(home, "2026.11.01.13"), { recursive: true });
  writeFileSync(
    manifestFile(home, "2026.11.01.13"),
    signManifest(manifest("2026.11.01.14"), [signer]),
  );
  expect(ran().run.kind).toBe("bundled");
  expect(
    lines.some((line) => line.includes("2026.11.01.12") && line.includes("signature by release-1")),
  ).toBe(true);
});

test("a fallback passes over code that can't open this home, and runs the app's own when it can", () => {
  place("2026.11.01.11", { homeFormat: HOME_FORMAT - 1 });
  writeStart(home, "2026.11.01.11", { state: "good" });
  place("2026.11.01.12");
  writeStart(home, "2026.11.01.12", { state: "trying", tries: 2 });
  expect(ran().run).toEqual({ kind: "bundled", version: bundled.version, homeFormat: HOME_FORMAT });
  expect(readStart(home, "2026.11.01.12")).toEqual({ state: "bad" });
});

test("when no code here opens the home, both gates refuse it before Electron gets a folder, and nothing is counted or marked", async () => {
  await cp(resolve("tests/fixtures/home-format-7"), home, { recursive: true });
  place("2026.11.01.11", { homeFormat: HOME_FORMAT - 1 });
  writeStart(home, "2026.11.01.11", { state: "good" });
  place("2026.11.01.12");
  writeStart(home, "2026.11.01.12", { state: "trying", tries: 2 });
  const before = await homeTree(home);
  // The app's own code is older than this home.
  const older = { ...bundled, homeFormat: HOME_FORMAT - 1, minHomeFormat: HOME_FORMAT - 1 };
  const options = { home, bundled: older, here, keys, log: (line: string) => lines.push(line) };
  expect(openingHome(options)).toMatchObject({
    kind: "refused",
    problem: { code: "HOME_FORMAT_MISMATCH", home },
  });
  expect(choose(options)).toMatchObject({
    kind: "refused",
    problem: { code: "HOME_FORMAT_MISMATCH", home },
  });
  expect(await homeTree(home)).toEqual(before);
});

test("when the app's own code can't open the home, a download older than it that can runs", () => {
  place("2026.11.01.09");
  writeStart(home, "2026.11.01.09", { state: "good" });
  const newer = { ...bundled, homeFormat: HOME_FORMAT + 1, minHomeFormat: HOME_FORMAT + 1 };
  const options = { home, bundled: newer, here, keys, log: () => {} };
  expect(openingHome(options)).toMatchObject({ kind: "ready" });
  expect(choose(options)).toMatchObject({
    kind: "run",
    root: codeOf(home, "2026.11.01.09"),
    run: { kind: "placed", version: "2026.11.01.09", tries: 0 },
  });
  // Where the app's own code can, it runs, as the newest of the two.
  expect(ran().run.kind).toBe("bundled");
});

test("a good start answers whether it is on disk: true once written good or when no try was counted, false when the write failed", () => {
  const said: string[] = [];
  const log = (line: string) => said.push(line);
  expect(markGoodStart(home, undefined, log)).toBe(true);
  place("2026.11.01.12");
  const chosen = start();
  expect(chosen).toMatchObject({ trying: "2026.11.01.12" });
  expect(markGoodStart(home, "2026.11.01.12", log)).toBe(true);
  expect(readStart(home, "2026.11.01.12")).toEqual({ state: "good" });
  expect(said).toEqual([]);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a good start that can't be written answers false and leaves the try counted",
  () => {
    const said: string[] = [];
    place("2026.11.01.12");
    start();
    const folder = join(home, "app", "2026.11.01.12");
    chmodSync(folder, 0o500);
    try {
      expect(markGoodStart(home, "2026.11.01.12", (line) => said.push(line))).toBe(false);
    } finally {
      chmodSync(folder, 0o700);
    }
    expect(readStart(home, "2026.11.01.12")).toEqual({ state: "trying", tries: 1 });
    expect(said).toEqual([expect.stringContaining("saying so failed")]);
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "the watch hears a good start only once it is on disk: a failed write leaves it starting, and the next call that writes it stops it",
  () => {
    place("2026.11.01.12");
    start();
    const did: string[] = [];
    const watch = startWatch({
      version: "2026.11.01.12",
      uncount: () => {},
      relaunch: () => did.push("relaunch"),
      log: () => {},
    });
    const heard = () => watch.started();
    const folder = join(home, "app", "2026.11.01.12");
    chmodSync(folder, 0o500);
    try {
      expect(markGoodStart(home, "2026.11.01.12", () => {}, heard)).toBe(false);
    } finally {
      chmodSync(folder, 0o700);
    }
    expect(markGoodStart(home, "2026.11.01.12", () => {}, heard)).toBe(true);
    // Started now: its end opens nothing.
    watch.ended("it quit");
    expect(did).toEqual([]);
    expect(readStart(home, "2026.11.01.12")).toEqual({ state: "good" });

    // A write that never lands leaves the watch starting: its end opens Matter again.
    const failing = startWatch({
      version: "2026.11.01.12",
      uncount: () => {},
      relaunch: () => did.push("relaunch"),
      log: () => {},
    });
    chmodSync(folder, 0o500);
    try {
      expect(
        markGoodStart(
          home,
          "2026.11.01.12",
          () => {},
          () => failing.started(),
        ),
      ).toBe(false);
    } finally {
      chmodSync(folder, 0o700);
    }
    failing.ended("it exited with 1");
    expect(did).toEqual(["relaunch"]);
  },
);

test.each(["EINVAL", "ENOTSUP", "EOPNOTSUPP"])(
  "a file system that can't flush a folder (%s) is gone on from: the file's own flush stands",
  (code) => {
    const home = mkdtempSync(join(tmpdir(), "matter-flush-"));
    try {
      const refuse = () => {
        throw Object.assign(new Error(code), { code });
      };
      expect(() => flushFolder(home, refuse)).not.toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test("any other failure to flush a folder stays a failure", () => {
  const folder = mkdtempSync(join(tmpdir(), "matter-flush-"));
  try {
    const refuse = () => {
      throw Object.assign(new Error("EIO"), { code: "EIO" });
    };
    expect(() => flushFolder(folder, refuse)).toThrow(/EIO/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")(
  "a start record that can't replace the last leaves no temporary file",
  () => {
    place("2026.11.01.12");
    const folder = join(home, "app", "2026.11.01.12");
    // Where start.json would go, a folder with something in it.
    mkdirSync(join(folder, "start.json", "held"), { recursive: true });
    expect(() => writeStart(home, "2026.11.01.12", { state: "good" })).toThrow();
    expect(readdirSync(folder).filter((name) => name.startsWith("start.json."))).toEqual([]);
  },
);

test("a downloaded version whose code isn't all there is never chosen, and no try is counted", () => {
  place("2026.11.01.12");
  rmSync(join(codeOf(home, "2026.11.01.12"), "dist"), { recursive: true });
  expect(ran().run.kind).toBe("bundled");
  expect(readStart(home, "2026.11.01.12")).toBeUndefined();
  expect(lines.some((line) => line.includes("2026.11.01.12") && line.includes("code"))).toBe(true);
});

/** A start of 2026.11.01.12 being tried, as the loader watches it, with what it did. */
function watched() {
  place("2026.11.01.12");
  start();
  const did: string[] = [];
  const watch = startWatch({
    version: "2026.11.01.12",
    uncount: () => uncountStart(home, "2026.11.01.12"),
    relaunch: () => did.push("relaunch"),
    log: () => {},
  });
  return { watch, did, tries: () => readStart(home, "2026.11.01.12") };
}

test("a quit the person or the system asked for before the good start isn't a try, and opens nothing", () => {
  const { watch, did, tries } = watched();
  watch.asked();
  watch.ended("it quit");
  expect(did).toEqual([]);
  expect(tries()).toBeUndefined();
});

test("an exit nothing asked for before the good start counts, and opens Matter again", () => {
  const { watch, did, tries } = watched();
  watch.ended("it exited with 3");
  expect(did).toEqual(["relaunch"]);
  expect(tries()).toEqual({ state: "trying", tries: 1 });
});

test("Matter's own failed start counts however it quits, and nothing acts after the good start", () => {
  const failed = watched();
  failed.watch.failed();
  failed.watch.asked();
  failed.watch.ended("it quit");
  expect(failed.did).toEqual(["relaunch"]);
  expect(failed.tries()).toEqual({ state: "trying", tries: 1 });

  const good = watched();
  good.watch.started();
  good.watch.asked();
  good.watch.ended("it quit");
  expect(good.did).toEqual([]);
  expect(good.tries()).toEqual({ state: "trying", tries: 2 });
});
