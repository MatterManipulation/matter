import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import {
  neededProviders,
  QUARK_GROUPS,
  type QuarkContractInfo,
  quarksToCheck,
} from "../scripts/ci/quark-groups.ts";

const LISTED = ["slides", "draw", "pdf", "code", "terminal", "browser"];
const GROUPS = [["browser", "code", "terminal"], ["slides"], ["pdf", "draw"]];

test("with nothing named, every quark listed is checked, in the list's order", () => {
  expect(quarksToCheck(LISTED, [], GROUPS)).toEqual({ ok: true, names: LISTED });
});

test("named quarks are checked in the list's order, and a name not listed is refused", () => {
  expect(quarksToCheck(LISTED, ["terminal", "code"], GROUPS)).toEqual({
    ok: true,
    names: ["code", "terminal"],
  });
  expect(quarksToCheck(LISTED, ["code", "jira"], GROUPS)).toMatchObject({ ok: false });
});

test("a group checks its own quarks, in the list's order", () => {
  expect(quarksToCheck(LISTED, ["--group", "1/3"], GROUPS)).toEqual({
    ok: true,
    names: ["code", "terminal", "browser"],
  });
  expect(quarksToCheck(LISTED, ["--group", "3/3"], GROUPS)).toEqual({
    ok: true,
    names: ["draw", "pdf"],
  });
});

test("every group refuses when the groups don't hold each listed quark exactly once", () => {
  const added = quarksToCheck([...LISTED, "jira"], ["--group", "2/3"], GROUPS);
  expect(added).toMatchObject({ ok: false });
  expect(!added.ok && added.reason).toContain("jira is listed and in no group");

  const gone = quarksToCheck(
    LISTED.filter((name) => name !== "pdf"),
    ["--group", "2/3"],
    GROUPS,
  );
  expect(!gone.ok && gone.reason).toContain("pdf is in a group and not listed");

  const twice = quarksToCheck(
    LISTED,
    ["--group", "2/3"],
    [...GROUPS.slice(0, 2), ["pdf", "draw", "code"]],
  );
  expect(!twice.ok && twice.reason).toContain("code is in more than one group");
});

test("a group is refused when CI runs another number of groups, or out of range", () => {
  for (const group of ["1/2", "4/4", "0/3", "4/3", "1", "a/3"])
    expect(quarksToCheck(LISTED, ["--group", group], GROUPS)).toMatchObject({ ok: false });
  expect(quarksToCheck(LISTED, ["--group"], GROUPS)).toMatchObject({ ok: false });
  expect(quarksToCheck(LISTED, ["--group", "1/3", "code"], GROUPS)).toMatchObject({ ok: false });
});

test("CI's groups hold no quark twice and match check.yml's matrix", () => {
  const grouped = QUARK_GROUPS.flat();
  expect(new Set(grouped).size).toBe(grouped.length);
  expect(quarksToCheck(grouped, ["--group", `1/${QUARK_GROUPS.length}`])).toMatchObject({
    ok: true,
  });
  const workflow = readFileSync(resolve(".github/workflows/check.yml"), "utf8");
  const expectedMatrix = `group: [${QUARK_GROUPS.map((_, i) => i + 1).join(", ")}]`;
  expect(workflow).toContain(expectedMatrix);
});

test("neededProviders discovers direct and transitive providers outside the selected group", () => {
  const listed = ["slides", "code", "terminal", "browser", "base"];
  const info = new Map<string, QuarkContractInfo>([
    ["slides", { dependencies: [] }],
    ["code", { dependencies: ["@matter/browser", "@matter/terminal", "better-sqlite3"] }],
    ["terminal", { contract: "@matter/terminal", dependencies: ["@matter/base"] }],
    ["browser", { contract: "@matter/browser", dependencies: [] }],
    ["base", { contract: "@matter/base", dependencies: [] }],
  ]);

  expect(neededProviders(listed, ["code"], info)).toEqual(["terminal", "browser", "base"]);
  expect(neededProviders(listed, ["code", "browser"], info)).toEqual(["terminal", "base"]);
  expect(neededProviders(listed, ["slides"], info)).toEqual([]);
});
