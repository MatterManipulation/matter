import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import {
  HomeFormatMismatch,
  type HomeRefused,
  isHomeRefused,
  stampHome,
} from "../home/home-format.ts";
import { MigrationUnreadable } from "../home/migrating.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { versionAt } from "../sdk/date-version.ts";
import { failureAccount } from "../sdk/errors.ts";
import {
  codeComplete,
  codeOf,
  forgetStart,
  placedVersions,
  readManifestText,
  readStart,
  writeStart,
} from "./app-folder.ts";
import { type HomeAt, LOADER_VERSION, type Needs, readHomeAt } from "./eligible.ts";
import { type ReleaseKeys, verifyManifest } from "./manifest.ts";
import { FAILED_STARTS, type Pick, type Placed, pick } from "./pick.ts";

/** The loader couldn't count the start of a version it tries: without the
 * count, a version that never starts would never give way, so none runs. */
class StartNotCounted extends matterFailure<StartNotCounted>()("START_NOT_COUNTED", {
  fields: { home: Schema.String, report: Schema.String },
  message: "Matter couldn't write to its folder, so it didn't start.",
  guidance: ({ home }) => `Its folder is ${home}.`,
}) {}

/** Why no code here opens a home: its header, its migration's record, or
 * the rule. */
export type HomeRefusal = HomeRefused | MigrationUnreadable;
/** Why the loader runs nothing on a home. */
export type LoaderRefusal = HomeRefusal | StartNotCounted;

/** The code a start runs, and the version it is still trying, if any: one
 * that hasn't started well yet. Or refused: no code here may run on the home
 * as it is, or its start couldn't be counted. */
export type Chosen =
  | { kind: "run"; root: string; run: Pick; trying?: string }
  | { kind: "refused"; problem: LoaderRefusal };

/** What the loader picks from, for one start. */
export interface ChooseOptions {
  home: string;
  /** The app's own code: its folder, its version and the home formats it opens. */
  bundled: { root: string; version: string; homeFormat: number; minHomeFormat: number };
  /** This app's platform, as `${process.platform}-${process.arch}`, and its Electron major. */
  here: { platform: string; electron: number };
  /** The release keys downloads are checked with; none, and only the app's own code is a candidate. */
  keys: ReleaseKeys | undefined;
  log(line: string, detail?: string): void;
}

/** The version of the app's own code in `root`: the hour `pnpm package`
 * stamped it with. A checkout's own version is never released, so a
 * development run carries the hour it started, as `pnpm dev` built it then. */
