import { fork } from "node:child_process";
import { once } from "node:events";
import { chmod, cp, lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import {
  claimHome,
  FIRST_PUBLIC_HOME_FORMAT,
  HOME_FORMAT,
  homeNotMade,
  MIN_HOME_FORMAT,
  openHome,
  stampHome,
  startHome,
} from "../src/home/home-format.ts";
import { openingHome as openingWith } from "../src/shell/home-opening.ts";
import { homeTree } from "./home-tree.ts";
import { tempFolder } from "./temp-folder.ts";

/** The loader's first gate, as a development run takes it: the app's own code alone. */
const openingHome = (home: string) =>
  openingWith({
    home,
    bundled: {
      root: "/app",
      version: "2026.11.01.10",
      homeFormat: HOME_FORMAT,
      minHomeFormat: MIN_HOME_FORMAT,
    },
    here: { platform: "linux-x64", electron: 43 },
    keys: undefined,
    log: () => {},
  });

const recorded = async (home: string) =>
  JSON.parse(await readFile(join(home, "home.json"), "utf8"));

async function fixtureHome(format: number) {
  const home = await tempFolder("home-format");
  await cp(resolve(`tests/fixtures/home-format-${format}`), home, { recursive: true });
  return home;
}

test("an empty or missing home is made at today's format before Electron gets a folder", async () => {
  const root = await tempFolder("home-format");
  for (const home of [root, join(root, "missing")]) {
    expect(openingHome(home)).toEqual({ kind: "ready", userData: join(home, "electron") });
    expect(await recorded(home)).toEqual({ format: HOME_FORMAT });
    const before = await homeTree(home);
    startHome(home);
    await Effect.runPromise(openHome(home));
    expect(await homeTree(home)).toEqual(before);
  }
});

test("a new home holds home.json before anything else: Electron's folder comes after, and nothing more", async () => {
  const home = await tempFolder("home-format");
  expect(openingHome(home)).toMatchObject({ kind: "ready" });
  expect((await readdir(home)).sort()).toEqual(["electron", "home.json"]);
});

test("another start's stamp under way leaves a home new: it is stamped, never refused", async () => {
  const home = await tempFolder("home-format");
  // What a racing start has written so far: its stamp, not yet home.json.
  const racing = join(home, "home.json.1b4e28ba-2fa1-11d2-883f-0016d3cca427.new");
  await writeFile(racing, `${JSON.stringify({ format: HOME_FORMAT })}\n`);
  expect(openingHome(home)).toMatchObject({ kind: "ready" });
  expect(await recorded(home)).toEqual({ format: HOME_FORMAT });
  // Its own stamp, landing after, leaves the first one.
  stampHome(home, HOME_FORMAT + 1);
  expect(await recorded(home)).toEqual({ format: HOME_FORMAT });
  expect(claimHome(home)).toBeUndefined();
});

test("starts racing on one empty home all open it, at one stamp", async () => {
  const home = join(await tempFolder("home-format"), "home");
  const starts = Array.from({ length: 6 }, () =>
    fork(resolve("tests/fixtures/home-opener.ts"), [home], { stdio: "ignore" }),
  );
  await Promise.all(starts.map((start) => once(start, "message")));
  const said = Promise.all(starts.map(async (start) => (await once(start, "message"))[0]));
  for (const start of starts) start.send("go");
  expect(await said).toEqual(starts.map(() => "ready"));
  await Promise.all(starts.map((start) => (start.exitCode === null ? once(start, "exit") : null)));
  expect((await readdir(home)).sort()).toEqual(["electron", "home.json"]);
  expect(await recorded(home)).toEqual({ format: HOME_FORMAT });
});

test("a home of today's number with a gone converter's `converting` key opens, the key read as any unknown one", async () => {
  const home = await fixtureHome(7);
  await writeFile(
    join(home, "home.json"),
    JSON.stringify({ format: HOME_FORMAT, converting: true }),
  );
  expect(claimHome(home)).toBeUndefined();
  expect(openingHome(home)).toMatchObject({ kind: "ready" });
});

test("a real home of today's format opens byte for byte unchanged", async () => {
  const home = await fixtureHome(7);
  const before = await homeTree(home);
  expect(claimHome(home)).toBeUndefined();
  await Effect.runPromise(openHome(home));
  expect(await recorded(home)).toEqual({ format: HOME_FORMAT });
  expect(await homeTree(home)).toEqual(before);
});

/** A home as each case leaves it: a fixture, with `record` as its home.json. */
async function caseHome(fixture: number, record?: object) {
  const home = await fixtureHome(fixture);
  if (record) await writeFile(join(home, "home.json"), JSON.stringify(record));
  return home;
}

test.each([
  [
    "a released format 3 home",
    3,
    undefined,
    "HOME_BEFORE_RELEASE",
    /from before its public release/,
  ],
  ["a home from before home.json", 1, undefined, "HOME_NO_FORMAT", /no home\.json/],
  [
    "the last home before the public release",
    7,
    { format: FIRST_PUBLIC_HOME_FORMAT - 1 },
    "HOME_BEFORE_RELEASE",
    /from before its public release/,
  ],
] as const)("%s is refused unchanged, saying why", async (_name, fixture, record, code, says) => {
  const home = await caseHome(fixture, record);
  const before = await homeTree(home);
  const problem = { code, home };
  expect(claimHome(home)).toMatchObject(problem);
  expect(await homeTree(home)).toEqual(before);
  const opened = openingHome(home);
  expect(opened).toMatchObject({ kind: "refused", problem });
  expect(opened.kind === "refused" && opened.problem.message).toMatch(says);
  expect(await homeTree(home)).toEqual(before);
  expect(() => startHome(home)).toThrow(expect.objectContaining(problem));
  expect(await homeTree(home)).toEqual(before);
  await expect(Effect.runPromise(openHome(home))).rejects.toMatchObject(problem);
  expect(await homeTree(home)).toEqual(before);
  if (fixture === 1) expect(Object.keys(before)).not.toContain("home.json");
});

test("a newer home is refused unchanged, as from a newer Matter", async () => {
  const home = await caseHome(7, { format: HOME_FORMAT + 1, since: "later" });
  const before = await homeTree(home);
  const problem = { code: "HOME_FORMAT_MISMATCH", home, newer: true };
  expect(claimHome(home)).toMatchObject(problem);
  expect(openingHome(home)).toMatchObject({ kind: "refused", problem });
  expect(() => startHome(home)).toThrow(expect.objectContaining(problem));
  await expect(Effect.runPromise(openHome(home))).rejects.toMatchObject(problem);
  expect(await homeTree(home)).toEqual(before);
});

test("a home holding only bin/ is refused unchanged, as a folder with files and no home.json", async () => {
  const home = await tempFolder("home-format-bin");
  await mkdir(join(home, "bin"));
  const before = await homeTree(home);
  const problem = { code: "HOME_NO_FORMAT", home };
  expect(claimHome(home)).toMatchObject(problem);
  expect(openingHome(home)).toMatchObject({ kind: "refused", problem });
  expect(() => startHome(home)).toThrow(expect.objectContaining(problem));
  await expect(Effect.runPromise(openHome(home))).rejects.toMatchObject(problem);
  expect(await homeTree(home)).toEqual(before);
});

test("an unreadable home.json is refused without changing or adding any path", async () => {
  const home = await fixtureHome(7);
  await writeFile(join(home, "home.json"), "{not json");
  const before = await homeTree(home);
  expect(openingHome(home)).toMatchObject({
    kind: "refused",
    problem: { code: "HOME_FORMAT_UNREADABLE" },
  });
  await expect(Effect.runPromise(openHome(home))).rejects.toMatchObject({
    code: "HOME_FORMAT_UNREADABLE",
  });
  expect(await homeTree(home)).toEqual(before);
});

test.skipIf(process.platform === "win32")(
  "a home.json Matter may not read is refused before Electron gets a folder",
  async () => {
    const home = await fixtureHome(7);
    const before = await homeTree(home);
    const mode = (await lstat(join(home, "home.json"))).mode & 0o7777;
    await chmod(join(home, "home.json"), 0o000);
    try {
      expect(openingHome(home)).toMatchObject({
        kind: "refused",
        problem: { code: "HOME_FORMAT_UNREADABLE" },
      });
      expect((await lstat(join(home, "home.json"))).mode & 0o7777).toBe(0);
    } finally {
      await chmod(join(home, "home.json"), mode);
    }
    expect(await homeTree(home)).toEqual(before);
  },
);

test("why a home couldn't be made is said in plain words, by what the system answered", () => {
  const failed = (code: string, syscall: string) =>
    Object.assign(new Error(`${code}: ${syscall}`), { code, syscall });
  const words = (code: string, syscall: string) =>
    homeNotMade("/Volumes/stick/matter", failed(code, syscall)).guidance;
  for (const code of ["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS", "EXDEV"])
    expect(words(code, "link")).toMatch(/can't make hard links/);
  expect(words("ENOSPC", "open")).toMatch(/disk is full/);
  expect(words("EROFS", "mkdir")).toMatch(/read-only/);
  expect(words("EACCES", "mkdir")).toMatch(/may not write there/);
  expect(words("EPERM", "mkdir")).toMatch(/may not write there/);
  expect(words("EIO", "open")).toMatch(/EIO/);
  expect(homeNotMade("/Volumes/stick/matter", failed("EIO", "open"))).toMatchObject({
    code: "HOME_NOT_MADE",
    home: "/Volumes/stick/matter",
  });
});
