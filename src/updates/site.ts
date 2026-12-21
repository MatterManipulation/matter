import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import { PLATFORMS, type Platform } from "../platforms.ts";
import { isVersion } from "../sdk/date-version.ts";

/** Matter's site: where `latest.json`, the archives and the official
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

/** Where the site offers the app itself, for a Matter that needs a newer one. */
export const downloadPage = (site: string) => `${site}/#get`;

/** What a release names a version's archive. */
export const archiveName = (version: string) => `Matter-${version}.tar.gz`;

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

/** The R2 key a request for an update names: a platform's latest.json, or a
 * version's archive or installer, as the release writes them; undefined for
 * anything else. */
export function updateKey(pathname: string): string | undefined {
  const [empty, updates, platform, file] = pathname.split("/");
  if (empty !== "" || updates !== "updates" || !PLATFORMS.some((each) => each === platform))
    return undefined;
  const [, version, extension] = /^Matter-(.+)\.(tar\.gz|dmg|exe)$/.exec(file ?? "") ?? [];
  const released =
    version !== undefined &&
    isVersion(version) &&
    (extension === "tar.gz" || extension === extensionOf(platform as Platform));
  return file === "latest.json" || released
    ? `${updatesPath(platform as Platform)}/${file}`
    : undefined;
}