export const ownVersion = (root: string, packaged: boolean, now: Date): string =>
  packaged
    ? (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version
    : versionAt(now);

/** The downloaded versions in `<home>/app/`, each with its manifest once it
 * checks with `keys`, and its start record. One whose manifest doesn't
 * check, or whose code isn't all there, is said in `log` and is no
 * candidate. */
function placedIn(home: string, keys: ReleaseKeys, log: ChooseOptions["log"]): Placed[] {
  return placedVersions(home).map((version) => {
    const text = readManifestText(home, version);
    let manifest: Placed["manifest"];
    if (!codeComplete(home, version))
      log(`Matter ${version} in ${codeOf(home, version)} isn't run: its code isn't all there`);
    else if (text !== undefined)
      try {
        manifest = verifyManifest(text, keys);
      } catch (error) {
        log(`Matter ${version} in ${codeOf(home, version)} isn't run: ${failureAccount(error)}`);
      }
    return { version, manifest, start: readStart(home, version) };
  });
}

/** Reads the home's header and the downloaded versions, and picks what may
 * run on it, writing nothing. */
function select(options: ChooseOptions) {
  const { home, bundled, here, keys, log } = options;
  let homeAt: HomeAt;
  try {
    homeAt = readHomeAt(home);
  } catch (error) {
    if (isHomeRefused(error) || error instanceof MigrationUnreadable)
      return { kind: "refused", problem: error } as const;
    throw error;
  }
  let placed: Placed[] = [];
  if (keys !== undefined && homeAt.kind !== "new")
    try {
      placed = placedIn(home, keys, log);
    } catch (error) {
      log(
        `Matter couldn't read its downloaded versions, so only its own may run: ${failureAccount(error)}`,
      );
    }
  const own: Needs = { ...bundled, ...here, minLoader: LOADER_VERSION };
  const picked = pick({
    bundled: own,
    here: { ...here, loader: LOADER_VERSION, home: homeAt },
    placed,
  });
  if (picked.run)
    return {
      kind: "picked",
      homeAt,
      run: picked.run,
      failed: picked.failed,
      started: picked.started,
    } as const;
  const format = homeAt.kind === "format" ? homeAt.format : 0;
  const snapshot = homeAt.kind === "format" ? homeAt.missingSnapshot : undefined;
  return {
    kind: "refused",
    problem: new HomeFormatMismatch({
      home,
      newer: picked.unfit === "homeNewer",
      format,
      min: bundled.minHomeFormat,
      max: bundled.homeFormat,
      ...(snapshot !== undefined ? { snapshot } : {}),
      report:
        snapshot !== undefined
          ? `${home} has a pending migration whose backup at ${snapshot} is missing or not a real folder`
          : `${home} is format ${format}; this Matter's own code opens ${bundled.minHomeFormat} to ${bundled.homeFormat}, and no version downloaded here opens it`,
    }),
  } as const;
}

/**
 * What may run on the home, decided the same way by both of the loader's
 * gates: before Electron gets a folder in it (`openingHome`) and after the
 * single-instance lock (`choose`). A new home is stamped at the format of the
 * code chosen before anything else is made in it, then read again, in case
 * another start stamped it first. Refused, the home is left as it was.
 */
export function claim(options: ChooseOptions):
  | { kind: "refused"; problem: HomeRefusal }
  | {
      kind: "claimed";
      run: Pick;
      failed: readonly string[];
      started: string | undefined;
    } {
  const selected = select(options);
  if (selected.kind === "refused" || selected.homeAt.kind !== "new")
    return selected.kind === "refused" ? selected : { ...selected, kind: "claimed" };
  try {
    stampHome(options.home, selected.run.homeFormat);
  } catch (error) {
    if (isHomeRefused(error)) return { kind: "refused", problem: error };
    throw error;
  }
  const stamped = select(options);
  return stamped.kind === "refused" ? stamped : { ...stamped, kind: "claimed" };
}

/** Picks and counts a version, once the home is claimed for it. No start
 * record is changed until the code picked is known to run on the home. */
export function choose(options: ChooseOptions): Chosen {
  const { home, bundled, log } = options;
  const claimed = claim(options);
  if (claimed.kind === "refused") return claimed;
  const { run, failed, started } = claimed;
  try {
    // Its migration committed, so it started well, whether or not the app's
    // own mark of it was written before the record went.
    if (started) markStarted(home, started);
    for (const version of failed) {
      writeStart(home, version, { state: "bad" });
      log(
        `Matter ${version} stopped before it started, ${FAILED_STARTS} times: it won't run again, and Matter ${run.version} runs`,
      );
    }
    if (run.kind === "placed" && run.tries > 0)
      writeStart(home, run.version, { state: "trying", tries: run.tries });
  } catch (error) {
    // Counting is how a version that doesn't start gives way: without it, none runs.
    return {
      kind: "refused",
      problem: new StartNotCounted({
        home,
        report: `Matter couldn't count its start: ${failureAccount(error)}`,
      }),
    };
  }
  return run.kind === "placed"
    ? {
        kind: "run",
        root: codeOf(home, run.version),
        run,
        ...(run.tries > 0 ? { trying: run.version } : {}),
      }
    : { kind: "run", root: bundled.root, run };
}

/** The version still being tried reached its good start: it is never marked bad. */
export function markStarted(home: string, version: string): void {
  writeStart(home, version, { state: "good" });
}

/** This start reached its good start, as `Loader.started` answers it: true
 * once it can never count as a failed try, written good on disk or not a
 * try at all; false when writing that failed, which `log` says. */
export function markGoodStart(
  home: string,
  trying: string | undefined,
  log: (line: string) => void,
  /** Told only once the good start is on disk, as the start's watch is:
   * a mark that failed leaves it as it was, so a later call can still land. */
  heard: () => void = () => {},
): boolean {
  if (trying === undefined) {
    heard();
    return true;
  }
  try {
    markStarted(home, trying);
  } catch (error) {
    log(`Matter ${trying} started, and saying so failed: ${failureAccount(error)}`);
    return false;
  }
  heard();
  return true;
}

/** Takes back a start's try: one that handed over to the Matter already
 * running, or that the person or the system quit. */
export function uncountStart(home: string, version: string): void {
  const start = readStart(home, version);
  if (start === undefined || start === "unreadable" || start.state !== "trying") return;
  if (start.tries > 1) writeStart(home, version, { state: "trying", tries: start.tries - 1 });
  else forgetStart(home, version);
}
