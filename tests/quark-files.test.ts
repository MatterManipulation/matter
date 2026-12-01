import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test } from "vitest";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";

/** The testing probe listing `files`, and a package folder to build it into. */
async function withFiles(files: string[]) {
  // Under the checkout, so its packages resolve as a fixture's do.
  const root = resolve("artifacts", `quark-files-${randomUUID()}`);
  onTestFinished(() =>
    Effect.runPromise(
      removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    ),
  );
  const folder = join(root, "probe");
  await cp(resolve("tests/fixtures/testing-probe"), folder, { recursive: true });
  const manifest = JSON.parse(await readFile(join(folder, "quark.json"), "utf8"));
  await writeFile(join(folder, "quark.json"), JSON.stringify({ ...manifest, files }));
  await mkdir(join(folder, "assets", "more"), { recursive: true });
  await writeFile(join(folder, "assets", "logo.txt"), "the logo");
  await writeFile(join(folder, "assets", "more", "logo.txt"), "another logo");
  const output = join(root, "package");
  return {
    output,
    build: () => Effect.runPromise(buildQuarkPackage({ directory: folder, output })),
  };
}

test("a file a quark lists travels in its package, under its own name", async () => {
  const { output, build } = await withFiles(["assets/logo.txt"]);
  await build();
  expect(await readFile(join(output, "matter", "files", "logo.txt"), "utf8")).toBe("the logo");
});

test.each([
  [["assets/missing.txt"], /missing\.txt/],
  [["assets/logo.txt", "assets/more/logo.txt"], /two files called logo\.txt/],
  [["../outside.txt"], /inside the quark's folder/],
])("a quark's files that can't travel fail its build, saying which: %j", async (files, why) => {
  await expect((await withFiles(files)).build()).rejects.toThrow(why);
});
