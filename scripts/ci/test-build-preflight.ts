// node scripts/ci/test-build-preflight.ts: what Test build's preflight
// decides before anything is packaged (.github/workflows/test-build.yml). It
// resolves the ref asked for to a commit of this repository, refuses one
// whose loader, Electron major or home formats differ from main's (an update
// can't bring those: the installed app and its home stay main's), and picks
// the version: this UTC hour, or an hour past the newest the site serves on
// either feed, so a test build always goes out over what is live. Imports
// nothing outside Node built-ins and two dependency-free modules of the
// checkout, so the job installs no dependencies and holds no secret.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PLATFORMS, type Platform } from "../../src/platforms.ts";
import { compareVersions, isVersion, versionAt } from "../../src/sdk/date-version.ts";

const HOUR_MS = 60 * 60_000;

/** A version's hour, in milliseconds. */
const hourOf = (version: string) => {
  const [year, month, day, hour] = version.split(".").map(Number);
  return Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1, hour ?? 0);
};

/** The version a test build made at `now` carries: this UTC hour, or an hour
 * past the newest of `live` when that is as new, so it goes out over every
 * release and test build the site serves. Refused when that is more than
 * `maxAheadHours` past this hour: a run of test builds that ran ahead, whose
 * next one would be stamped further into the future than a release made
 * then could pass. */
export function nextTestVersion(now: Date, live: readonly string[], maxAheadHours = 6): string {
  const here = versionAt(now);
  const newest = live.filter(isVersion).sort(compareVersions).at(-1);
  const next =
    newest && compareVersions(newest, here) >= 0
      ? versionAt(new Date(hourOf(newest) + HOUR_MS))
      : here;
  const ahead = (hourOf(next) - hourOf(here)) / HOUR_MS;
  if (ahead > maxAheadHours)
    throw new Error(
      `The next test build would be ${next}, ${ahead} hours past ${here}, more than ${maxAheadHours}: wait for the hour to catch up`,
    );
  return next;
}

/** What an update can't change, as a commit's files say it. */
export interface Fixed {
  readonly electron: string;
  readonly loader: number;
  readonly homeFormat: number;
  readonly minHomeFormat: number;
}

/** A whole-number constant `name` that `source` exports, ignoring comments. */
function constant(source: string, name: string, file: string): number {
  const code = source.replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/[^\n]*/gm, "");
  const found = new RegExp(`export const ${name} = (\\d+);`).exec(code)?.[1];
  if (found === undefined) throw new Error(`${file} exports no ${name} as a number`);
  return Number(found);
}

/** What `package.json`, `src/updates/eligible.ts` and `src/home/home-format.ts` fix. */
export function fixedBy(files: {
  readonly packageJson: string;
  readonly eligible: string;
  readonly homeFormat: string;
}): Fixed {
  const electron = (
    JSON.parse(files.packageJson) as { devDependencies?: Record<string, string> }
  ).devDependencies?.electron?.trim();
  if (!electron || !/^\D*\d+\./.test(electron))
    throw new Error("package.json names no Electron version");
  return {
    electron,
    loader: constant(files.eligible, "LOADER_VERSION", "src/updates/eligible.ts"),
    homeFormat: constant(files.homeFormat, "HOME_FORMAT", "src/home/home-format.ts"),
    minHomeFormat: constant(files.homeFormat, "MIN_HOME_FORMAT", "src/home/home-format.ts"),
  };
}

/** Why `asked`'s build can't update a Matter built from `main`, or undefined. */
export function unlikeMain(main: Fixed, asked: Fixed): string | undefined {
  const differ = (Object.keys(main) as (keyof Fixed)[]).filter((key) => main[key] !== asked[key]);
  if (differ.length === 0) return undefined;
  return `The ref changes ${differ.map((key) => `${key} (${main[key]} on main, ${asked[key]} there)`).join(", ")}: a test build updates only a Matter it can run in, so these land through a Release`;
}

/** The runner each desktop platform is packaged on, as Release's. */
const RUNNERS: Record<Platform, string> = {
  "linux-x64": "ubuntu-24.04",
  "linux-arm64": "ubuntu-24.04-arm",
  "win32-x64": "windows-2025",
  "win32-arm64": "windows-11-arm",
  "darwin-arm64": "macos-15",
  "darwin-x64": "macos-15-intel",
};
/** The maintainer's own machines: a test build's default. */
const MINE: readonly Platform[] = ["linux-arm64", "darwin-arm64"];

export const platformsOf = (choice: string): readonly Platform[] => {
  if (choice === "mine") return MINE;
  if (choice === "all") return PLATFORMS;
  throw new Error(`platforms is mine or all, not ${choice}`);
};

const gh = (path: string): unknown =>
  JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 16 * 1024 ** 2 }));

/** `ref` as a commit of `repo`: a branch of it, or a whole SHA reachable from
 * one of its branches. GitHub answers a fork's commit by its SHA under the
 * repository it forked, so a SHA alone proves nothing. */
