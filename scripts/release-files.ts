// What `pnpm package` leaves for `pnpm release`, and how release finds a
// version's file already in R2. The installer, made on a Mac or Windows, is
// signed and uploaded beside that build's code. Linux has none
// (`INSTALLER_EXTENSIONS`): a Matter there that needs another Electron offers
// the download page.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import * as Schema from "effect/Schema";
import type { Platform } from "../src/platforms.ts";
import { compareVersions, isVersion } from "../src/sdk/date-version.ts";
import {
  type ReleaseFile,
  type ReleaseKeys,
  releaseFileSchema,
  verifyManifest,
} from "../src/updates/manifest.ts";
import {
  archiveName,
  INSTALLER_EXTENSIONS,
  installerName,
  MATTER_SITE,
  releaseUrl,
  updatesPath,
} from "../src/updates/site.ts";

/** A machine as Node names it: `process.platform` and `process.arch`. */
interface Machine {
  platform: string;
  arch: string;
}

/** The electron-builder target the installer is: a DMG or NSIS. */
export const INSTALLER_TARGETS: Partial<Record<string, string>> = { darwin: "dmg", win32: "nsis" };

/** The installer's name in `release/`, with its version and chip, as
 * `release/` may hold every machine's builds, and "test" for a test build's:
 * `pnpm package` passes it to electron-builder as its target's
 * `artifactName`. */
export const installerFile = (version: string, { platform, arch }: Machine, test = false) =>
  `Matter-${version}${test ? "-test" : ""}-${arch}.${INSTALLER_EXTENSIONS[platform]}`;

/** Removes `version`'s installer for `machine` from `release`, as a package
 * run starts: one left from an earlier run in the same stamped hour would be
 * signed beside an app folder it wasn't made from, and a `--dir` run, which
 * makes none, then leaves `pnpm release` an app with no installer to refuse. */
export function forgetInstaller(
  release: string,
  version: string,
  machine: Machine,
  test = false,
): void {
  if (INSTALLER_TARGETS[machine.platform])
    rmSync(join(release, installerFile(version, machine, test)), { force: true });
}

/** Wrangler's words when `r2 object get` finds no object at a key, which it
 * says for R2's HTTP 404 alone (wrangler 4.157's `fetchR2Objects`). Its exit
 * code is the same for every failure, so these words are the only sign a key
 * is free: an explicit heuristic over free-form output, with any other failure a read that failed,
 * which stops the release. */
const NO_SUCH_KEY = "The specified key does not exist.";

/** Whether what `wrangler r2 object get` said, failing, means the key is free. */
export const keyIsFree = (said: string) => said.includes(NO_SUCH_KEY);

/** What `platform`'s latest.json, as `text`, releases: its version, and its
 * archive and installer, each with its name. Refused unless it checks with
 * `keys` and names each at that version's own address on Matter's site. */
export function readLatest(
  text: string,
  platform: Platform,
  keys: ReleaseKeys,
): { version: string; files: (ReleaseFile & { name: string })[] } {
  const manifest = verifyManifest(text, keys);
  if (manifest.platform !== platform)
    throw new Error(`${platform}'s latest.json names platform ${manifest.platform}`);
  const { version } = manifest;
  const named = (file: ReleaseFile, name: string | undefined) => {
    if (name === undefined || file.url !== releaseUrl(MATTER_SITE, platform, name))
      throw new Error(
        `${platform}'s latest.json names ${file.url}, not a file of its own ${version} on Matter's site: it was signed for another server, or names another version`,
      );
    return { ...file, name };
  };
  // `app` is signed with the rest, outside the schema every app keeps (manifest.ts).
  const { app } = JSON.parse(text) as { app?: unknown };
  const files = [named(manifest.archive, archiveName(version))];
  if (app !== undefined)
    files.push(
      named(Schema.decodeUnknownSync(releaseFileSchema)(app), installerName(version, platform)),
    );
  return { version, files };
}

/** A platform's update as `pnpm release --out` signed it into `folder`, for
 * `--upload` to send up with no key at hand: its version and the files its
 * latest.json names, which go up before it; undefined when `folder` holds none
 * for `platform`. Refused unless it checks with `keys`, every file is named
 * at Matter's own site, so one signed for a test server never goes up, and
 * every file's bytes are the ones named. */
export function signedUpdate(
  folder: string,
  platform: Platform,
  keys: ReleaseKeys,
): { version: string; files: string[] } | undefined {
  const here = join(folder, updatesPath(platform));
  if (!existsSync(join(here, "latest.json"))) return undefined;
  const text = readFileSync(join(here, "latest.json"), "utf8");
  const { version, files } = readLatest(text, platform, keys);
  for (const { name, size, sha256 } of files) {
    const bytes = readFileSync(join(here, name));
    if (bytes.length !== size || createHash("sha256").update(bytes).digest("hex") !== sha256)
      throw new Error(`${join(here, name)} isn't the file ${platform}'s latest.json names`);
  }
  return { version, files: files.map(({ name }) => name) };
}

