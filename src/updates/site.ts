import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import { PLATFORMS, type Platform } from "../platforms.ts";
import { isVersion } from "../sdk/date-version.ts";

/** Matter's site: where `latest.json`, `test.json`, the archives and the official
 * marketplace are. The one place its address lives. */
export const MATTER_SITE = "https://mattermanipulation.com";

/** A fetch from Matter's site, with no credential. */
export type SiteFetch = (
  url: string,
  init: { headers?: Record<string, string> },
) => Effect.Effect<Response, SiteUnreached>;

/** A request the network failed; its caller owns the words for that step. */
export class SiteUnreached extends Data.TaggedError("SiteUnreached")<{ readonly cause: unknown }> {}

/** Where a platform's updates are on the site, and in its R2 bucket. */
export const updatesPath = (platform: Platform) => `updates/${platform}`;

/** `latest.json`'s address for a platform. */
export const latestUrl = (site: string, platform: Platform) =>
  `${site}/${updatesPath(platform)}/latest.json`;

/** `test.json`'s address for a platform: the test build a maintainer's
 * Matter follows beside Stable (`check.ts`). */
export const testUrl = (site: string, platform: Platform) =>
  `${site}/${updatesPath(platform)}/test.json`;

/** Where the site offers the app itself, for a Matter that needs a newer one. */
export const downloadPage = (site: string) => `${site}/#get`;

/** What a release names a version's archive. */
export const archiveName = (version: string) => `Matter-${version}.tar.gz`;

/** What a test build names a version's archive: distinct from Stable's so
 * Matters built before test builds refuse a replayed test manifest on
 * `latest.json` by its `archive.url` alone, and cleanup never mistakes a test
 * archive for a previous Stable release. */
export const testArchiveName = (version: string) => `Matter-${version}-test.tar.gz`;

/** What the app comes as, which Install opens with the system: a disk image
 * on a Mac, the NSIS installer on Windows. Linux has none: a Matter there that
 * needs another Electron offers the download page. */
export const INSTALLER_EXTENSIONS: Partial<Record<string, string>> = {
  darwin: "dmg",
  win32: "exe",
};
const extensionOf = (platform: Platform) =>
  INSTALLER_EXTENSIONS[platform.slice(0, platform.indexOf("-"))];

/** What a release names a version's installer under its platform's folder;
 * none on Linux. */
export function installerName(version: string, platform: Platform): string | undefined {
  const extension = extensionOf(platform);
  return extension && `Matter-${version}.${extension}`;
}

/** Where a release puts `file` for `platform` on `site`, which a signed
 * manifest's URL must be exactly. With the manifest's own signed `platform`,
 * which must be this one too (`latest`, `check.ts`), this binds its files to
 * this Matter's platform and to the manifest's version. */
export const releaseUrl = (site: string, platform: Platform, file: string) =>
  `${site}/${updatesPath(platform)}/${file}`;

/** The R2 key a request for an update names: a platform's latest.json or
 * test.json, or a version's archive or installer, as the release writes them; undefined for
 * anything else. */
export function updateKey(pathname: string): string | undefined {
  const [empty, updates, platform, file] = pathname.split("/");
  if (empty !== "" || updates !== "updates" || !PLATFORMS.some((each) => each === platform))
    return undefined;
  const [, version, testSuffix, extension] =
    /^Matter-(.+?)(-test)?\.(tar\.gz|dmg|exe)$/.exec(file ?? "") ?? [];
  const released =
    version !== undefined &&
    isVersion(version) &&
    (testSuffix !== undefined
      ? extension === "tar.gz"
      : extension === "tar.gz" || extension === extensionOf(platform as Platform));
  return file === "latest.json" || file === "test.json" || released
    ? `${updatesPath(platform as Platform)}/${file}`
    : undefined;
}
