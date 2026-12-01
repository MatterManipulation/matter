import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { linkKit } from "../src/sdk/build/links.ts";
import { typeCheck } from "../src/sdk/build/type-check.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { tempFolder } from "./temp-folder.ts";

test("the compiler refuses raw selects in quark source, allowing MenuField, text and test fixtures", async () => {
  const directory = await tempFolder("raw-select");
  await mkdir(join(directory, "ui"));
  await mkdir(join(directory, "test"));
  await Effect.runPromise(linkKit(directory, resolve("node_modules")));
  const raw = join(directory, "ui/raw.tsx");
  const valid = join(directory, "ui/valid.tsx");
  const fixture = join(directory, "test/fixture.tsx");
  await writeFile(
    raw,
    "export const raw = <select><option>One</option></select>; export const empty = <select />;",
  );
  await writeFile(
    valid,
    `import { MenuField } from "@matter/ui";
export const field = <MenuField label="Choice" value="one" options={[{value:"one", label:"One"}]} onChange={() => {}} />;
export const example = "<select />";`,
  );
  await writeFile(fixture, "export const fixture = <select />;");
  expect(() => typeCheck(directory, [valid, fixture])).not.toThrow();
  let report = "";
  try {
    typeCheck(directory, [raw, valid, fixture]);
  } catch (error) {
    expect(problemOf(error).code).toBe("QUARK_BUILD_FAILED");
    report = problemOf(error).report ?? "";
  }
  expect(report.split("\n").filter((line) => line.startsWith("ui/"))).toEqual([
    expect.stringMatching(/^ui\/raw\.tsx.*TS90008.*MenuField/),
    expect.stringMatching(/^ui\/raw\.tsx.*TS90008.*MenuField/),
  ]);
});