/** Where the trusted release keys are, from the checkout's root. */
const KEYS_FILE = "src/updates/release-keys.ts";
/** A key ID: what `signatures` names a key by, in every loader that trusts it. */
const KEY_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** An Ed25519 public key as the list holds it: 32 bytes, base64url. */
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;

/** Stops a package or a release while a trusted key has no public half yet:
 * a build of it could never be updated by the key that is missing. */
export function refuseUnmade(keys: ReleaseKeys, doing: "package" | "release"): void {
  const what = doing === "package" ? "Matter isn't packaged" : "Nothing is released";
  const ids = Object.keys(keys);
  if (ids.length === 0) throw new Error(`${what}: ${KEYS_FILE} holds no release key`);
  const unmade = ids.filter((id) => keys[id] === null);
  if (unmade.length === 0) return;
  throw new Error(
    `${what}: ${unmade.join(" and ")} ${unmade.length === 1 ? "has" : "have"} no public key in ${KEYS_FILE} yet. Each is made once by its owner with pnpm release:key --id <key ID> --out <file>, which writes only its public half there.`,
  );
}

/** The list with `key`, a new pair's public half, under `id`: filling in a
 * key not made yet, or adding an ID. An ID that holds a key never takes
 * another, as every manifest it signed names it. */
export function keysWith(keys: ReleaseKeys, id: string, key: string): ReleaseKeys {
  if (!KEY_ID.test(id))
    throw new Error(
      `${JSON.stringify(id)} isn't a key ID: lowercase letters, digits and dashes, at most 32`,
    );
  if (!PUBLIC_KEY.test(key)) throw new Error("That isn't an Ed25519 public key as base64url");
  if (typeof keys[id] === "string")
    throw new Error(`${id} has a key already: a new pair takes a new ID, such as ${id}-2`);
  return { ...keys, [id]: key };
}

/** The text of the trusted list's file, holding exactly `keys` in their order. */
export const keysFile = (
  keys: ReleaseKeys,
) => `// The release keys Matter's loader trusts, by key ID: the public half of each
// Ed25519 key that may sign \`latest.json\`, as base64url, or null for one not
// made yet, which trusts nothing. \`pnpm release:key --id <key ID>\` writes a
// key's public half in, and only that. \`pnpm package\` and \`pnpm release\`
// refuse while any is null (\`refuseUnmade\`, scripts/release-files.ts). An ID
// is never given a second key. A change to this list in a loader that has
// shipped raises LOADER_VERSION (src/updates/eligible.ts), which every
// release then names as its minLoader. The loader is built with it, and alone
// checks updates against it.
import type { ReleaseKeys } from "./manifest.ts";

export const RELEASE_KEYS: ReleaseKeys = {
${Object.entries(keys)
  .map(([id, key]) => `  ${JSON.stringify(id)}: ${key === null ? "null" : JSON.stringify(key)},`)
  .join("\n")}
};
`;

/** `pnpm release`'s `--key <key ID>=<file>`, each a key it signs with. */
export function signersOf(given: readonly string[]): { id: string; file: string }[] {
  if (given.length === 0) throw new Error("pnpm release signs with --key <key ID>=<file>");
  const signers = given.map((each) => {
    const at = each.indexOf("=");
    if (at <= 0 || at === each.length - 1)
      throw new Error(`--key ${each}: name the key as --key <key ID>=<file>`);
    return { id: each.slice(0, at), file: each.slice(at + 1) };
  });
  for (const { id } of signers)
    if (signers.filter((other) => other.id === id).length > 1)
      throw new Error(`--key names ${id} twice`);
  return signers;
}

/** Whether the private key file `out` would be outside the repository at
 * `root`, by where its folder really is, links followed: a path outside by
 * its text can lead in. Its folder must exist. */
export function outsideRepository(root: string, out: string): boolean {
  let folder: string;
  try {
    folder = realpathSync(dirname(out));
  } catch {
    throw new Error(`${dirname(out)} doesn't exist: make the folder for the private key first`);
  }
  const inside = relative(realpathSync(root), join(folder, basename(out)));
  return inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
}

/** A test build's throwaway keys, given as MATTER_TEST_RELEASE_KEYS (a JSON
 * object of key ID to public half), only with MATTER_TEST_SITE, which marks
 * the build as a test build for its own server; none when not given. */
export function throwawayKeys(env: Record<string, string | undefined>): ReleaseKeys | undefined {
  const given = env.MATTER_TEST_RELEASE_KEYS;
  if (given === undefined) return undefined;
  if (!env.MATTER_TEST_SITE)
    throw new Error(
      "MATTER_TEST_RELEASE_KEYS is for a test build alone: set MATTER_TEST_SITE to its server too",
    );
  let keys: unknown;
  try {
    keys = JSON.parse(given);
  } catch {
    keys = undefined;
  }
  const entries =
    keys !== null && typeof keys === "object" && !Array.isArray(keys) ? Object.entries(keys) : [];
  if (
    entries.length === 0 ||
    !entries.every(
      ([id, key]) => KEY_ID.test(id) && typeof key === "string" && PUBLIC_KEY.test(key),
    )
  )
    throw new Error(
      "MATTER_TEST_RELEASE_KEYS is a JSON object of key IDs to Ed25519 public keys as base64url",
    );
  return Object.fromEntries(entries) as ReleaseKeys;
}

