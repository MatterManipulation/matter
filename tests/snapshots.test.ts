import { mkdir, readdir, readFile, rename, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { collectSnapshots, removeSnapshot, selectSnapshot } from "../src/installer/snapshots.ts";
import { homeOf, readyFor, snapshotOf } from "../src/sdk/build/snapshot-path.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { codedResult, jsonContent } from "../src/sdk/mcp-results.ts";
import { tempFolder } from "./temp-folder.ts";

async function snapshot(root: string, order: number) {
  const directory = join(root, String(order).repeat(64));
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "ready"), readyFor("kit"));
  await utimes(join(directory, "ready"), order, order);
  await writeFile(join(directory, "held.txt"), String(order));
  return directory;
}

/** A collection as Matter's start runs it, ended when `signal` aborts. */
const collected = (root: string, selected: string, signal?: AbortSignal) =>
  Effect.runPromise(collectSnapshots(root, selected), signal ? { signal } : {});
const selected = (directory: string) => Effect.runPromise(selectSnapshot(directory));

const names = (paths: string[]) => paths.map((path) => path.split(/[\\/]/).at(-1)).sort();

test("startup keeps the selected snapshot and the one selected before it, and deletes the rest", async () => {
  const root = await tempFolder("snapshots");
  await snapshot(root, 1);
  await snapshot(root, 2);
  const previous = await snapshot(root, 3);
  const selected = await snapshot(root, 4);
  const unfinished = join(root, "5".repeat(64));
  await mkdir(unfinished);
  const abandoned = join(root, ".staging-crashed");
  // More entries than are removed at once, in folders within folders.
  const deep = join(abandoned, "node_modules", "a", "lib");
  await mkdir(deep, { recursive: true });
  for (let index = 0; index < 40; index++) await writeFile(join(deep, `${index}.js`), "partial");
  await writeFile(join(abandoned, "partial"), "partial extraction");
  await collected(root, selected);
  expect((await readdir(root)).sort()).toEqual(names([previous, selected]));
  expect(await readFile(join(previous, "held.txt"), "utf8")).toBe("3");
});

test("a collection stopped as Matter quits deletes no more, and the next one deletes the rest", async () => {
  const root = await tempFolder("stopped-collection");
  const older = await snapshot(root, 1);
  const previous = await snapshot(root, 2);
  const selected = await snapshot(root, 3);
  const stop = new AbortController();
  stop.abort(new Error("Matter is quitting"));
  // Interrupted, which is no failure of the collection's.
  await expect(collected(root, selected, stop.signal)).rejects.not.toMatchObject({
    code: "SNAPSHOT_COLLECTION_FAILED",
  });
  expect((await readdir(root)).sort()).toEqual(names([older, previous, selected]));
  await collected(root, selected);
  expect((await readdir(root)).sort()).toEqual(names([previous, selected]));
});

test("the one kept beside the selected is the one selected last before it, an older one taken up again included", async () => {
  const root = await tempFolder("selected-again");
  const a = await snapshot(root, 1);
  const b = await snapshot(root, 2);
  // A, then B, then A again, as a Matter rolled back or quarks changed back
  // select them, then a start into C: A was selected last before C.
  await selected(a);
  await selected(b);
  await selected(a);
  const c = await snapshot(root, 3);
  await selected(c);
  await collected(root, c);
  expect((await readdir(root)).sort()).toEqual(names([a, c]));
});

test("what the disk refuses is DISK_FAILED, with plain words and the disk's diagnosis kept", async () => {
  const root = await tempFolder("no-snapshots");
  // A snapshot that is a file: its ready file can't be removed from inside it.
  const file = join(root, "a-file");
  await writeFile(file, "not a folder");
  const refused = await Effect.runPromise(removeSnapshot(file)).catch((error: unknown) => error);
  const threw = (refused as { cause?: NodeJS.ErrnoException }).cause;
  expect(threw?.code).toBe("ENOTDIR");
  // The person reads plain words; the agent and log keep the disk's diagnosis.
  expect(problemOf(refused)).toEqual({
    code: "DISK_FAILED",
    message: "Matter couldn't finish changing its files.",
    agentGuidance: threw?.message,
  });
  expect(codedResult(refused)).toEqual(
    jsonContent({
      ok: false,
      code: "DISK_FAILED",
      message: "Matter couldn't finish changing its files.",
      guidance: threw?.message,
    }),
  );
  // Collection failures keep the disk diagnosis for the agent too.
  const kit = join(root, "kit");
  await mkdir(join(root, "elsewhere"));
  await symlink(join(root, "elsewhere"), kit, "junction");
  await expect(collected(kit, join(kit, "1".repeat(64)))).rejects.toMatchObject({
    code: "SNAPSHOT_COLLECTION_FAILED",
    message: "Matter couldn't remove its unused quark files.",
    guidance: "Restart Matter.",
    agentGuidance: `Restart Matter; if it still fails, read its log.\nMatter couldn't collect ${kit}: ${kit} links elsewhere; choose a Matter home of its own`,
  });
});

test("only what Matter marked is its snapshot, wherever the home moves and whatever a folder is called", async () => {
  const root = await tempFolder("snapshots");
  const home = join(root, "home");
  const kit = join(home, "kit", "abc");
  await mkdir(join(kit, "node_modules", "react"), { recursive: true });
  // Unfinished: nothing has said it is complete.
  await writeFile(join(kit, "ready"), "");
  expect(await Effect.runPromise(snapshotOf(join(kit, "node_modules", "react")))).toBeUndefined();
  await writeFile(join(kit, "ready"), readyFor("kit"));
  expect(await Effect.runPromise(snapshotOf(join(kit, "node_modules", "react")))).toBe(kit);
  expect(await Effect.runPromise(homeOf(join(kit, "node_modules")))).toBe(home);

  const moved = join(root, "moved");
  await rename(home, moved);
  expect(await Effect.runPromise(homeOf(join(moved, "kit", "abc", "node_modules")))).toBe(moved);

  // A repository of the person's own, in a folder named as Matter's are.
  const own = join(root, "development", "board");
  await mkdir(join(own, "node_modules", "react"), { recursive: true });
  expect(await Effect.runPromise(snapshotOf(join(own, "node_modules", "react")))).toBeUndefined();
  expect(await Effect.runPromise(homeOf(join(own, "node_modules")))).toBeUndefined();
});
