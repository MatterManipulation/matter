import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { linkKit } from "../src/sdk/build/links.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { tempFolder } from "./temp-folder.ts";

/** A quark linked to this checkout's kit, with `files` written in its folder. */
async function quark(files: Record<string, string>, window = false) {
  const root = await tempFolder("shared-private-word");
  const directory = join(root, "source");
  await mkdir(directory, { recursive: true });
  await Effect.runPromise(linkKit(directory, resolve("node_modules")));
  const all = {
    "quark.json": JSON.stringify({
      id: "private-word-probe",
      title: "package probe",
      description: "Keeps private dependencies.",
      version: "1.0.0",
      kit: "2026.11.30.05",
      ...(window ? { window: { width: 400, height: 300 } } : {}),
    }),
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    await mkdir(join(directory, file, ".."), { recursive: true });
    await writeFile(join(directory, file), text);
  }
  return { directory, output: join(root, "package") };
}

/** A package installed in the quark's node_modules, CommonJS as many are. */
const dependency = (name: string, source: string, version = "1.0.0") => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({ name, version, main: "index.js" }),
  [`node_modules/${name}/index.js`]: source,
  [`node_modules/${name}/index.d.ts`]: "export declare const marker: string;",
});

test("a dependency keeps its nested ordinary package in the bundle", async () => {
  const nested = await quark({
    ...dependency("checks", 'exports.marker = require("private-word").marker;'),
    "node_modules/checks/node_modules/private-word/package.json": JSON.stringify({
      name: "private-word",
      version: "3.0.0",
      main: "index.js",
    }),
    "node_modules/checks/node_modules/private-word/index.js":
      'exports.marker = "nested private-word";',
    "src/index.ts": `import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { marker } from "checks";
export default defineQuark({ services: [], start: Effect.sync(() => { void marker; return []; }) });`,
  });
  await Effect.runPromise(buildQuarkPackage(nested));
  expect(await readFile(join(nested.output, "matter/backend.mjs"), "utf8")).toContain(
    "nested private-word",
  );
});

test("a quark bundles its own Zod as an ordinary dependency", async () => {
  const own = await quark({
    ...dependency("zod", 'exports.marker = "private Zod 3";', "3.25.0"),
    "src/index.ts": `import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { marker } from "zod";
export default defineQuark({ services: [], start: Effect.sync(() => { void marker; return []; }) });`,
  });
  await Effect.runPromise(buildQuarkPackage(own));
  expect(await readFile(join(own.output, "matter/backend.mjs"), "utf8")).toContain("private Zod 3");
});
