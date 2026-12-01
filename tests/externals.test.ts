import { mkdir, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { expect, test } from "vitest";
import { tempFolder } from "./temp-folder.ts";

// Exercise Node's resolution; Vite's module runner has no import.meta.resolve.
const require = createRequire(import.meta.url);
const {
  externals,
}: typeof import("../src/quark-host/externals.ts") = require("../src/quark-host/externals.ts");
const {
  loadQuark,
}: typeof import("../src/quark-host/quark-loader.ts") = require("../src/quark-host/quark-loader.ts");

/** A package `name` in `folder`'s node_modules, with these files. */
async function installed(folder: string, name: string, files: readonly string[]) {
  const at = join(folder, "node_modules", name);
  await mkdir(at, { recursive: true });
  await writeFile(join(at, "package.json"), JSON.stringify({ name, main: "index.js" }));
  for (const file of files) await writeFile(join(at, file), "");
  return realpath(at);
}

test("a package the quark carries is its own, one Matter's kit has too", async () => {
  const quark = join(await tempFolder("externals"), "quark");
  const own = await installed(quark, "zod", ["index.js"]);
  const scoped = await installed(quark, "@words/greeting", ["index.js", "extra.js"]);
  const resolve = externals(quark, undefined);
  expect(resolve("zod")).toBe(join(own, "index.js"));
  expect(resolve("@words/greeting/extra")).toBe(join(scoped, "extra.js"));
});

test("what the quark's copy lacks fails, never reaching a stray copy further up", async () => {
  const root = await tempFolder("externals");
  // A copy in a parent folder, as one in the person's home.
  await installed(root, "word", ["index.js", "extra.js"]);
  const quark = join(root, "quark");
  const own = await installed(quark, "word", ["index.js"]);
  const resolve = externals(quark, undefined);
  expect(resolve("word")).toBe(join(own, "index.js"));
  expect(() => resolve("word/extra")).toThrow("word/extra");
});

test("Node owns builtins and module-relative paths beside carried packages", async () => {
  const quark = join(await tempFolder("externals"), "quark");
  const own = await installed(quark, "events", ["index.js"]);
  const resolve = externals(quark, undefined);
  expect(resolve("events")).toBeUndefined();
  expect(resolve("node:events")).toBeUndefined();
  expect(resolve("events/")).toBe(join(own, "index.js"));
  expect(resolve("./local.cjs")).toBeUndefined();
  expect(resolve(join(quark, "local.cjs"))).toBeUndefined();
  expect(resolve(pathToFileURL(join(quark, "local.cjs")).href)).toBeUndefined();
  expect(resolve("#local")).toBeUndefined();
});

test("one the quark doesn't carry comes from the folder Matter names, else from Matter", async () => {
  const root = await tempFolder("externals");
  const folder = join(root, "repository");
  const there = await installed(folder, "word", ["index.js"]);
  const quark = join(root, "quark");
  await mkdir(quark);
  expect(externals(quark, folder)("word")).toBe(join(there, "index.js"));
  for (const from of [folder, undefined]) {
    expect(externals(quark, from)("react")).toEqual(
      expect.stringContaining(`${dirname(require.resolve("react/package.json"))}${sep}`),
    );
  }
  expect(() => externals(quark, undefined)("word")).toThrow(
    expect.objectContaining({ code: "ERR_MODULE_NOT_FOUND" }),
  );
});

test.each([false, true])(
  "ESM backends use import conditions, including import-only packages: %s",
  async (onlyImport) => {
    const quark = await tempFolder("esm-external");
    const own = await installed(quark, "word", ["import.mjs", "require.cjs"]);
    await writeFile(
      join(own, "package.json"),
      JSON.stringify({
        name: "word",
        exports: {
          ".": { import: "./import.mjs", ...(!onlyImport ? { require: "./require.cjs" } : {}) },
        },
      }),
    );
    await writeFile(join(own, "import.mjs"), 'export default "import";');
    await writeFile(join(own, "require.cjs"), 'module.exports = "require";');
    const entry = join(quark, "backend.mjs");
    await writeFile(
      entry,
      'import value from "word"; const dynamic = await import("word"); export default {[Symbol.for("matter.quark")]: true, start(){return {value, dynamic:dynamic.default};}};',
    );
    const scope = Effect.runSync(Scope.make());
    const loaded = await Effect.runPromise(loadQuark(entry, quark).pipe(Scope.provide(scope)));
    try {
      expect(
        await Reflect.apply(
          (loaded.definition as unknown as { start: () => unknown }).start,
          undefined,
          [],
        ),
      ).toEqual({
        value: "import",
        dynamic: "import",
      });
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  },
);

test("an ESM backend falls through a missing source package to Matter's kit", async () => {
  const root = await tempFolder("esm-kit-external");
  const quark = join(root, "quark"),
    source = join(root, "source");
  await mkdir(quark);
  await mkdir(source);
  const entry = join(quark, "backend.mjs");
  await writeFile(
    entry,
    'import {version} from "react"; export default {[Symbol.for("matter.quark")]: true, start(){return typeof version;}};',
  );
  const scope = Effect.runSync(Scope.make());
  const loaded = await Effect.runPromise(
    loadQuark(entry, quark, source).pipe(Scope.provide(scope)),
  );
  try {
    expect(
      await Reflect.apply(
        (loaded.definition as unknown as { start: () => unknown }).start,
        undefined,
        [],
      ),
    ).toBe("string");
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});
