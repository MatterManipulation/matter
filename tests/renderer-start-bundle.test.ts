import { resolve } from "node:path";
import { build } from "esbuild";
import { expect, test } from "vitest";

test("the page's first chunk holds none of Effect, so a failed start needs only the bootstrap", async () => {
  const { metafile } = await build({
    entryPoints: [resolve("src/renderer/startup.ts")],
    bundle: true,
    write: false,
    format: "esm",
    metafile: true,
    logLevel: "silent",
  });
  const packages = Object.keys(metafile.inputs)
    .filter((input) => input.includes("node_modules/"))
    .map((input) => input.replace(/^.*node_modules\/((?:@[^/]+\/)?[^/]+)\/.*$/, "$1"));
  expect([...new Set(packages)]).toEqual([]);
});
