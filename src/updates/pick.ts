import { compareVersions } from "../sdk/date-version.ts";
import type { StartRecord } from "./app-folder.ts";
import { type Here, type Needs, type Unfit, unfit } from "./eligible.ts";
import type { Manifest } from "./manifest.ts";

/** Starts a version gets without reaching its good start before it is marked bad. */
export const FAILED_STARTS = 2;

/** A downloaded version as the loader finds it: its manifest once it checks
 * with the release keys (undefined when it doesn't), and its start record. */
export interface Placed {
  version: string;
  manifest: Manifest | undefined;
  start: StartRecord | "unreadable" | undefined;
}

/** The code to run: the app's own, or a downloaded version, and the home format it writes. */
export type Pick =
  | { kind: "bundled"; version: string; homeFormat: number }
  | {
      kind: "placed";
      version: string;
      homeFormat: number;
      /** This start's number while it hasn't started well once; 0 once it has. */
      tries: number;
    };

/** What the loader picks: the code to run, the versions to mark bad as it
 * does, and the version to mark started well, whose migration of the home
 * committed while its record still counts tries. With nothing to run, why
 * the app's own code can't run here either. */
export type Picked = { failed: string[]; started: string | undefined } & (
  | { run: Pick }
  | { run: undefined; unfit: Unfit }
);

/**
 * Which code Matter runs: the newest downloaded version that checks with the
 * release keys, may run here (`unfit`), is newer than the app's own and
 * isn't marked bad; the app's own otherwise, when it may run here; and when
 * it may not, the newest such version older than it. One that has started
 * `FAILED_STARTS` times without its good start is marked bad here, in
 * `failed`, and the next is picked; but the version whose migration of the
 * home committed has had its good start, whatever its record says, and it is
 * marked so (`started`).
 */
export function pick(input: { bundled: Needs; here: Here; placed: readonly Placed[] }): Picked {
  const { bundled, here } = input;
  const committed = here.home.kind === "format" ? here.home.committed : undefined;
  const started = input.placed.find(
    (placed) =>
      placed.version === committed &&
      placed.manifest?.version === placed.version &&
      placed.start !== "unreadable" &&
      placed.start?.state === "trying",
  )?.version;
  const failed: string[] = [];
  const eligible = input.placed
    .filter(
      (placed) =>
        placed.manifest?.version === placed.version &&
        unfit(placed.manifest, here) === undefined &&
        placed.start !== "unreadable" &&
        placed.start?.state !== "bad",
    )
    .sort((a, b) => compareVersions(b.version, a.version));
  /** The first of `candidates` that runs, newest first, marking those whose tries are spent. */
  const first = (candidates: readonly Placed[]): Pick | undefined => {
    for (const placed of candidates) {
      const { manifest } = placed;
      const start = placed.version === started ? ({ state: "good" } as const) : placed.start;
      if (!manifest || start === "unreadable") continue;
      if (start?.state === "trying" && start.tries >= FAILED_STARTS) {
        failed.push(placed.version);
        continue;
      }
      const tries = start?.state === "good" ? 0 : start?.state === "trying" ? start.tries + 1 : 1;
      return { kind: "placed", version: placed.version, homeFormat: manifest.homeFormat, tries };
    }
    return undefined;
  };
  const newer = first(
    eligible.filter((placed) => compareVersions(placed.version, bundled.version) > 0),
  );
  if (newer) return { run: newer, failed, started };
  const why = unfit(bundled, here);
  if (!why)
    return {
      run: { kind: "bundled", version: bundled.version, homeFormat: bundled.homeFormat },
      failed,
      started,
    };
  const older = first(
    eligible.filter((placed) => compareVersions(placed.version, bundled.version) <= 0),
  );
  return older ? { run: older, failed, started } : { run: undefined, failed, started, unfit: why };
}
