import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { homeOf, readyFor, snapshotOf } from "../src/sdk/build/snapshot-path.ts";
import { tempFolder } from "./temp-folder.ts";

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