function commitOf(repo: string, ref: string): string {
  if (/^[0-9a-f]{40}$/.test(ref)) {
    const heads = gh(`repos/${repo}/commits/${ref}/branches-where-head`) as unknown[];
    if (heads.length > 0) return ref;
    const { status } = gh(`repos/${repo}/compare/${ref}...main`) as { status?: string };
    if (status === "identical" || status === "ahead") return ref;
    const branches = gh(`repos/${repo}/branches?per_page=100`) as { name?: string }[];
    for (const branch of branches) {
      if (!branch.name || branch.name === "main") continue;
      const compared = gh(`repos/${repo}/compare/${ref}...${encodeURIComponent(branch.name)}`) as {
        status?: string;
      };
      if (compared.status === "identical" || compared.status === "ahead") return ref;
    }
    throw new Error(`${ref} is on no branch of ${repo}: push it to a branch here first`);
  }
  const branch = gh(`repos/${repo}/branches/${encodeURIComponent(ref)}`) as {
    commit?: { sha?: string };
  };
  const sha = branch.commit?.sha;
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${ref} is no branch of ${repo}`);
  return sha;
}

/** A file of `repo` at `sha`, as text. */
function fileAt(repo: string, sha: string, path: string): string {
  const { content } = gh(`repos/${repo}/contents/${path}?ref=${sha}`) as { content?: string };
  if (content === undefined) throw new Error(`${path} isn't a file at ${sha}`);
  return Buffer.from(content, "base64").toString("utf8");
}

const FIXED_FILES = {
  packageJson: "package.json",
  eligible: "src/updates/eligible.ts",
  homeFormat: "src/home/home-format.ts",
} as const;

/** The version each of `platforms`' latest.json and test.json name on Matter's site; none for a 404. */
async function liveVersions(platforms: readonly Platform[]): Promise<string[]> {
  const versions: string[] = [];
  for (const platform of platforms)
    for (const name of ["latest.json", "test.json"]) {
      const url = `https://mattermanipulation.com/updates/${platform}/${name}`;
      const response = await fetch(url, { headers: { "cache-control": "no-cache" } });
      if (response.status === 404) continue;
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      // Its version alone: what is live, not whether it is trusted.
      const { version } = (await response.json()) as { version?: unknown };
      if (typeof version !== "string" || !isVersion(version))
        throw new Error(`${url} names no version`);
      versions.push(version);
    }
  return versions;
}

/** Whether `updatesSource` (`src/updates/updates.ts`) supports leaving test
 * builds, so a branch cut before this feature can't trap a follower on it. */
export const supportsLeaveTestBuilds = (updatesSource: string) =>
  /\bleaveTestBuilds\b/.test(updatesSource.replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/[^\n]*/gm, ""));

async function main() {
  if (process.argv.includes("--release-version")) {
    const version = nextTestVersion(new Date(), await liveVersions(PLATFORMS));
    console.log(`Release version ${version}`);
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
    return;
  }
  const {
    GITHUB_REPOSITORY: repo,
    GITHUB_SHA: mainSha,
    INPUT_REF: ref,
    INPUT_PLATFORMS: choice,
  } = process.env;
  if (!repo || !mainSha || !ref || !choice)
    throw new Error("GITHUB_REPOSITORY, GITHUB_SHA, INPUT_REF and INPUT_PLATFORMS must be set");
  const platforms = platformsOf(choice);
  const sha = commitOf(repo, ref);
  const main = fixedBy({
    packageJson: readFileSync(FIXED_FILES.packageJson, "utf8"),
    eligible: readFileSync(FIXED_FILES.eligible, "utf8"),
    homeFormat: readFileSync(FIXED_FILES.homeFormat, "utf8"),
  });
  const asked = fixedBy({
    packageJson: fileAt(repo, sha, FIXED_FILES.packageJson),
    eligible: fileAt(repo, sha, FIXED_FILES.eligible),
    homeFormat: fileAt(repo, sha, FIXED_FILES.homeFormat),
  });
  const unlike = unlikeMain(main, asked);
  if (unlike) throw new Error(unlike);
  if (!supportsLeaveTestBuilds(fileAt(repo, sha, "src/updates/updates.ts")))
    throw new Error(
      `${sha} predates Leave test builds (src/updates/updates.ts has no leaveTestBuilds): rebase it onto main first`,
    );
  const version = nextTestVersion(new Date(), await liveVersions(PLATFORMS));
  const matrix = {
    include: platforms.map((platform) => ({ platform, runner: RUNNERS[platform] })),
  };
  console.log(`Test build ${version} of ${sha} for ${platforms.join(" ")}`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `sha=${sha}\nmain_sha=${mainSha}\nversion=${version}\nplatforms=${platforms.join(" ")}\nmatrix=${JSON.stringify(matrix)}\n`,
    );
}

const isEntry =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) await main();
