import { execFile } from "node:child_process";
import { cp, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { STAGING } from "../src/sdk/build/generated.ts";
import { KIT_COMMAND } from "./host-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const execute = promisify(execFile);

test("a failed type check reaches --failure as a coded failure holding its diagnostics", async () => {
  const root = await tempFolder("build-report");
  const folder = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true });
  const backend = join(folder, "src/index.ts");
  await writeFile(
    backend,
    `${await readFile(backend, "utf8")}\nexport const wrong: number = "words";\n`,
  );
  const failure = join(root, "failure.json");
  const result = await execute(
    process.execPath,
    [KIT_COMMAND, "build", folder, "--out", join(root, "out"), "--failure", failure],
    { encoding: "utf8" },
  ).then(
    () => {
      throw new Error("The mistyped quark built");
    },
    (error: { code: number; stderr: string }) => error,
  );
  expect(result.code).toBe(1);
  // The author reads the errors where the command prints; Matter's installer
  // takes them from the file, which nothing else the process prints reaches.
  expect(result.stderr).toMatch(/^src\/index\.ts\(\d+,\d+\): error TS2322:/m);
  const problem = JSON.parse(await readFile(failure, "utf8"));
  expect(problem).toMatchObject({ code: "QUARK_BUILD_FAILED" });
  expect(problem.detail.report).toMatch(/^src\/index\.ts\(\d+,\d+\): error TS2322:/m);
});

test("a file made at --out while the build runs is left alone, and the build says so", async () => {
  const root = await tempFolder("build-report");
  const folder = join(root, "greeter");
  await cp(resolve("tests/fixtures/greeter"), folder, { recursive: true });
  const out = join(root, "out");
  const building = execute(process.execPath, [KIT_COMMAND, "build", folder, "--out", out], {
    encoding: "utf8",
  }).then(
    () => "built",
    (error: { stderr: string }) => error.stderr,
  );
  // The build has found --out free once it writes its package beside it.
  await expect
    .poll(async () => (await readdir(root)).some((name) => name.startsWith(STAGING)), {
      timeout: 20_000,
      interval: 5,
    })
    .toBe(true);
  await writeFile(out, "the person's own");
  expect(await building).toContain(`${out} can't be read as a folder`);
  expect(await readFile(out, "utf8")).toBe("the person's own");
  expect((await readdir(root)).sort()).toEqual(["greeter", "out"]);
});
