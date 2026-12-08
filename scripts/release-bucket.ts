// pnpm release:bucket fresh <version>
//   | verify <version> [--channel stable|test] [--platforms <p1,p2>] | clean
// A release's steps on the site's R2 bucket around `pnpm release`
// (docs/releasing.md). fresh, before anything goes up, stops a version that is
// out already or older than what is out: a platform's latest.json or
// test.json naming it or a newer one, or any of its files in the bucket.
// verify reads the channel's manifest (latest.json, or test.json) back for
// each platform given, every one by default, checks its signature against
// RELEASE_KEYS, its signed channel and that it names <version>, then reads
// back each file it names and checks its size and sha256. clean removes every
// update file under updates/ that no platform's latest.json or test.json
// names, so the bucket keeps one release and one test build and stays within
// its free tier.
// Files are read and removed with wrangler; the bucket is listed through
// Cloudflare's API, which wrangler can't do, with CLOUDFLARE_API_TOKEN and
// CLOUDFLARE_ACCOUNT_ID, never printed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import * as Schema from "effect/Schema";
import { PLATFORMS, type Platform } from "../src/platforms.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { isVersion } from "../src/sdk/date-version.ts";
import {
  manifestChannel,
  type ReleaseFile,
  releaseFileSchema,
  verifyManifest,
} from "../src/updates/manifest.ts";
import { RELEASE_KEYS } from "../src/updates/release-keys.ts";
import {
  archiveName,
  MATTER_SITE,
  releaseUrl,
  testArchiveName,
  updateKey,
  updatesPath,
} from "../src/updates/site.ts";
import {
  keptReleases,
  keyIsFree,
  manifestName,
  notNewerThanLive,
  RELEASE_CHANNELS,
  type ReleaseChannel,
} from "./release-files.ts";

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

/** A platform's manifest for `channel` as the bucket holds it, its
 * signature and signed channel checked, and the files it names. */
function signed(platform: Platform, channel: ReleaseChannel, bytes: Buffer) {
  const name = manifestName(channel);
  const key = `${updatesPath(platform)}/${name}`;
  const text = bytes.toString("utf8");
  const manifest = verifyManifest(text, RELEASE_KEYS);
  if (manifestChannel(text) !== channel)
    throw new Error(`${key} isn't signed for the ${channel} channel`);
  const expectedArchive =
    channel === "test" ? testArchiveName(manifest.version) : archiveName(manifest.version);
  if (manifest.archive.url !== releaseUrl(MATTER_SITE, platform, expectedArchive))
    throw new Error(
      `${key} names ${manifest.archive.url}, not ${releaseUrl(MATTER_SITE, platform, expectedArchive)}`,
    );
  // `app` is signed with the rest, outside the schema every app keeps (manifest.ts).
  const { app } = JSON.parse(text) as { app?: unknown };
  const files = [manifest.archive];
  if (app !== undefined) files.push(Schema.decodeUnknownSync(releaseFileSchema)(app));
  return { platform, key, name, version: manifest.version, files };
}

/** Each of `platforms`' manifests for `channel`, which must be there. */
const released = (channel: ReleaseChannel, platforms: readonly Platform[]) =>
  platforms.map((platform) =>
    signed(platform, channel, read(`${updatesPath(platform)}/${manifestName(channel)}`)),
  );

/** Each platform's test.json that is there: a platform no test build went to has none. */
const tested = () =>
  PLATFORMS.flatMap((platform) => {
    const bytes = readIfThere(`${updatesPath(platform)}/${manifestName("test")}`);
    return bytes ? [signed(platform, "test", bytes)] : [];
  });

function verify(version: string, channel: ReleaseChannel, platforms: readonly Platform[]) {
  for (const { platform, name, version: named, files } of released(channel, platforms)) {
    if (named !== version) throw new Error(`${platform}'s ${name} names ${named}, not ${version}`);
    for (const file of files) {
      const key = keyOf(platform, file);
      const bytes = read(key);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (bytes.length !== file.size || sha256 !== file.sha256)
        throw new Error(`${key} isn't the file ${platform}'s ${name} names`);
    }
    console.log(`${platform}: ${version} in ${name}, signed, ${files.length} files as named`);
  }
}

/** Stops a release of `version` that is out already, or older than what the
 * site serves now on either channel, before anything goes up. */
async function fresh(version: string) {
  const live = PLATFORMS.flatMap((platform) =>
    RELEASE_CHANNELS.map((channel) => {
      const manifest = manifestName(channel);
      const text = readIfThere(`${updatesPath(platform)}/${manifest}`);
      // Only its version is read here: its signature is verify's to check.
      const named = text && (JSON.parse(text.toString("utf8")) as { version?: unknown }).version;
      return { platform, manifest, version: named };
    }),
  );
  const refusal = notNewerThanLive(version, live);
  if (refusal) throw new Error(refusal);
  const there = (await list("updates/")).filter(
    ({ key }) => key.includes(`/Matter-${version}.`) || key.includes(`/Matter-${version}-test.`),
  );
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
  const releases = released("stable", PLATFORMS);
  const tests = tested();
  const listed = await list("updates/");
  // The release before each latest stays too: its installer bridges an
  // install the newest no longer reaches (docs/releasing.md).
  const kept = new Set([
    ...[...releases, ...tests].flatMap(({ platform, key, files }) => [
      key,
      ...files.map((file) => keyOf(platform, file)),
    ]),
    ...keptReleases(
      listed.map(({ key }) => key),
      releases,
      tests,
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

const USAGE =
  "pnpm release:bucket fresh <yyyy.mm.dd.hh> | verify <yyyy.mm.dd.hh> [--channel stable|test] [--platforms <p1,p2>] | clean";
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    channel: { type: "string", default: "stable" },
    platforms: { type: "string" },
  },
});
const [step, version] = positionals;
/** The platforms `--platforms` names, by commas or spaces, or every one. */
function platformsGiven(given: string | undefined): Platform[] {
  if (given === undefined) return [...PLATFORMS];
  const named = given.split(/[\s,]+/).filter(Boolean);
  const unknown = named.filter((each) => !PLATFORMS.some((platform) => platform === each));
  if (named.length === 0 || unknown.length > 0)
    throw new Error(`--platforms names ${PLATFORMS.join(", ")}, not ${unknown.join(", ")}`);
  return PLATFORMS.filter((platform) => named.includes(platform));
}
try {
  const channel = RELEASE_CHANNELS.find((each) => each === values.channel);
  if (!channel) throw new Error(`--channel is stable or test, not ${values.channel}`);
  if (step === "fresh" && version && isVersion(version)) await fresh(version);
  else if (step === "verify" && version && isVersion(version))
    verify(version, channel, platformsGiven(values.platforms));
  else if (step === "clean") await clean();
  else throw new Error(USAGE);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
