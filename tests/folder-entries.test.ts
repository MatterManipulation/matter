import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { matchListing, readFolder } from "../src/server/folder-entries.ts";
import { tempFolder } from "./temp-folder.ts";

/** No bound: a test that isn't about the bound never depends on the machine's speed. */
const UNBOUNDED = { names: Number.POSITIVE_INFINITY, ms: Number.POSITIVE_INFINITY };

/** What `@` finds for `query` under `root`, as main finds it, its Git recorded nowhere. */
const find = (root: string, query: string, options?: Parameters<typeof readFolder>[1]) =>
  Effect.runPromise(
    readFolder(root, { bound: UNBOUNDED, ...options }).pipe(
      Effect.map((listing) => matchListing(listing, query)),
      Effect.provideService(
        ProcessLedger,
        ledgerOf(() => () => {}),
      ),
    ),
  );

async function files(root: string, paths: string[]) {
  for (const path of paths) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), "x");
  }
}

const paths = (found: { entries: { path: string; folder: boolean }[] }) =>
  found.entries.map((entry) => (entry.folder ? `${entry.path}/` : entry.path));

/** A thousand files in 100 folders, far more than the ranking holds at once,
 * beside the one the person is after. */
async function large(root: string) {
  for (let folder = 0; folder < 100; folder++) {
    const at = join(root, "archive", `d${folder}`);
    await mkdir(at, { recursive: true });
    await Promise.all(
      Array.from({ length: 10 }, (_, file) => writeFile(join(at, `n${file}.txt`), "")),
    );
  }
  await files(root, ["bakery/notes/plan for may.md"]);
}

test.each([
  ["a folder", false],
  ["a repository", true],
])("among a thousand files in %s, what is typed is found", async (_, git) => {
  const root = await tempFolder("folder-matches");
  await large(root);
  if (git) execFileSync("git", ["init", "-q"], { cwd: root });
  const found = await find(root, "plan");
  expect(paths(found)[0]).toBe("bakery/notes/plan for may.md");
  expect(found).not.toHaveProperty("tooLarge");
});

test("in a repository it finds what Git keeps or would add, with the folders holding it, never what it ignores", async () => {
  const root = await tempFolder("folder-matches");
  execFileSync("git", ["init", "-q"], { cwd: root });
  await files(root, [".gitignore", "src/ui/Composer.tsx", "README.md", "dist/out.js"]);
  await writeFile(join(root, ".gitignore"), "dist/\n");
  expect(paths(await find(root, "")).sort()).toEqual([
    ".gitignore",
    "README.md",
    "src/",
    "src/ui/",
    "src/ui/Composer.tsx",
  ]);
  expect(paths(await find(root, "comp"))).toEqual(["src/ui/Composer.tsx"]);
  expect(paths(await find(root, "out"))).toEqual([]);
});

test("outside Git it searches the folder's own tree, without hidden names", async () => {
  const root = await tempFolder("folder-matches");
  await files(root, ["notes.md", "deep/er/file.txt", ".secret/key", ".env"]);
  expect(paths(await find(root, "file"))).toEqual(["deep/er/file.txt"]);
  expect(paths(await find(root, "key"))).toEqual([]);
});

test("past its bound a folder is too large to search through: Git's list gives nothing, a walk keeps what it found", async () => {
  const root = await tempFolder("folder-matches");
  await files(root, ["a/one.txt", "b/two.txt", "c/three.txt"]);
  const walked = await find(root, "", { bound: { names: 2, ms: Number.POSITIVE_INFINITY } });
  expect(walked).toMatchObject({ tooLarge: true });
  expect(paths(walked)).toHaveLength(2);
  execFileSync("git", ["init", "-q"], { cwd: root });
  const listed = await find(root, "", { bound: { names: 2, ms: Number.POSITIVE_INFINITY } });
  expect(listed).toMatchObject({ tooLarge: true });
});

test("what it is told to leave out at the top is left out with all under it, and nowhere else", async () => {
  const root = await tempFolder("folder-matches");
  await files(root, ["examples/notes.md", "node_modules/x/notes.md", "mine/examples/notes.md"]);
  const found = await find(root, "notes", { leaveOut: ["examples", "node_modules"] });
  expect(paths(found)).toEqual(["mine/examples/notes.md"]);
});

test("a folder that isn't there is a coded failure for @ to show, never an empty list", async () => {
  const root = join(await tempFolder("folder-matches"), "gone");
  await expect(find(root, "a")).rejects.toMatchObject({ code: "FOLDER_MISSING" });
});
