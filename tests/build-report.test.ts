import { execFile } from "node:child_process";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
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
