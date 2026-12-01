import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import {
  carriedVersionConflict,
  type InstalledPackages,
  requiredRecords,
} from "../src/sdk/build/dependency-policy.ts";
import { linkKit } from "../src/sdk/build/links.ts";
import { buildQuarkPackage, nativeDependencies } from "../src/sdk/build/quark-build.ts";
import { tempFolder } from "./temp-folder.ts";

/** A quark folder with `own` dependencies and npm's record of `installed`,
 * each package written where npm puts it, one holding an addon if marked. */
async function folder(
  own: string[],
  installed: Record<
    string,
    { dependencies?: string[]; optional?: string[]; addon?: true; version?: string }
  >,
) {
  const directory = await tempFolder("native-dependencies");
  const record = (deps: string[] = []) => Object.fromEntries(deps.map((name) => [name, "1.0.0"]));
  await writeFile(join(directory, "package.json"), JSON.stringify({ dependencies: record(own) }));
  const packages: Record<string, unknown> = { "": { dependencies: record(own) } };
  for (const [name, { dependencies, optional, addon, version = "1.0.0" }] of Object.entries(
    installed,
  )) {
    const place = `node_modules/${name}`;
    packages[place] = {
      version,
      dependencies: record(dependencies),
      optionalDependencies: record(optional),
    };
    await mkdir(join(directory, place), { recursive: true });
    await writeFile(
      join(directory, place, "package.json"),
      JSON.stringify({ name, version, dependencies: record(dependencies) }),
    );
    if (addon) await writeFile(join(directory, place, `${name}.node`), "");
  }
  await writeFile(
    join(directory, "node_modules", ".package-lock.json"),
    JSON.stringify({ lockfileVersion: 3, packages }),
  );
  return directory;
}

const graphs: {
  own: string[];
  entries: InstalledPackages["packages"];
  marked: string[];
  expected: string[];
}[] = [
  {
    own: ["x", "y", "plain"],
    entries: {
      "node_modules/x": { dependencies: { a: "1" } },
      "node_modules/y": { dependencies: { b: "1" } },
      "node_modules/a": { dependencies: { b: "1", n: "1" } },
      "node_modules/b": { dependencies: { a: "1" } },
      "node_modules/n": {},
      "node_modules/plain": {},
    },
    marked: ["node_modules/n"],
    expected: ["x", "y"],
  },
  {
    own: ["pdf", "hub"],
    entries: {
      "node_modules/pdf": { optionalDependencies: { canvas: "1" } },
      "node_modules/canvas": {},
      "node_modules/hub": {},
    },
    marked: ["node_modules/canvas", "node_modules/hub"],
    expected: ["hub"],
  },
  {
    own: ["peer", "optional"],
    entries: {
      "node_modules/peer": { peerDependencies: { n: "1" } },
      "node_modules/optional": {
        peerDependencies: { n: "1" },
        peerDependenciesMeta: { n: { optional: true } },
      },
      "node_modules/n": {},
    },
    marked: ["node_modules/n"],
    expected: ["peer"],
  },
];

test.each(graphs)(
  "required dependency reachability: $expected",
  ({ own, entries, marked, expected }) => {
    expect(
      own.filter((name) =>
        [...requiredRecords(entries, `node_modules/${name}`)].some((record) =>
          marked.includes(record),
        ),
      ),
    ).toEqual(expected);
  },
);

test("filesystem discovery finds the root that reaches an addon", async () => {
  const directory = await folder(["parent", "plain"], {
    parent: { dependencies: ["addon"] },
    addon: { addon: true },
    plain: {},
  });
  expect(await Effect.runPromise(nativeDependencies(directory))).toEqual(["parent"]);
});

test.each(["1.0.0", "2.0.0"])(
  "carried version policy distinguishes bundled version %s",
  (version) => {
    const entries = {
      "node_modules/word": { version: "1.0.0" },
      "node_modules/helper": { dependencies: { word: "*" } },
      "node_modules/helper/node_modules/word": { version },
    };
    const refusal = carriedVersionConflict(entries, ["helper"], ["word"]);
    if (version === "1.0.0") expect(refusal).toBeUndefined();
    else
      expect(refusal).toMatchObject({
        code: "QUARK_CARRIED_VERSION_CONFLICT",
        // A person's line is plain; the packages and versions are the agent's.
        message: "The quark needs conflicting versions of a package.",
        agentGuidance: expect.stringMatching(/helper.*word.*1\.0\.0.*helper.*2\.0\.0/s),
      });
    expect(carriedVersionConflict(entries, [], ["word", "helper"])).toBeUndefined();
  },
);

test("a quark's own code that loads a compiled addon is refused with a code, before its declarations are read", async () => {
  const root = await tempFolder("addon-bundled");
  const directory = join(root, "source");
  await mkdir(join(directory, "src"), { recursive: true });
  await Effect.runPromise(linkKit(directory, resolve("node_modules")));
  await writeFile(
    join(directory, "quark.json"),
    JSON.stringify({
      id: "addon",
      title: "Addon",
      description: "Loads one.",
      version: "1.0.0",
      kit: "2026.11.30.05",
    }),
  );
  await writeFile(join(directory, "src/addon.node"), "");
  await writeFile(join(directory, "src/addon.d.ts"), "export {};");
  await writeFile(
    join(directory, "src/index.ts"),
    `import { createRequire } from "node:module";
import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
createRequire(import.meta.url);
require("./addon.node");
export default defineQuark({ services: [], start: Effect.succeed([]) });`,
  );
  await expect(
    Effect.runPromise(buildQuarkPackage({ directory, output: join(root, "package") })),
  ).rejects.toMatchObject({ code: "QUARK_ADDON_BUNDLED" });
});
