import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { buildKitCli } from "../scripts/kit-build.mjs";
import { kitDigest } from "../src/installer/kit.ts";
import { tempFolder } from "./temp-folder.ts";

// pnpm install makes a package's bin executable only when it is there, after
// a build: the kit's digest, which counts whether its owner may run a file,
// must not depend on which came first.
test.skipIf(process.platform === "win32")(
  "the kit's commands build to the same digest whether a file they replace could be run or not",
  async () => {
    const digests: string[] = [];
    for (const mode of [0o644, 0o755]) {
      const folder = await tempFolder("kit-cli");
      const cli = join(folder, "matter-quark.mjs");
      for (const file of [
        cli,
        join(folder, "matter.mjs"),
        join(folder, "declaration-reader.mjs"),
      ]) {
        await writeFile(file, "");
        await chmod(file, mode);
      }
      await buildKitCli(cli);
      digests.push(await Effect.runPromise(kitDigest(folder)));
    }
    expect(digests[1]).toBe(digests[0]);
  },
);
