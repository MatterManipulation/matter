import { PLATFORMS, type Platform } from "../src/platforms.ts";

type DesktopSystem = "macos" | "windows" | "linux";
export type System = DesktopSystem | "android";

const SYSTEMS: readonly System[] = ["macos", "windows", "linux", "android"];
const SYSTEM_OF: Record<string, DesktopSystem> = {
  darwin: "macos",
  win32: "windows",
  linux: "linux",
};
export const SYSTEM_NAME: Record<System, string> = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  android: "Android",
};
/** What a visitor downloads on each system, the one offered first: a disk
 * image, an installer, and on Linux a .deb for Debian, Ubuntu and their family,
 * with a tarball for other distributions. */
const EXTENSIONS: Record<DesktopSystem, readonly [string, ...string[]]> = {
  macos: ["dmg"],
  windows: ["exe"],
  linux: ["deb", "tar.gz"],
};

/** One file of a build: its extension, the name it downloads as, and its key
 * in R2, which `/download/<key>` serves: the platform for the file offered
 * first, the platform and extension for another. */
export interface Download {
  extension: string;
  file: string;
  key: string;
}

/** A build as the download section names it: the system, the chip it runs on,
 * and its files, the one offered first leading. */
interface DesktopBuild {
  platform: Platform;
  system: DesktopSystem;
  arch: "arm64" | "x64";
  chip: string;
  downloads: readonly [Download, ...Download[]];
}

type Build =
  | DesktopBuild
  | {
      platform: "android";
      system: "android";
      chip?: never;
      downloads: readonly [Download];
    };

function chipName(system: DesktopSystem, arch: string) {
  if (system === "macos") return arch === "arm64" ? "Apple silicon" : "Intel";
  return arch === "arm64" ? "Arm" : "x64";
}

/** Desktop builds come from the one list of machines Matter runs on. */
export const DESKTOP_BUILDS: readonly DesktopBuild[] = PLATFORMS.map((platform) => {
  const [os = "", machine = ""] = platform.split("-");
  const system = SYSTEM_OF[os] as DesktopSystem;
  const arch = machine === "arm64" ? "arm64" : "x64";
  const download = (extension: string, key: string): Download => ({
    extension,
    file: `Matter-${system}-${arch}.${extension}`,
    key,
  });
  const [first, ...others] = EXTENSIONS[system];
  return {
    platform,
    system,
    arch,
    chip: chipName(system, arch),
    downloads: [
      download(first, platform),
      ...others.map((extension) => download(extension, `${platform}.${extension}`)),
    ],
  };
});

export const BUILDS: readonly Build[] = [
  ...DESKTOP_BUILDS,
  {
    platform: "android",
    system: "android",
    downloads: [{ extension: "apk", file: "Matter-android.apk", key: "android" }],
  },
];

/** Every file the page can serve, by its key in R2. */
export const DOWNLOADS: ReadonlyMap<string, Download> = new Map(
  BUILDS.flatMap((build) => build.downloads.map((download) => [download.key, download] as const)),
);

/** What a browser says about the machine it runs on. */
interface Agent {
  userAgent: string;
  /** `navigator.userAgentData.platform`, where the browser has it. */
  platform?: string;
  /** More than one touch point: an iPad says it is a Mac. */
  touch: boolean;
}

/** The visitor's system, or undefined when it isn't one these builds run on. */
export function systemOf({ userAgent, platform, touch }: Agent): System | undefined {
  const said = `${platform ?? ""} ${userAgent}`;
  if (platform === "Android" || (!platform && /\bAndroid\b/i.test(userAgent))) return "android";
  if (/iPhone|iPad|iPod|Mobile/i.test(said)) return undefined;
  if (/Mac/i.test(said)) return touch ? undefined : "macos";
  if (/Win/i.test(said)) return "windows";
  if (/Linux|X11|CrOS/i.test(said)) return "linux";
  return undefined;
}

/** The files uploaded so far, by key, from what `/download/` answers:
 * anything that isn't a list of the page's keys, such as a page served in its
 * place, is none. */
export function uploadedOf(answer: unknown): string[] {
  return [...DOWNLOADS.keys()].filter((key) => Array.isArray(answer) && answer.includes(key));
}

/** What the download section offers: the build for the visitor's machine,
 * where its first file is uploaded, and every such build by system, the
 * visitor's first, each with its other files that are uploaded.
 * The chip is the one the browser names where it says (Chromium's
 * `architecture`, "arm" or "x86"), else the one most of that system's
 * machines have: Apple silicon on a Mac, x64 elsewhere. */
export function offer(
  uploaded: readonly string[],
  system: System | undefined,
  architecture?: string,
) {
  const builds = BUILDS.filter((build) => uploaded.includes(build.platform)).map((build) => ({
    ...build,
    others: build.downloads.slice(1).filter((download) => uploaded.includes(download.key)),
  }));
  const order = system ? [system, ...SYSTEMS.filter((other) => other !== system)] : SYSTEMS;
  const systems = order
    .map((each) => ({ system: each, builds: builds.filter((build) => build.system === each) }))
    .filter((row) => row.builds.length > 0);
  const arch =
    architecture === "arm"
      ? "arm64"
      : architecture === "x86" || system !== "macos"
        ? "x64"
        : "arm64";
  const main = builds.find(
    (build) => build.system === system && (build.system === "android" || build.arch === arch),
  );
  return { main, systems };
}
export type Offer = ReturnType<typeof offer>;
