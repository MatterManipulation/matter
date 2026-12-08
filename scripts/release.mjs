// pnpm release --key <key ID>=<private key file>... [--out <folder>] [--site <url>] [--release <folder>]
//   [--channel stable|test] [--code-only] [--expect-version <yyyy.mm.dd.hh>]
// pnpm release --upload <folder>
// Matter's code as an update, for each platform built in release/ (by
// `pnpm package` on that machine, or copied there), at the version its build
// was stamped with: MATTER_VERSION=<yyyy.mm.dd.hh> pnpm package on each
// machine gives every platform the same one. The app's code folder
// packed as a .tar.gz, on a Mac and Windows the platform's installer
// (`installerFile`), for a Matter that needs another Electron, and
// latest.json naming them, signed
// by each key given (`pnpm release:key`), so a release can be co-signed
// across a change of keys. Every platform is signed into a
// folder first, then each goes up to the site's R2 bucket under
// updates/<platform>/, beside the downloads, the files first, so latest.json
// never names one that isn't there. A version's files never change: a key
// already there with other bytes is refused, and one with the same bytes isn't
// sent again. With --out they stay in that folder, as the site would serve
// them, and --upload sends such a folder up later with no key at hand
// (`signedUpdate`), as Release on GitHub does once the key is gone. --site
// names the server that will serve them: what a check against a local server
// uses, a test build's (MATTER_TEST_SITE) among them, and a folder signed for
// another server never goes up. A test build is signed only for another server.
// --channel test signs a test build for Matters that follow them: its
// manifest says `channel: "test"` and is test.json, never latest.json, and
// --code-only leaves out the installers a `pnpm package --dir` doesn't make.
// --expect-version refuses every build that isn't that version.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { create } from "tar";
import { HOME_FORMAT, MIN_HOME_FORMAT } from "../src/home/home-format.ts";
import { LISTING_KEYS } from "../src/installer/official-listing.ts";
import { PLATFORMS } from "../src/platforms.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { isVersion } from "../src/sdk/date-version.ts";
import { LOADER_VERSION } from "../src/updates/eligible.ts";
import { signManifest, verifyManifest } from "../src/updates/manifest.ts";
import { RELEASE_KEYS } from "../src/updates/release-keys.ts";
import {
  archiveName,
  installerName,
  MATTER_SITE,
  releaseUrl,
  testArchiveName,
  updatesPath,
} from "../src/updates/site.ts";
import { builtApp, LAYOUTS } from "./app-layout.mjs";
import {
  installerFile,
  keyIsFree,
  manifestName,
  RELEASE_CHANNELS,
  refuseProduction,
  signedUpdate,
  signersOf,
  signingKeys,
  unexpectedVersion,
} from "./release-files.ts";

/** The bucket site/wrangler.jsonc binds as BUILDS. */
const BUCKET = "matter-builds";
const root = resolve(import.meta.dirname, "..");
const { values } = parseArgs({
  options: {
    key: { type: "string", multiple: true },
    out: { type: "string" },
    site: { type: "string" },
    release: { type: "string" },
    upload: { type: "string" },
    channel: { type: "string", default: "stable" },
    "code-only": { type: "boolean", default: false },
    "expect-version": { type: "string" },
    platforms: { type: "string" },
  },
});
const channel = values.channel;
if (!RELEASE_CHANNELS.includes(channel))
  throw new Error(`--channel is ${RELEASE_CHANNELS.join(" or ")}, not ${channel}`);
// A Stable release always brings its installers: they bridge an install to another Electron.
const codeOnly = values["code-only"];
if (codeOnly && channel !== "test") throw new Error("--code-only signs only --channel test");
const expected = values["expect-version"];
if (expected !== undefined && !isVersion(expected))
  throw new Error(`--expect-version is a UTC date and hour, yyyy.mm.dd.hh, not ${expected}`);
const onlyPlatforms =
  values.platforms === undefined
    ? undefined
    : (() => {
        const named = values.platforms.split(/[\s,]+/).filter(Boolean);
        const unknown = named.filter((each) => !PLATFORMS.includes(each));
        if (named.length === 0 || unknown.length > 0)
          throw new Error(`--platforms names ${PLATFORMS.join(", ")}, not ${unknown.join(", ")}`);
        return PLATFORMS.filter((platform) => named.includes(platform));
      })();
