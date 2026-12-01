import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { openingHome } from "../src/shell/home-opening.ts";
import { manifestFile } from "../src/updates/app-folder.ts";
import { choose } from "../src/updates/choose.ts";
import { LOADER_VERSION, type Needs, unfit } from "../src/updates/eligible.ts";
import { signManifest } from "../src/updates/manifest.ts";
import {
  BUNDLED,
  BUNDLED_ROWS,
  CANDIDATE,
  CANDIDATE_ROWS,
  HERE,
  NEW_HOME_ROW,
  type Row,
} from "./eligibility-rows.ts";
import { restartsInto as restartsIntoGate } from "./loader-gates.ts";
import { placeCode } from "./placed-code.ts";
import { type TestSigner, testSigner, trustedKeys } from "./release-signers.ts";
import { tempFolder } from "./temp-folder.ts";

const release = testSigner("release-1");
const keys = trustedKeys(release);

test.each([...CANDIDATE_ROWS, ...BUNDLED_ROWS, NEW_HOME_ROW])("eligibility: $name", (row) => {
  expect(unfit(row.code, { ...HERE, loader: LOADER_VERSION, home: row.home })).toBe(row.unfit);
});

/** A home at the row's format, with the row's code downloaded into it,
 * signed by `signer`; none when the row's code is the app's own. */
async function homeOf(row: Row, signer: TestSigner | null = release): Promise<string> {
  const home = await tempFolder("eligibility");
  if (row.home.kind === "format")
    writeFileSync(join(home, "home.json"), `${JSON.stringify({ format: row.home.format })}\n`);
  if (signer) place(home, row.code, signer);
  return home;
}

function place(home: string, code: Needs, signer: TestSigner) {
  placeCode(home, code.version);
  writeFileSync(
    manifestFile(home, code.version),
    signManifest(
      {
        ...code,
        archive: { url: "https://example.test/a.tar.gz", size: 10, sha256: "0".repeat(64) },
      },
      [signer],
    ),
  );
}

const options = (home: string, formats: Pick<Needs, "minHomeFormat" | "homeFormat"> = BUNDLED) => ({
  home,
  bundled: { root: "/app", version: BUNDLED.version, ...formats },
  here: HERE,
  keys,
  log: () => {},
});

/** Gate 1: the home is opened before Electron gets a folder. */
const opens = (home: string) => openingHome(options(home)).kind === "ready";
/** Gate 2: the code picked after the lock. */
function runs(home: string, version: string) {
  const chosen = choose(options(home));
  return chosen.kind === "run" && chosen.run.version === version;
}
/** Gate 3: a restart another computer asks for, from the app's own code. */
const restartsInto = (home: string, version: string) =>
  restartsIntoGate({
    home,
    running: BUNDLED.version,
    version,
    keys,
    platform: HERE.platform,
    electron: HERE.electron,
  });

test.each(CANDIDATE_ROWS)("the three gates agree: $name", async (row) => {
  const runsHere = row.unfit === undefined;
  expect(await restartsInto(await homeOf(row), row.code.version)).toBe(runsHere);
  expect(opens(await homeOf(row))).toBe(runsHere);
  expect(runs(await homeOf(row), row.code.version)).toBe(runsHere);
});

test("the three gates agree: a version whose signature doesn't check never runs", async () => {
  const row = CANDIDATE_ROWS[0] as Row;
  const stranger = testSigner("release-9");
  expect(await restartsInto(await homeOf(row, stranger), CANDIDATE.version)).toBe(false);
  expect(opens(await homeOf(row, stranger))).toBe(false);
  expect(runs(await homeOf(row, stranger), CANDIDATE.version)).toBe(false);
  const forged = { ...stranger, id: "release-1" };
  expect(opens(await homeOf(row, forged))).toBe(false);
  expect(runs(await homeOf(row, forged), CANDIDATE.version)).toBe(false);
});

test.each(BUNDLED_ROWS)("the loader's gates agree: $name", async (row) => {
  const runsHere = row.unfit === undefined;
  const formats = { minHomeFormat: row.code.minHomeFormat, homeFormat: row.code.homeFormat };
  const opened = await homeOf(row, null);
  expect(openingHome(options(opened, formats)).kind === "ready").toBe(runsHere);
  const chosen = choose(options(await homeOf(row, null), formats));
  expect(chosen.kind === "run" && chosen.run.kind === "bundled").toBe(runsHere);
  if (row.home.kind === "new")
    expect(JSON.parse(readFileSync(join(opened, "home.json"), "utf8"))).toEqual({
      format: row.code.homeFormat,
    });
});
