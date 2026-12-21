// pnpm release:bucket fresh <version> | verify <version> | clean
// A release's steps on the site's R2 bucket around `pnpm release`
// (docs/releasing.md). fresh, before anything goes up, stops a version that is
// out already or older than what is out: a platform's latest.json naming it
// or a newer one, or any of its files in the bucket. verify reads every
// platform's latest.json back, checks
// its signature against RELEASE_KEYS and that it names <version>, then reads
// back each file it names and checks its size and sha256. clean removes every
// update file under updates/ that no platform's latest.json names, so the
// bucket keeps one release and stays within its free tier.
// Files are read and removed with wrangler; the bucket is listed through
// Cloudflare's API, which wrangler can't do, with CLOUDFLARE_API_TOKEN and
// CLOUDFLARE_ACCOUNT_ID, never printed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Schema from "effect/Schema";
import { PLATFORMS, type Platform } from "../src/platforms.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { isVersion } from "../src/sdk/date-version.ts";
import { type ReleaseFile, releaseFileSchema, verifyManifest } from "../src/updates/manifest.ts";
import { RELEASE_KEYS } from "../src/updates/release-keys.ts";
import {
  archiveName,
  installerName,
  MATTER_SITE,
  releaseUrl,
  updateKey,
  updatesPath,
} from "../src/updates/site.ts";
import { keptReleases, keyIsFree, notNewerThanLive } from "./release-files.ts";

/** The bucket site/wrangler.jsonc binds as BUILDS. */
const BUCKET = "matter-builds";
const site = resolve(import.meta.dirname, "../site");
const scratch = mkdtempSync(join(tmpdir(), "matter-release-bucket-"));

const wrangler = (...args: string[]) => {
  const [command, line, options] = commandLine("pnpm", [
    "exec",
    "wrangler",
    "r2",
    "object",
    ...args,
  ]);
  execFileSync(command, line, { ...options, cwd: site, stdio: ["ignore", "ignore", "inherit"] });
};

/** An object's bytes, read back with wrangler as the release wrote it. */
function read(key: string): Buffer {
  const file = join(scratch, "object");
  wrangler("get", `${BUCKET}/${key}`, "--file", file, "--remote");
  const bytes = readFileSync(file);
  rmSync(file);
  return bytes;
}

/** An object's bytes, or undefined where wrangler says the key is free
 * (`keyIsFree`); any other failure to read it stops the step. */
function readIfThere(key: string): Buffer | undefined {
  const file = join(scratch, "object");
  const [command, line, options] = commandLine("pnpm", [
    "exec",
    "wrangler",
    "r2",
    "object",
    "get",
    `${BUCKET}/${key}`,
    "--file",
    file,
    "--remote",
  ]);
  try {
    execFileSync(command, line, { ...options, cwd: site, stdio: ["ignore", "ignore", "pipe"] });
  } catch (error) {
    rmSync(file, { force: true });
    const said = String((error as { stderr?: unknown }).stderr ?? error);
    if (keyIsFree(said)) return undefined;
    throw new Error(`Reading ${key} from R2 failed:\n${said}`);
  }
  const bytes = readFileSync(file);
  rmSync(file);
  return bytes;
}

/** The key of a file a platform's manifest names: under that platform's own
 * folder on Matter's site, as `releaseUrl` writes it; refused otherwise. */
function keyOf(platform: Platform, { url }: ReleaseFile): string {
  const key = updateKey(new URL(url).pathname);
  if (!key?.startsWith(`${updatesPath(platform)}/`) || url !== `${MATTER_SITE}/${key}`)
    throw new Error(`${platform}'s latest.json names ${url}, outside its own updates`);
  return key;
}

/** Each platform's latest.json, its signature checked, and the files it names. */
function released() {
  return PLATFORMS.map((platform) => {
    const latest = `${updatesPath(platform)}/latest.json`;
    const text = read(latest).toString("utf8");
    const manifest = verifyManifest(text, RELEASE_KEYS);
    if (manifest.platform !== platform)
      throw new Error(`${platform}'s latest.json names platform ${manifest.platform}`);
    const expectedArchive = releaseUrl(MATTER_SITE, platform, archiveName(manifest.version));
    if (manifest.archive.url !== expectedArchive)
      throw new Error(
        `${platform}'s latest.json names ${manifest.archive.url}, not ${expectedArchive}`,
      );
    // `app` is signed with the rest, outside the schema every app keeps (manifest.ts).
    const { app } = JSON.parse(text) as { app?: unknown };
    const files = [manifest.archive];
    if (app !== undefined) {
      const installer = Schema.decodeUnknownSync(releaseFileSchema)(app);
      const expectedInstaller = installerName(manifest.version, platform);
      if (
        !expectedInstaller ||
        installer.url !== releaseUrl(MATTER_SITE, platform, expectedInstaller)
      )
        throw new Error(`${platform}'s latest.json names unexpected installer ${installer.url}`);
      files.push(installer);
    }
    return { platform, latest, version: manifest.version, files };
  });
}