if (!values.key === !values.upload)
  throw new Error(
    "pnpm release --key <key ID>=<private key file>... [--out <folder>] [--site <url>] [--release <folder>], or pnpm release --upload <folder>",
  );
// What goes up to Matter's site is a production release: every real release
// key made and a marketplace key set; test builds, signed for their own
// server with their throwaway keys, never go up.
if (values.upload) refuseProduction(RELEASE_KEYS, LISTING_KEYS);

const put = (key, file, contentType, cacheControl) => {
  const [command, args, options] = commandLine("pnpm", [
    "exec",
    "wrangler",
    "r2",
    "object",
    "put",
    `${BUCKET}/${key}`,
    "--file",
    file,
    "--content-type",
    contentType,
    ...(cacheControl ? ["--cache-control", cacheControl] : []),
    "--remote",
  ]);
  execFileSync(command, args, { ...options, cwd: join(root, "site"), stdio: "inherit" });
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A version's file goes up once: a key already there with other bytes is
 * refused, and one with the same bytes isn't sent again. Only wrangler's own
 * words for a missing key (`keyIsFree`) let it go up; any other failure to
 * read the key stops the release. The upload itself isn't conditional: one
 * person releases, so nothing races it. */
const putOnce = (key, file, contentType) => {
  const there = join(tmpdir(), `matter-release-there-${process.pid}`);
  rmSync(there, { force: true });
  const [command, args, options] = commandLine("pnpm", [
    "exec",
    "wrangler",
    "r2",
    "object",
    "get",
    `${BUCKET}/${key}`,
    "--file",
    there,
    "--remote",
  ]);
  try {
    execFileSync(command, args, {
      ...options,
      cwd: join(root, "site"),
      stdio: ["ignore", "ignore", "pipe"],
    });
  } catch (error) {
    // Wrangler opens the file before it asks, so a free key leaves it empty.
    rmSync(there, { force: true });
    const said = String(error.stderr ?? error.message);
    if (!keyIsFree(said))
      throw new Error(`Reading ${key} from R2 failed, so nothing is uploaded:\n${said}`);
    console.log(`${key} isn't in R2 yet`);
    return put(key, file, contentType);
  }
  const same = sha256(readFileSync(there)) === sha256(readFileSync(file));
  rmSync(there, { force: true });
  if (!same)
    throw new Error(
      `${key} is already released with other bytes: a version's files never change, so package a new version`,
    );
  console.log(`${key} is already there`);
};

/** Signs every platform built in release/ into `folder`, as the site serves
 * them: updates/<platform>/ with its archive, installer and latest.json. */
async function sign(folder) {
  const signers = signersOf(values.key).map(({ id, file }) => ({
    id,
    pem: readFileSync(resolve(file), "utf8"),
  }));
  const site = (values.site ?? MATTER_SITE).replace(/\/$/, "");
  const release = resolve(values.release ?? join(root, "release"));
  const electron = Number(
    JSON.parse(
      readFileSync(join(root, "node_modules/electron/package.json"), "utf8"),
    ).version.split(".")[0],
  );
  const targetPlatforms = onlyPlatforms ?? PLATFORMS;
  const built = targetPlatforms
    .map((platform) => {
      const [system, arch] = platform.split("-");
      const app = builtApp(release, { platform: system, arch });
      const files = join(app, LAYOUTS[system].files);
      const keys = join(files, "dist/test-release-keys.json");
      // A test build's marker holds the server it was built for.
      const marker = join(files, "dist/test-site");
      return {
        platform,
        system,
        arch,
        files,
        test: existsSync(marker)
          ? readFileSync(marker, "utf8").trim().replace(/\/$/, "")
          : undefined,
        keys: existsSync(keys) ? JSON.parse(readFileSync(keys, "utf8")) : undefined,
      };
    })
    .filter(({ files }) => existsSync(join(files, "package.json")));
  if (!built.length) throw new Error(`No app is built in ${release}: run pnpm package first`);
  if (onlyPlatforms) {
    const missing = onlyPlatforms.filter(
      (platform) => !built.some((each) => each.platform === platform),
    );
    if (missing.length > 0)
      throw new Error(
        `Missing built app for ${missing.join(", ")} in ${release}: every requested platform must be packaged`,
      );
  }
  // A test build fetches its updates and quarks from its own server: it is
  // signed for that server alone, with its throwaway keys, never for Matter's site.
  const trusted = signingKeys(site, built, RELEASE_KEYS, LISTING_KEYS);
  const versioned = built.map((build) => ({
    ...build,
    version: JSON.parse(readFileSync(join(build.files, "package.json"), "utf8")).version,
  }));
  // Every build is refused before any is signed.
  const unexpected = expected && unexpectedVersion(expected, versioned);
  if (unexpected) throw new Error(unexpected);
  for (const { platform, system, arch, files, test, version } of versioned) {
    if (!isVersion(version))
      throw new Error(
        `The ${platform} build's version is ${version}, not a stamped one: pnpm package it`,
      );
    const here = join(folder, updatesPath(platform));
    mkdirSync(here, { recursive: true });
    const name = channel === "test" ? testArchiveName(version) : archiveName(version);
    const archive = join(here, name);
    // Without owners, devices or links to the machine that packed it.
    await create({ gzip: true, file: archive, cwd: files, portable: true }, ["."]);
    const bytes = readFileSync(archive);
    // Linux has no installer: a Matter there that needs another Electron offers the download page.
    const installer = codeOnly ? undefined : installerName(version, platform);
    const made =
      installer &&
      join(release, installerFile(version, { platform: system, arch }, test !== undefined));
    if (made && !existsSync(made))
      throw new Error(`The ${platform} build has no ${made}: pnpm package it again, without --dir`);
    if (made) copyFileSync(made, join(here, installer));
    const installerBytes = made && readFileSync(made);
    const text = signManifest(
      {
        version,
        platform,
        ...(channel === "test" ? { channel: "test" } : {}),
        electron,
        minLoader: LOADER_VERSION,
        homeFormat: HOME_FORMAT,
        minHomeFormat: MIN_HOME_FORMAT,
        archive: {
          url: releaseUrl(site, platform, name),
          size: bytes.length,
          sha256: sha256(bytes),
        },
        ...(made
          ? {
              app: {
                url: releaseUrl(site, platform, installer),
                size: installerBytes.length,
                sha256: sha256(installerBytes),
              },
            }
          : {}),
      },
      signers,
    );
    // Trusted by the keys this build's loader was built with: one signs it,
    // and every one of them given signs it right.
    verifyManifest(text, trusted);
    writeFileSync(join(here, manifestName(channel)), text);
    console.log(`Matter ${version} for ${platform}: signed as ${manifestName(channel)}`);
  }
}

/** Sends up every platform's update signed into `folder`: its files, then
 * its manifest, latest.json or test.json, all of one channel. */
function upload(folder) {
  const signed = PLATFORMS.map((platform) => ({
    platform,
    update: signedUpdate(folder, platform, RELEASE_KEYS),
  })).filter(({ update }) => update);
  if (!signed.length) throw new Error(`${folder} holds no signed update`);
  if (new Set(signed.map(({ update }) => update.manifest)).size > 1)
    throw new Error(`${folder} holds both latest.json and test.json: upload one channel at a time`);
  for (const { platform, update } of signed) {
    const here = join(folder, updatesPath(platform));
    for (const name of update.files)
      putOnce(
        `${updatesPath(platform)}/${name}`,
        join(here, name),
        name.endsWith(".tar.gz") ? "application/gzip" : "application/octet-stream",
      );
    put(
      `${updatesPath(platform)}/${update.manifest}`,
      join(here, update.manifest),
      "application/json",
      "no-store",
    );
    console.log(`Matter ${update.version} for ${platform}: uploaded as ${update.manifest}`);
  }
}

if (values.upload) upload(resolve(values.upload));
else if (values.out) await sign(resolve(values.out));
else {
  const folder = join(tmpdir(), `matter-release-${process.pid}`);
  try {
    await sign(folder);
    upload(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
