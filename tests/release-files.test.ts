import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  fixedBy,
  nextTestVersion,
  supportsLeaveTestBuilds,
  unlikeMain,
} from "../scripts/ci/test-build-preflight.ts";
import {
  forgetInstaller,
  installerFile,
  keptReleases,
  keyIsFree,
  keySet,
  keysFile,
  keysWith,
  marketplaceKeysRefusal,
  notNewerThanLive,
  outsideRepository,
  packagingKeys,
  refuseProduction,
  refuseUnmade,
  signedUpdate,
  signersOf,
  signingKeys,
  unexpectedVersion,
} from "../scripts/release-files.ts";
import { RELEASE_KEY_SETS } from "../scripts/release-key-sets.ts";
import { LOADER_VERSION } from "../src/updates/eligible.ts";
import { signManifest } from "../src/updates/manifest.ts";
import { RELEASE_KEYS } from "../src/updates/release-keys.ts";
import { MATTER_SITE, releaseUrl, updateKey, updatesPath } from "../src/updates/site.ts";
import { testSigner, trustedKeys } from "./release-signers.ts";
import { tempFolder } from "./temp-folder.ts";

const release = mkdtempSync(join(tmpdir(), "matter-release-files-"));
afterEach(() => rmSync(release, { recursive: true, force: true }));

test("a package run forgets this version's installer for its machine, so release can't pair it with a rebuilt app", () => {
  const mac = { platform: "darwin", arch: "arm64" };
  const kept = [
    installerFile("2026.11.08.20", { platform: "darwin", arch: "x64" }),
    installerFile("2026.11.08.19", mac),
    installerFile("2026.11.08.20", { platform: "win32", arch: "x64" }),
    "Matter-2026.11.08.20-x64.deb",
  ];
  for (const name of [installerFile("2026.11.08.20", mac), ...kept])
    writeFileSync(join(release, name), "an installer");
  forgetInstaller(release, "2026.11.08.20", mac);
  // Linux makes no installer release signs, so a run there forgets nothing.
  forgetInstaller(release, "2026.11.08.20", { platform: "linux", arch: "x64" });
  expect(readdirSync(release).sort()).toEqual([...kept].sort());
});

test("only wrangler's words for a missing key free it for an upload; any other failure to read it doesn't", () => {
  // As wrangler 4.157 prints them on stderr, exiting 1 either way: R2's 404, a
  // refused token, no network.
  const missing = "\n✘ [ERROR] The specified key does not exist.\n\n";
  const signedOut =
    "\n✘ [ERROR] A request to the Cloudflare API (/accounts/…/r2/buckets/matter-builds/objects/updates/darwin-arm64/Matter-2026.11.08.20.dmg) failed.\n\n  Authentication error [code: 10000]\n";
  const offline = "\n✘ [ERROR] fetch failed\n";
  expect(keyIsFree(missing)).toBe(true);
  expect(keyIsFree(signedOut)).toBe(false);
  expect(keyIsFree(offline)).toBe(false);
  expect(keyIsFree("")).toBe(false);
});

