// A workshop as Matter makes it, and its commands, for the workshop tests.

import { execFile } from "node:child_process";
import { glob, mkdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { expect } from "vitest";
import { workshopOf } from "../src/home/conversation-files.ts";
import { QUARK_TEST_TIMEOUT_MS } from "../src/sdk/build/test-target.ts";
import { commandLine } from "../src/sdk/commands.ts";
import { type Problem, problemOf } from "../src/sdk/errors.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { keepWorkshop } from "./installer-services.ts";
import { tempFolder } from "./temp-folder.ts";

const run = promisify(execFile);

/** A workshop made as Matter makes it as it starts, from this checkout, with
 * Node as Matter's Node; what it couldn't do, in `failures`. */
export async function workshop(prepare?: (folder: string) => Promise<void>, matter = resolve(".")) {
  const home = join(await tempFolder("workshop"), "home");
  const folder = workshopOf(home);
  await mkdir(folder, { recursive: true });
  await prepare?.(folder);
  const failures: Problem[] = [];
  // Extraction/relocation is covered in kit.test; this seam takes the kit
  // already selected by its caller, exactly as main supplies it.
  const packages = buildEnvironment.packages;
  const kept = keepWorkshop(
    home,
    {
      matter,
      node: process.execPath,
      packages,
    },
    (error) => failures.push(problemOf(error)),
  );
  await kept.start([]);
  return { home, folder, failures, kept, packages };
}

/** Runs one of the workshop's commands from the workshop, as an agent does. */
export function tool(folder: string, command: "tsc" | "vitest", args: string[]) {
  const launcher = join(folder, "node_modules", ".bin", command);
  const [file, line, options] = commandLine(
    process.platform === "win32" ? `${launcher}.cmd` : launcher,
    args,
  );
  // The tests' own Vitest is no parent of the workshop's, whose output is
  // read plain, as Vitest colours it on Windows whatever the terminal.
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST")),
    ),
    NO_COLOR: "1",
  };
  return run(file, line, { ...options, cwd: folder, env, maxBuffer: 16 * 1024 * 1024 });
}

/** Like matter-quark test, budget for runQuark's real build and process
 * startup. Check the files that ran, independent of console formatting. */
export async function testQuarks(folder: string, filters: string[]) {
  const excluded = ["**/node_modules/**", "**/.matter/**", "examples/appearance/**"];
  const expected: string[] = [];
  for await (const file of glob(
    filters.map((filter) => `${filter}/**/*.test.{ts,tsx}`),
    {
      cwd: folder,
      exclude: excluded,
    },
  ))
    expected.push(file.split(sep).join("/"));
  expect(expected.length).toBeGreaterThan(0);
  const report = join(folder, "test-results.json");
  await tool(folder, "vitest", [
    "run",
    `--testTimeout=${QUARK_TEST_TIMEOUT_MS}`,
    "--maxWorkers=2",
    "--reporter=json",
    `--outputFile=${report}`,
    ...filters,
    ...excluded.flatMap((pattern) => ["--exclude", pattern]),
  ]);
  const result = JSON.parse(await readFile(report, "utf8"));
  expect(result.success).toBe(true);
  expect(
    result.testResults
      .map((file: { name: string }) => relative(folder, file.name).split(sep).join("/"))
      .sort(),
  ).toEqual(expected.sort());
  for (const file of result.testResults) {
    expect(file.status, file.name).toBe("passed");
    expect(file.assertionResults.length, file.name).toBeGreaterThan(0);
    for (const assertion of file.assertionResults)
      expect(assertion.status, assertion.fullName).toBe("passed");
  }
}

/** The examples, the starter, and the quarks Matter ships preinstalled. */
export const EXAMPLES = [
  "agents",
  "appearance",
  "consumer",
  "gluons",
  "notify",
  "palette",
  "provider",
  "settings",
  "shortcuts",
  "skills",
  "starter",
  "stored",
  "theme",
  "tools",
  "views",
  "watch",
];