function verify(version: string) {
  for (const { platform, version: named, files } of released()) {
    if (named !== version)
      throw new Error(`${platform}'s latest.json names ${named}, not ${version}`);
    for (const file of files) {
      const key = keyOf(platform, file);
      const bytes = read(key);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (bytes.length !== file.size || sha256 !== file.sha256)
        throw new Error(`${key} isn't the file ${platform}'s latest.json names`);
    }
    console.log(`${platform}: ${version}, signed, ${files.length} files as named`);
  }
}

/** Stops a release of `version` that is out already, or older than what the
 * site serves now, before anything goes up. */
async function fresh(version: string) {
  const live = PLATFORMS.map((platform) => {
    const text = readIfThere(`${updatesPath(platform)}/latest.json`);
    // Only its version is read here: its signature is verify's to check.
    const named = text && (JSON.parse(text.toString("utf8")) as { version?: unknown }).version;
    return { platform, version: named };
  });
  const refusal = notNewerThanLive(version, live);
  if (refusal) throw new Error(refusal);
  const there = (await list("updates/")).filter(({ key }) => key.includes(`/Matter-${version}.`));
  if (there.length)
    throw new Error(
      `${version} has files in the bucket already (${there.map(({ key }) => key).join(", ")}): release a new version`,
    );
  console.log(`${version} isn't released yet`);
}

interface Listed {
  key: string;
  size: number;
}

/** Every object under `prefix`, page by page, following the cursor. */
async function list(prefix: string): Promise<Listed[]> {
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
  if (!token || !account)
    throw new Error("Listing the bucket takes CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID");
  const objects: Listed[] = [];
  let cursor: string | undefined;
  do {
    const url = new URL(
      `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${BUCKET}/objects`,
    );
    url.searchParams.set("prefix", prefix);
    url.searchParams.set("per_page", "1000");
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    const body = (await response.json()) as {
      success: boolean;
      errors?: unknown;
      result: Listed[];
      result_info?: { cursor?: string; is_truncated?: boolean };
    };
    if (!response.ok || !body.success)
      throw new Error(
        `Listing the bucket failed: HTTP ${response.status} ${JSON.stringify(body.errors)}`,
      );
    objects.push(...body.result);
    cursor = body.result_info?.is_truncated ? body.result_info.cursor : undefined;
  } while (cursor);
  return objects;
}

async function clean() {
  const releases = released();
  const listed = await list("updates/");
  // The release before each latest stays too: its installer bridges an
  // install the newest no longer reaches (docs/releasing.md).
  const kept = new Set([
    ...releases.flatMap(({ platform, latest, files }) => [
      latest,
      ...files.map((file) => keyOf(platform, file)),
    ]),
    ...keptReleases(
      listed.map(({ key }) => key),
      releases,
    ),
  ]);
  let keptBytes = 0;
  for (const { key, size } of listed) {
    // Only what a release writes goes: anything else under updates/ is told and left.
    if (kept.has(key)) keptBytes += size;
    else if (updateKey(`/${key}`) === key) {
      wrangler("delete", `${BUCKET}/${key}`, "--remote");
      console.log(`Removed ${key} (${size} bytes)`);
    } else console.log(`Left ${key}: not an update file`);
  }
  console.log(`The updates kept: ${kept.size} files, ${keptBytes} bytes`);
}

const [step, version] = process.argv.slice(2);
try {
  if (step === "fresh" && version && isVersion(version)) await fresh(version);
  else if (step === "verify" && version && isVersion(version)) verify(version);
  else if (step === "clean") await clean();
  else
    throw new Error("pnpm release:bucket fresh <yyyy.mm.dd.hh> | verify <yyyy.mm.dd.hh> | clean");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
