import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { within } from "../src/installer/within.ts";
import { tempFolder } from "./temp-folder.ts";

test("a ..foo folder stays inside a protected source root; an ancestor or sibling does not", async () => {
  const root = await tempFolder("folder-boundary");
  const protectedRoot = join(root, "protected");
  const children = [join(protectedRoot, "quark"), join(protectedRoot, "..foo")];
  const sibling = join(root, "protected-other");
  for (const path of [...children, sibling]) await mkdir(path, { recursive: true });
  expect(
    await Effect.runPromise(
      Effect.forEach([protectedRoot, ...children, dirname(protectedRoot), sibling], (path) =>
        within(protectedRoot, path),
      ),
    ),
  ).toEqual([true, true, true, false, false]);
});
