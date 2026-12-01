import type { HomeAt, Needs, Unfit } from "../src/updates/eligible.ts";
import { LOADER_VERSION } from "../src/updates/eligible.ts";

/** Where every row runs: this app's platform and Electron. */
export const HERE = { platform: "linux-x64", electron: 43 } as const;
/** The app's own code in every candidate row: it opens only format 7, so a
 * home at 9 is one only the candidate can open. */
export const BUNDLED = { version: "2026.11.01.10", minHomeFormat: 7, homeFormat: 7 } as const;
/** The candidate every row changes one thing of: a downloaded version that
 * opens formats 8 to 9. */
export const CANDIDATE: Needs = {
  version: "2026.11.01.12",
  platform: HERE.platform,
  electron: HERE.electron,
  minLoader: LOADER_VERSION,
  minHomeFormat: 8,
  homeFormat: 9,
};
const AT_9: HomeAt = { kind: "format", format: 9 };

export interface Row {
  readonly name: string;
  readonly code: Needs;
  readonly home: HomeAt;
  /** Why it doesn't run here; none when it may. */
  readonly unfit: Unfit | undefined;
}

/** A downloaded version, one field at a time. */
export const CANDIDATE_ROWS: readonly Row[] = [
  { name: "fits: the home at its homeFormat", code: CANDIDATE, home: AT_9, unfit: undefined },
  {
    name: "fits: the home at its minHomeFormat",
    code: { ...CANDIDATE, minHomeFormat: 9, homeFormat: 10 },
    home: AT_9,
    unfit: undefined,
  },
  {
    name: "another platform",
    code: { ...CANDIDATE, platform: "darwin-arm64" },
    home: AT_9,
    unfit: "platform",
  },
  { name: "another Electron", code: { ...CANDIDATE, electron: 44 }, home: AT_9, unfit: "electron" },
  {
    name: "a newer loader",
    code: { ...CANDIDATE, minLoader: LOADER_VERSION + 1 },
    home: AT_9,
    unfit: "loader",
  },
  {
    name: "the home below its minHomeFormat",
    code: { ...CANDIDATE, minHomeFormat: 10, homeFormat: 11 },
    home: AT_9,
    unfit: "homeOlder",
  },
  {
    name: "the home above its homeFormat",
    code: { ...CANDIDATE, minHomeFormat: 7, homeFormat: 8 },
    home: AT_9,
    unfit: "homeNewer",
  },
  {
    name: "the home below the floor",
    code: CANDIDATE,
    home: { kind: "format", format: 5 },
    unfit: "homeOlder",
  },
];

/** The app's own code, by the same rule. */
export const BUNDLED_ROWS: readonly Row[] = [
  {
    name: "the app's own code on a home at its format",
    code: bundledNeeds(),
    home: { kind: "format", format: 7 },
    unfit: undefined,
  },
  {
    name: "the app's own code on a newer home",
    code: bundledNeeds(),
    home: { kind: "format", format: 8 },
    unfit: "homeNewer",
  },
  {
    name: "the app's own code on an older home",
    code: bundledNeeds({ minHomeFormat: 7, homeFormat: 8 }),
    home: { kind: "format", format: 6 },
    unfit: "homeOlder",
  },
  {
    name: "the app's own code on an empty home",
    code: bundledNeeds(),
    home: { kind: "new" },
    unfit: undefined,
  },
];

/** A candidate on a new home: it is stamped at the candidate's own format. */
export const NEW_HOME_ROW: Row = {
  name: "an empty home",
  code: { ...CANDIDATE, minHomeFormat: 10, homeFormat: 11 },
  home: { kind: "new" },
  unfit: undefined,
};

/** The app's own code as the loader sees it: on this platform, Electron and loader. */
function bundledNeeds(formats: { minHomeFormat: number; homeFormat: number } = BUNDLED): Needs {
  return {
    version: BUNDLED.version,
    platform: HERE.platform,
    electron: HERE.electron,
    minLoader: LOADER_VERSION,
    ...formats,
  };
}
