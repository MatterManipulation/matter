import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { KIT_COMMAND } from "./host-fixture.ts";

const run = promisify(execFile);
const invalidBuild = (file: string, change: (source: string) => string) =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "palette-build-"))),
      (root) => removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    const folder = join(root, "source");
    yield* Effect.promise(async () => {
      await cp(resolve("tests/fixtures/palette-probe"), folder, {
        recursive: true,
        filter: (path) => !["node_modules", ".matter", "matter"].includes(basename(path)),
      });
      const path = join(folder, file);
      await writeFile(path, change(await readFile(path, "utf8")));
    });
    return yield* Effect.flip(
      Effect.tryPromise({
        try: () =>
          run(process.execPath, [KIT_COMMAND, "build", folder, "--out", join(root, "package")]),
        catch: (error) => error as Error & { stderr: string },
      }),
    );
  });
it.effect("the build refuses command params that do not decode even after a type cast", () =>
  Effect.gen(function* () {
    const error = yield* invalidBuild("src/index.ts", (source) =>
      source.replace('params: { id: "command" }', "params: { id: 42 } as never"),
    );
    expect(error.stderr).toContain("string");
  }),
);
it.effect("the build refuses a required action quark.json does not declare", () =>
  Effect.gen(function* () {
    const error = yield* invalidBuild("src/service.ts", (source) =>
      source.replace('required: ["use-key"]', 'required: ["unknown-action"] as never'),
    );
    expect(error.stderr).toContain("required action unknown-action is not declared");
  }),
);
