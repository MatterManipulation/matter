import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import { afterAll, beforeAll } from "vitest";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { KIT_COMMAND } from "./host-fixture.ts";

/** Builds `tests/fixtures/<name>` for each name with the kit's command before
 * the file's tests, and removes them after: each one's package, by its name. */
export function builtFixtures<Name extends string>(...names: Name[]) {
  let root = "";
  const packageOf = (name: Name) => join(root, name);
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "matter-built-"));
    await Promise.all(
      names.map((name) =>
        promisify(execFile)(process.execPath, [
          KIT_COMMAND,
          "build",
          `tests/fixtures/${name}`,
          "--out",
          packageOf(name),
        ]),
      ),
    );
  });
  afterAll(async () => {
    if (root)
      await Effect.runPromise(
        removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
      );
  });
  return packageOf;
}