/** The keys a package trusts: a test build's throwaway ones, or every real
 * one, refused while any is missing. */
export function packagingKeys(env: Record<string, string | undefined>, keys: ReleaseKeys) {
  const throwaway = throwawayKeys(env);
  if (throwaway) return throwaway;
  refuseUnmade(keys, "package");
  return keys;
}

/** Stops a release for Matter's site that isn't whole: every release key
 * made, and a marketplace key set. A test build signed for its own server is
 * no such release, and never goes up. */
export function refuseProduction(keys: ReleaseKeys, listing: ReadonlyMap<string, string>): void {
  refuseUnmade(keys, "release");
  // Built with neither, a Matter reads nothing of its own marketplace, for as long as it runs.
  if (!listing.size)
    throw new Error(
      "src/installer/official-listing.ts sets no marketplace key: a Matter released without one can never read Matter's own marketplace. Set marketplace-1's and backup-1's public keys first",
    );
}

/** The keys a signing checks against: test builds, all of them, each
 * signed for exactly the server it was built for (`test`, its
 * MATTER_TEST_SITE) and with one set of throwaway keys, check against
 * those, whatever the marketplace's keys; any other signing is a production
 * release for Matter's site (`refuseProduction`), by every real key. */
export function signingKeys(
  site: string,
  builds: readonly { test: string | undefined; keys: ReleaseKeys | undefined }[],
  keys: ReleaseKeys,
  listing: ReadonlyMap<string, string>,
): ReleaseKeys {
  const tests = builds.filter((build) => build.test !== undefined);
  if (tests.length > 0) {
    if (site === MATTER_SITE || tests.length !== builds.length)
      throw new Error(
        "A test build (MATTER_TEST_SITE) is signed only with test builds, for its own server: build it again without, or sign it for its server with --site",
      );
    const elsewhere = tests.find((build) => build.test !== site);
    if (elsewhere)
      throw new Error(
        `A test build made for ${elsewhere.test} is signed only for it, not for ${site}: sign it with --site ${elsewhere.test}`,
      );
    const [first] = tests;
    const sets = new Set(tests.map((build) => JSON.stringify(build.keys ?? null)));
    if (first?.keys && sets.size === 1) return first.keys;
    if (sets.size > 1) throw new Error("The test builds were made with different throwaway keys");
  }
  refuseProduction(keys, listing);
  return keys;
}

/** A set of trusted keys as `RELEASE_KEY_SETS` records it: its IDs, and a
 * sha256 of each ID with its public half, in the IDs' order. */
export function keySet(keys: ReleaseKeys): { ids: string[]; sha256: string } {
  const ids = Object.keys(keys).sort();
  const lines = ids.map((id) => `${id}=${keys[id] ?? ""}\n`).join("");
  return { ids, sha256: createHash("sha256").update(lines).digest("hex") };
}

/** Of `listed`, the bucket's keys, the update files a clean keeps: each
 * platform's release its latest.json names, and the newest whole one before
 * it (its archive, and on a Mac and Windows its installer), whose installer
 * bridges an install the newest can't reach. A release a failed publish left
 * in part is never that one. */
export function keptReleases(
  listed: readonly string[],
  latest: readonly { platform: Platform; version: string }[],
): Set<string> {
  const kept = new Set<string>();
  for (const { platform, version } of latest) {
    const folder = `${updatesPath(platform)}/`;
    const there = new Set(listed.filter((key) => key.startsWith(folder)));
    const filesOf = (each: string) => {
      const installer = installerName(each, platform);
      return [`${folder}${archiveName(each)}`, ...(installer ? [`${folder}${installer}`] : [])];
    };
    const versions = [
      ...new Set(
        [...there]
          .map((key) => /^Matter-(.+)\.(tar\.gz|dmg|exe)$/.exec(key.slice(folder.length))?.[1])
          .filter((each): each is string => each !== undefined && isVersion(each)),
      ),
    ];
    const before = versions
      .filter((each) => compareVersions(each, version) < 0)
      .filter((each) => filesOf(each).every((key) => there.has(key)))
      .sort(compareVersions)
      .at(-1);
    for (const each of [version, ...(before ? [before] : [])])
      for (const key of filesOf(each)) if (there.has(key)) kept.add(key);
  }
  return kept;
}

/** Why `version` can't go out over what each platform's latest.json names
 * now, or undefined when every one is older or there is none: the same
 * version is out already, and an older build (a stale tested run's, say)
 * would roll installs back, and `clean` would then remove the newer one's
 * files. */
export function notNewerThanLive(
  version: string,
  live: readonly { platform: Platform; version: unknown }[],
): string | undefined {
  for (const { platform, version: named } of live) {
    if (named === version)
      return `${platform}'s latest.json names ${version} already: release a new version`;
    if (typeof named === "string" && compareVersions(named, version) > 0)
      return `${platform}'s latest.json names ${named}, newer than ${version}: a release goes out only over older ones, so package a new version`;
  }
  return undefined;
}
