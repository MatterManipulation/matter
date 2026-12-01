import * as Effect from "effect/Effect";
/** How long one of a quark's tests may take: runQuark builds the quark and
 * starts it in real processes, which takes seconds, more on a loaded machine.
 * `matter-quark test` gives it to Vitest, whatever the quark's config says. */
export const QUARK_TEST_TIMEOUT_MS = 120_000;

/** Where a test run keeps the packages its processes build, made and
 * removed by the run (`matter-quark test`, Matter's own suite), so each
 * process builds a quark's folder once (`@matter/testing`). */
export const TEST_BUILDS_VARIABLE = "MATTER_TEST_BUILDS";
/** Inside Matter's checkout, the folder in a run's builds folder holding
 * the process entries its global setup built (`HOST_ENTRIES`). */
export const HOST_ENTRIES_FOLDER = "host";

// Which project `matter-quark test` runs, and which of its tests.
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import { optional } from "./effects.ts";

const isFile = (path: string) =>
  optional(() => stat(path), ["ENOENT", "ENOTDIR"]).pipe(
    Effect.map((entry) => entry?.isFile() ?? false),
  );

/** The project and filters `matter-quark test` takes from its arguments. A first argument
 * selects the project when it is one, a quark's folder (quark.json) or a repository's
 * (package.json); anything else, a quark's test folder included, filters the tests of the
 * project here, so the command links no kit into a folder that isn't one. */
export const testTarget = Effect.fn("testTarget")(function* (args: readonly string[], cwd: string) {
  const [first, ...rest] = args;
  const folder = first && !first.startsWith("-") ? resolve(cwd, first) : undefined;
  const project =
    folder !== undefined &&
    ((yield* isFile(join(folder, "quark.json"))) || (yield* isFile(join(folder, "package.json"))));
  const filters = project ? rest : [...args];
  return {
    folder: project ? folder : resolve(cwd),
    filters: filters[0] === "--" ? filters.slice(1) : filters,
  };
});