test("a signed folder goes up only as signed: for Matter's own site, by a trusted key, every file the bytes it names", () => {
  const signer = testSigner("release-1");
  const keys = trustedKeys(signer);
  const other = { ...testSigner("x"), id: "release-1" };
  const folder = join(release, "signed");
  const here = join(folder, updatesPath("darwin-arm64"));
  mkdirSync(here, { recursive: true });
  const write = (name: string, text: string) => {
    writeFileSync(join(here, name), text);
    const bytes = Buffer.from(text);
    return { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  };
  const sign = (
    site: string,
    by = signer,
    name = "latest.json",
    later = {},
    archive = "Matter-2026.11.26.10.tar.gz",
  ) =>
    writeFileSync(
      join(here, name),
      signManifest(
        {
          ...later,
          version: "2026.11.26.10",
          platform: "darwin-arm64",
          electron: 45,
          minLoader: 1,
          homeFormat: 6,
          minHomeFormat: 6,
          archive: {
            url: releaseUrl(site, "darwin-arm64", archive),
            ...write(archive, "the code"),
          },
          app: {
            url: releaseUrl(site, "darwin-arm64", "Matter-2026.11.26.10.dmg"),
            ...write("Matter-2026.11.26.10.dmg", "the installer"),
          },
        },
        [by],
      ),
    );

  sign(MATTER_SITE);
  expect(signedUpdate(folder, "darwin-arm64", keys)).toEqual({
    version: "2026.11.26.10",
    manifest: "latest.json",
    files: ["Matter-2026.11.26.10.tar.gz", "Matter-2026.11.26.10.dmg"],
  });
  expect(signedUpdate(folder, "darwin-arm64", keys, "test")).toBeUndefined();
  expect(signedUpdate(folder, "linux-x64", keys)).toBeUndefined();

  writeFileSync(join(here, "Matter-2026.11.26.10.dmg"), "another installer");
  expect(() => signedUpdate(folder, "darwin-arm64", keys)).toThrow(/isn't the file/);

  sign("http://127.0.0.1:8123");
  expect(() => signedUpdate(folder, "darwin-arm64", keys)).toThrow(/another server/);

  sign(MATTER_SITE, other);
  expect(() => signedUpdate(folder, "darwin-arm64", keys)).toThrow(
    expect.objectContaining({ _tag: "UPDATE_UNTRUSTED" }),
  );

  // A test build goes up as test.json, with its own -test archive name and signed channel.
  rmSync(join(here, "latest.json"));
  sign(MATTER_SITE, signer, "test.json", { channel: "test" }, "Matter-2026.11.26.10-test.tar.gz");
  writeFileSync(join(here, "Matter-2026.11.26.10.dmg"), "the installer");
  expect(signedUpdate(folder, "darwin-arm64", keys)).toMatchObject({ manifest: "test.json" });
  sign(MATTER_SITE, signer, "test.json", { channel: "test" }, "Matter-2026.11.26.10.tar.gz");
  expect(() => signedUpdate(folder, "darwin-arm64", keys)).toThrow(/-test\.tar\.gz/);
  sign(MATTER_SITE, signer, "test.json");
  expect(() => signedUpdate(folder, "darwin-arm64", keys)).toThrow(/test channel/);
  sign(MATTER_SITE, signer, "latest.json", { channel: "test" });
  expect(() => signedUpdate(folder, "darwin-arm64", keys, "stable")).toThrow(/stable channel/);
  expect(() => signedUpdate(folder, "darwin-arm64", keys)).toThrow(/both/);
});

test("a test build is signed only when every build is the version its run stamped", () => {
  const built = [
    { platform: "linux-arm64", version: "2026.12.08.21" },
    { platform: "darwin-arm64", version: "2026.12.08.21" },
  ];
  expect(unexpectedVersion("2026.12.08.21", built)).toBeUndefined();
  expect(
    unexpectedVersion("2026.12.08.21", [
      ...built,
      { platform: "darwin-arm64", version: "2026.12.08.19" },
    ]),
  ).toMatch(/darwin-arm64 build is 2026.12.08.19, not 2026.12.08.21/);
});

test("a test build's version is this hour, or an hour past the newest live, at most six hours ahead", () => {
  const now = new Date("2026-12-08T20:15:00Z");
  expect(nextTestVersion(now, [])).toBe("2026.12.08.20");
  expect(nextTestVersion(now, ["2026.12.08.18"])).toBe("2026.12.08.20");
  expect(nextTestVersion(now, ["2026.12.08.20"])).toBe("2026.12.08.21");
  expect(nextTestVersion(now, ["2026.12.08.19", "2026.12.08.23"])).toBe("2026.12.09.00");
  expect(nextTestVersion(now, ["2026.12.09.01"])).toBe("2026.12.09.02");
  expect(() => nextTestVersion(now, ["2026.12.09.02"])).toThrow(/7 hours past 2026.12.08.20/);
  expect(nextTestVersion(now, ["2026.12.09.02"], 8)).toBe("2026.12.09.03");
});

test("a test build of a ref whose loader, Electron or home formats aren't main's is refused", () => {
  const files = {
    packageJson: JSON.stringify({ devDependencies: { electron: "45.2.3" } }),
    eligible: "// export const LOADER_VERSION = 99;\nexport const LOADER_VERSION = 1;\n",
    homeFormat: "export const HOME_FORMAT = 7;\nexport const MIN_HOME_FORMAT = 7;\n",
  };
  const main = fixedBy(files);
  expect(main).toEqual({ electron: "45.2.3", loader: 1, homeFormat: 7, minHomeFormat: 7 });
  expect(
    unlikeMain(
      main,
      fixedBy({
        ...files,
        packageJson: JSON.stringify({ devDependencies: { electron: "45.3.0" } }),
      }),
    ),
  ).toMatch(/electron \(45\.2\.3 on main, 45\.3\.0 there\)/);
  expect(
    unlikeMain(
      main,
      fixedBy({
        ...files,
        homeFormat: "export const HOME_FORMAT = 8;\nexport const MIN_HOME_FORMAT = 7;\n",
      }),
    ),
  ).toMatch(/homeFormat \(7 on main, 8 there\)/);
  expect(() => fixedBy({ ...files, eligible: "export const LOADER_VERSION = next;" })).toThrow(
    /LOADER_VERSION/,
  );
  expect(supportsLeaveTestBuilds("readonly leaveTestBuilds: Effect.Effect<void>;")).toBe(true);
  expect(supportsLeaveTestBuilds("// leaveTestBuilds\nexport const x = 1;")).toBe(false);
});

test("the site serves each platform's latest.json, test.json and test archives, and nothing else", () => {
  expect(updateKey("/updates/darwin-arm64/latest.json")).toBe("updates/darwin-arm64/latest.json");
  expect(updateKey("/updates/darwin-arm64/test.json")).toBe("updates/darwin-arm64/test.json");
  expect(updateKey("/updates/darwin-arm64/Matter-2026.11.29.18-test.tar.gz")).toBe(
    "updates/darwin-arm64/Matter-2026.11.29.18-test.tar.gz",
  );
  expect(updateKey("/updates/darwin-arm64/Matter-2026.11.29.18-test.dmg")).toBeUndefined();
  expect(updateKey("/updates/darwin-arm64/beta.json")).toBeUndefined();
  expect(updateKey("/updates/plan9-x64/test.json")).toBeUndefined();
});

test("a release or a package stops while a trusted key has no public half, naming each", () => {
  const made = testSigner("release-1").key;
  expect(() => refuseUnmade({ "release-1": made, "backup-1": made }, "package")).not.toThrow();
  let said = "";
  try {
    refuseUnmade({ "release-1": null, "backup-1": made, "backup-2": null }, "package");
  } catch (error) {
    said = String((error as Error).message);
  }
  expect(said).toMatch(/release-1/);
  expect(said).toMatch(/backup-2/);
  expect(said).not.toMatch(/backup-1/);
  expect(() => refuseUnmade({}, "release")).toThrow(/no release key/);
});

test("a new pair's public half goes into the list under its ID, which never takes a second", () => {
  const first = testSigner("release-1").key;
  const second = testSigner("release-1").key;
  expect(keysWith({ "release-1": null, "backup-1": null }, "release-1", first)).toEqual({
    "release-1": first,
    "backup-1": null,
  });
  expect(keysWith({ "release-1": first }, "release-2", second)).toEqual({
    "release-1": first,
    "release-2": second,
  });
  expect(() => keysWith({ "release-1": first }, "release-1", second)).toThrow(/release-1/);
  for (const id of ["", "Release 1", "release/1", "a".repeat(33)])
    expect(() => keysWith({}, id, second)).toThrow(/key ID/);
  expect(() => keysWith({}, "release-2", "not a key")).toThrow(/public key/);
});

test("the list's file holds exactly the list, in its order", async () => {
  const keys = { "release-1": testSigner("release-1").key, "backup-1": null };
  const file = join(await tempFolder("release-keys"), "release-keys.ts");
  writeFileSync(file, keysFile(keys));
  const loaded = (await import(file)) as { RELEASE_KEYS: unknown };
  expect(loaded.RELEASE_KEYS).toEqual(keys);
  expect(Object.keys(loaded.RELEASE_KEYS as object)).toEqual(["release-1", "backup-1"]);
});

test("each --key names its ID and its file, and an ID once", () => {
  expect(signersOf(["release-1=/keys/a.pem", "backup-1=C:\\keys\\b=c.pem"])).toEqual([
    { id: "release-1", file: "/keys/a.pem" },
    { id: "backup-1", file: "C:\\keys\\b=c.pem" },
  ]);
  expect(() => signersOf(["/keys/a.pem"])).toThrow(/<key ID>=<file>/);
  expect(() => signersOf(["release-1=a", "release-1=b"])).toThrow(/release-1/);
  expect(() => signersOf([])).toThrow(/--key/);
});

test("the trusted list as committed is what pnpm release:key writes", async () => {
  const { RELEASE_KEYS } = await import("../src/updates/release-keys.ts");
  expect(readFileSync("src/updates/release-keys.ts", "utf8")).toBe(keysFile(RELEASE_KEYS));
});

test("a private key goes only outside the repository, by where its folder really is", async () => {
  const root = process.cwd();
  const outside = await tempFolder("release-key-out");
  expect(outsideRepository(root, join(outside, "release-1.pem"))).toBe(true);
  expect(outsideRepository(root, join(root, "release-1.pem"))).toBe(false);
  expect(outsideRepository(root, join(root, "scripts", "release-1.pem"))).toBe(false);
  if (process.platform !== "win32") {
    // A path outside by its text that leads into the repository.
    symlinkSync(join(root, "scripts"), join(outside, "into-repository"));
    expect(outsideRepository(root, join(outside, "into-repository", "release-1.pem"))).toBe(false);
  }
  expect(() => outsideRepository(root, join(outside, "missing", "release-1.pem"))).toThrow(
    /doesn't exist/,
  );
});

const made = { "release-1": testSigner("release-1").key, "backup-1": testSigner("backup-1").key };
const unmade = { "release-1": null, "backup-1": null };
const throwaway = JSON.stringify({ "test-1": testSigner("test-1").key });
/** The marketplace's keys, none set and one. */
const unlisted = new Map<string, string>();
const listed = new Map([["marketplace-1", testSigner("marketplace-1").key]]);

test("a production package stays refused while a trusted key is missing; only a test build may bring throwaway keys", () => {
  expect(packagingKeys({}, made)).toEqual(made);
  expect(() => packagingKeys({}, unmade)).toThrow(/release-1 and backup-1/);
  // Throwaway keys make no production build.
  expect(() => packagingKeys({ MATTER_TEST_RELEASE_KEYS: throwaway }, unmade)).toThrow(
    /MATTER_TEST_SITE/,
  );
  const test = { MATTER_TEST_SITE: "http://127.0.0.1:8123", MATTER_TEST_RELEASE_KEYS: throwaway };
  expect(packagingKeys(test, unmade)).toEqual(JSON.parse(throwaway));
  expect(packagingKeys(test, made)).toEqual(JSON.parse(throwaway));
  // A test build without throwaway keys is a build with the real ones.
  expect(() => packagingKeys({ MATTER_TEST_SITE: test.MATTER_TEST_SITE }, unmade)).toThrow(
    /release-1 and backup-1/,
  );
  for (const bad of ["{not json", "[]", "{}", JSON.stringify({ "Test 1": "x" })])
    expect(() => packagingKeys({ ...test, MATTER_TEST_RELEASE_KEYS: bad }, unmade)).toThrow(
      /MATTER_TEST_RELEASE_KEYS/,
    );
});

test("a test build is signed only for its own server, with its own keys; anything else needs every real key", () => {
  const keys = JSON.parse(throwaway);
  const testBuild = { test: "http://127.0.0.1:8123", keys };
  const build = { test: undefined, keys: undefined };
  expect(signingKeys("http://127.0.0.1:8123", [testBuild, testBuild], unmade, unlisted)).toEqual(
    keys,
  );
  expect(() => signingKeys(MATTER_SITE, [testBuild], made, listed)).toThrow(/test build/);
  expect(() => signingKeys("http://127.0.0.1:8123", [testBuild, build], unmade, unlisted)).toThrow(
    /test build/,
  );
  expect(signingKeys(MATTER_SITE, [build], made, listed)).toEqual(made);
  expect(() => signingKeys(MATTER_SITE, [build], unmade, listed)).toThrow(/release-1 and backup-1/);
  // A production release needs a marketplace key too; a test build doesn't.
  expect(() => signingKeys(MATTER_SITE, [build], made, unlisted)).toThrow(
    /sets no marketplace key/,
  );
  expect(() => refuseProduction(made, unlisted)).toThrow(/sets no marketplace key/);
  expect(() => refuseProduction(unmade, listed)).toThrow(/release-1 and backup-1/);
  expect(() => refuseProduction(made, listed)).not.toThrow();
  // Signed only for the server it was built for, each of them.
  let said = "";
  try {
    signingKeys("http://127.0.0.1:8124", [testBuild], unmade, unlisted);
  } catch (error) {
    said = String((error as Error).message);
  }
  expect(said).toMatch(/127\.0\.0\.1:8123/);
  expect(said).toMatch(/127\.0\.0\.1:8124/);
  expect(() =>
    signingKeys(
      "http://127.0.0.1:8123",
      [testBuild, { ...testBuild, test: "http://127.0.0.1:8124" }],
      unmade,
      unlisted,
    ),
  ).toThrow(/8124/);
});

test("a test build's installers say test in their names", () => {
  const mac = { platform: "darwin", arch: "arm64" };
  expect(installerFile("2026.11.29.18", mac)).toBe("Matter-2026.11.29.18-arm64.dmg");
  expect(installerFile("2026.11.29.18", mac, true)).toBe("Matter-2026.11.29.18-test-arm64.dmg");
});

test("each LOADER_VERSION names the trusted key set it shipped with, earlier rows never edited; row 1 is filled once the two Alpha keys are made", () => {
  const versions = Object.keys(RELEASE_KEY_SETS).map(Number);
  expect(versions).toEqual(Array.from({ length: LOADER_VERSION }, (_, at) => at + 1));
  const now = RELEASE_KEY_SETS[LOADER_VERSION];
  if (Object.values(RELEASE_KEYS).some((key) => key === null))
    // The keys aren't made: the row waits for them.
    expect(now, "row 1 stays null until release-1 and backup-1 are made").toBeNull();
  else
    expect(
      now,
      "the trusted keys changed since this LOADER_VERSION shipped: raise LOADER_VERSION and add its row; a row not yet filled takes this value",
    ).toEqual(keySet(RELEASE_KEYS));
});

test("a set's row names its IDs and a hash of their public halves, whatever their order", () => {
  const a = testSigner("release-1").key;
  const b = testSigner("backup-1").key;
  expect(keySet({ "release-1": a, "backup-1": b })).toEqual(
    keySet({ "backup-1": b, "release-1": a }),
  );
  expect(keySet({ "release-1": a, "backup-1": b }).ids).toEqual(["backup-1", "release-1"]);
  expect(keySet({ "release-1": a, "backup-1": b }).sha256).not.toBe(
    keySet({ "release-1": b, "backup-1": a }).sha256,
  );
});

test("cleaning the bucket keeps the release before only once it is whole: an incomplete publish never takes the bridge's place", () => {
  const listed = [
    "updates/darwin-arm64/latest.json",
    "updates/darwin-arm64/Matter-2026.11.29.19.tar.gz",
    "updates/darwin-arm64/Matter-2026.11.29.19.dmg",
    "updates/darwin-arm64/Matter-2026.11.29.18.tar.gz",
    "updates/darwin-arm64/Matter-2026.11.29.17.tar.gz",
    "updates/darwin-arm64/Matter-2026.11.29.17.dmg",
  ];
  expect(
    [...keptReleases(listed, [{ platform: "darwin-arm64", version: "2026.11.29.19" }])].sort(),
  ).toEqual(
    [
      "updates/darwin-arm64/Matter-2026.11.29.19.tar.gz",
      "updates/darwin-arm64/Matter-2026.11.29.19.dmg",
      "updates/darwin-arm64/Matter-2026.11.29.17.tar.gz",
      "updates/darwin-arm64/Matter-2026.11.29.17.dmg",
    ].sort(),
  );
});

test("cleaning the bucket keeps the release each latest.json names and the one before it", () => {
  const listed = [
    "updates/darwin-arm64/latest.json",
    "updates/darwin-arm64/Matter-2026.11.29.18.tar.gz",
    "updates/darwin-arm64/Matter-2026.11.29.18.dmg",
    "updates/darwin-arm64/Matter-2026.11.28.10.tar.gz",
    "updates/darwin-arm64/Matter-2026.11.28.10.dmg",
    "updates/darwin-arm64/Matter-2026.11.27.09.tar.gz",
    "updates/linux-x64/latest.json",
    "updates/linux-x64/Matter-2026.11.29.18.tar.gz",
    "updates/linux-x64/Matter-2026.11.20.01.tar.gz",
    "updates/linux-x64/Matter-2026.11.19.01.tar.gz",
  ];
  const latest = [
    { platform: "darwin-arm64" as const, version: "2026.11.29.18" },
    { platform: "linux-x64" as const, version: "2026.11.29.18" },
  ];
  expect([...keptReleases(listed, latest)].sort()).toEqual(
    [
      "updates/darwin-arm64/Matter-2026.11.29.18.tar.gz",
      "updates/darwin-arm64/Matter-2026.11.29.18.dmg",
      "updates/darwin-arm64/Matter-2026.11.28.10.tar.gz",
      "updates/darwin-arm64/Matter-2026.11.28.10.dmg",
      "updates/linux-x64/Matter-2026.11.29.18.tar.gz",
      "updates/linux-x64/Matter-2026.11.20.01.tar.gz",
    ].sort(),
  );
});

test("cleaning the bucket keeps each test.json's archive, and superseded test archives never replace the previous Stable release", () => {
  const listed = [
    "updates/darwin-arm64/latest.json",
    "updates/darwin-arm64/test.json",
    "updates/darwin-arm64/Matter-2026.11.29.18.tar.gz",
    "updates/darwin-arm64/Matter-2026.11.29.18.dmg",
    "updates/darwin-arm64/Matter-2026.11.29.20-test.tar.gz",
    "updates/darwin-arm64/Matter-2026.11.29.19-test.tar.gz",
    "updates/linux-arm64/latest.json",
    "updates/linux-arm64/test.json",
    "updates/linux-arm64/Matter-2026.11.29.18.tar.gz",
    "updates/linux-arm64/Matter-2026.11.29.17-test.tar.gz",
    "updates/linux-arm64/Matter-2026.11.29.16.tar.gz",
  ];
  const latest = [
    { platform: "darwin-arm64" as const, version: "2026.11.29.18" },
    { platform: "linux-arm64" as const, version: "2026.11.29.18" },
  ];
  // linux-arm64's test.json moved on to 20, leaving 17-test superseded: 16 stays as Stable's previous.
  const tests = [
    { platform: "darwin-arm64" as const, version: "2026.11.29.20" },
    { platform: "linux-arm64" as const, version: "2026.11.29.20" },
  ];
  expect([...keptReleases(listed, latest, tests)].sort()).toEqual(
    [
      "updates/darwin-arm64/Matter-2026.11.29.18.tar.gz",
      "updates/darwin-arm64/Matter-2026.11.29.18.dmg",
      "updates/darwin-arm64/Matter-2026.11.29.20-test.tar.gz",
      "updates/linux-arm64/Matter-2026.11.29.18.tar.gz",
      "updates/linux-arm64/Matter-2026.11.29.16.tar.gz",
    ].sort(),
  );
});

test("a Matter with no marketplace key set isn't released", () => {
  expect(marketplaceKeysRefusal(new Map())).toContain("sets no marketplace key");
  expect(marketplaceKeysRefusal(new Map([["marketplace-1", "k"]]))).toBeUndefined();
});

test("a release goes out only over older ones: the same version or a newer one live stops it", () => {
  const live = [
    { platform: "linux-x64", manifest: "latest.json", version: "2026.12.05.14" },
    { platform: "darwin-arm64", manifest: "latest.json", version: undefined },
    { platform: "darwin-arm64", manifest: "test.json", version: "2026.12.05.12" },
  ] as const;
  expect(notNewerThanLive("2026.12.05.15", live)).toBeUndefined();
  expect(notNewerThanLive("2026.12.05.14", live)).toMatch(
    /linux-x64's latest.json names 2026.12.05.14 already/,
  );
  expect(notNewerThanLive("2026.12.05.13", live)).toMatch(
    /linux-x64's latest.json names 2026.12.05.14, newer than 2026.12.05.13/,
  );
  expect(notNewerThanLive("2026.12.05.13", [])).toBeUndefined();
  // A test build out is as live as a release.
  expect(notNewerThanLive("2026.12.05.12", live.slice(1))).toMatch(
    /darwin-arm64's test.json names 2026.12.05.12 already/,
  );
});
