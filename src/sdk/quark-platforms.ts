// The systems a quark says it runs on, by the names people know them by.
// Matter itself runs on all three (`src/platforms.ts`).

export const QUARK_PLATFORMS = ["macos", "linux", "windows"] as const;
export type QuarkPlatform = (typeof QUARK_PLATFORMS)[number];

const PLATFORM_NAMES: Record<QuarkPlatform, string> = {
  macos: "macOS",
  linux: "Linux",
  windows: "Windows",
};

const NODE_PLATFORMS: Partial<Record<string, QuarkPlatform>> = {
  darwin: "macos",
  linux: "linux",
  win32: "windows",
};

/** The systems Matter knows among those a listing names as open strings: one
 * a later Matter adds is none of these, so a list of those alone is empty,
 * a quark for no system this Matter runs on. */
export const knownPlatforms = (platforms: readonly string[]): QuarkPlatform[] =>
  platforms.filter((each): each is QuarkPlatform =>
    (QUARK_PLATFORMS as readonly string[]).includes(each),
  );

/** The system Node names `platform` (`process.platform`); undefined for one
 * Matter doesn't run on. */
export const quarkPlatformOf = (platform: string): QuarkPlatform | undefined =>
  NODE_PLATFORMS[platform];

/** Whether a quark that says it runs on `platforms` (every system when
 * absent) runs on the system Node names `platform`. */
export function runsOn(platforms: readonly QuarkPlatform[] | undefined, platform: string): boolean {
  const here = quarkPlatformOf(platform);
  return !platforms || (here !== undefined && platforms.includes(here));
}

/** Why a quark that says it runs on `platforms` can't run on the system Node
 * names `platform`; undefined when it can. The build, a review and an
 * install all refuse with it. */
export function platformRefusal(
  title: string,
  platforms: readonly QuarkPlatform[] | undefined,
  platform: string,
): string | undefined {
  if (runsOn(platforms, platform)) return undefined;
  if (platforms?.length === 0) return `${title} runs only on systems this Matter doesn't know`;
  const here = quarkPlatformOf(platform);
  return `${title} runs on ${platformsLabel(platforms)}${here ? `, and this computer runs ${PLATFORM_NAMES[here]}` : ""}`;
}

/** "macOS only", "macOS and Linux": the label for a quark that doesn't run
 * everywhere; none for one that does. */
export function platformsLabel(
  platforms: readonly QuarkPlatform[] | undefined,
): string | undefined {
  if (!platforms || QUARK_PLATFORMS.every((each) => platforms.includes(each))) return undefined;
  if (!platforms.length) return "Other systems only";
  const names = QUARK_PLATFORMS.filter((each) => platforms.includes(each)).map(
    (each) => PLATFORM_NAMES[each],
  );
  return names.length === 1 ? `${names[0]} only` : names.join(" and ");
}
