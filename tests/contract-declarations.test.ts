import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { afterAll, expect, test } from "vitest";
import { readDeclarationBundle } from "../src/sdk/build/declaration-process.ts";

const folders: string[] = [];
afterAll(() => Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true }))));

const sdk = (path: string) => JSON.stringify(resolve("src/sdk", path));

/** What the build reads of a quark whose backend is `source`, given the
 * contract `counter` it declares (`v1`'s `count` holds `count`, its `add`
 * takes `by` of the type `by`). */
async function declarations(
  quarkId: string,
  source: string,
  by = "Schema.Int",
  count = "Schema.Struct({ n: Schema.Int })",
) {
  const folder = await mkdtemp(join(tmpdir(), "matter-contracts-"));
  folders.push(folder);
  await writeFile(
    join(folder, "contract.ts"),
    `import * as Schema from "effect/Schema";
import { publicInterface } from ${sdk("public-interface.ts")};
export const Counter = publicInterface({ provider: "provider", name: "counter" }, {
  v1: { count: ${count}, add: { input: { by: ${by} }, output: Schema.Int } },
  v2: { add: { input: { by: Schema.Int, note: Schema.String }, output: Schema.Int } },
});`,
  );
  await writeFile(join(folder, "index.ts"), source);
  const bundle = join(folder, "backend.mjs");
  await build({
    entryPoints: [join(folder, "index.ts")],
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["effect", "effect/*"],
  });
  return (await readDeclarationBundle(bundle, bundle, quarkId)).declarations;
}

const provider = `import * as Effect from "effect/Effect";
import { defineQuark, implement } from ${sdk("backend/quark.ts")};
import { State } from ${sdk("backend/services.ts")};
import { Counter } from "./contract.ts";
export default defineQuark({
  services: [Counter.v1, Counter.v2],
  start: Effect.gen(function* () {
    const count = yield* State.memory(Counter.v1.count, { n: 0 });
    return [
      implement(Counter.v1, { count, add: () => Effect.succeed(0) }),
      implement(Counter.v2, { add: () => Effect.succeed(0) }),
    ];
  }),
});`;

const consumer = `import * as Effect from "effect/Effect";
import { defineQuark } from ${sdk("backend/quark.ts")};
import { Counter } from "./contract.ts";
export default defineQuark({ services: [], uses: [Counter.v1], start: Effect.succeed([]) });`;

test("a provider exports each version it serves, and a consumer was built against the same fingerprints", async () => {
  const served = await declarations("provider", provider);
  expect(Object.keys(served.services ?? {}).sort()).toEqual([
    "provider.counter@1",
    "provider.counter@2",
  ]);
  const versions = served.exports?.["provider.counter"];
  expect(Object.keys(versions ?? {}).sort()).toEqual(["1", "2"]);
  expect(Object.keys(versions?.["1"] ?? {}).sort()).toEqual(["add", "count"]);
  // A version's member is a shape of its own: v2's add takes more.
  expect(versions?.["1"]?.add).not.toBe(versions?.["2"]?.add);

  const using = await declarations("consumer", consumer);
  expect(using.optionalDependencies).toEqual({
    provider: { "provider.counter": { version: 1, members: versions?.["1"] } },
  });
  expect("bindings" in using).toBe(false);
});

test("a member whose shape changes changes its fingerprint alone", async () => {
  const before = (await declarations("consumer", consumer)).optionalDependencies?.provider?.[
    "provider.counter"
  ]?.members;
  const after = (await declarations("consumer", consumer, "Schema.String")).optionalDependencies
    ?.provider?.["provider.counter"]?.members;
  expect(after?.add).not.toBe(before?.add);
  expect(after?.count).toBe(before?.count);
});

test("a quark serves no contract that names another provider", async () => {
  await expect(declarations("impostor", provider)).rejects.toThrow("provider's");
});

test("the order a shape's fields are written in never changes its fingerprint", async () => {
  const members = async (count: string) =>
    (await declarations("consumer", consumer, "Schema.Int", count)).optionalDependencies
      ?.provider?.["provider.counter"]?.members?.count;
  expect(await members("Schema.Struct({ n: Schema.Int, m: Schema.String })")).toBe(
    await members("Schema.Struct({ m: Schema.String, n: Schema.Int })"),
  );
  expect(await members("Schema.Struct({ n: Schema.Int, m: Schema.String })")).not.toBe(
    await members("Schema.Struct({ n: Schema.Int, m: Schema.optionalKey(Schema.String) })"),
  );
});

test("a command that runs a method of a served contract's version routes to that version", async () => {
  const served = await declarations(
    "provider",
    provider
      .replace(
        `import { Counter } from "./contract.ts";`,
        `import { Counter } from "./contract.ts";
import { defineCommands } from ${sdk("quark-commands.ts")};
const commands = defineCommands({ again: { title: "Add again", keys: [], run: Counter.v2.add } });`,
      )
      .replace(
        "services: [Counter.v1, Counter.v2],",
        "services: [Counter.v1, Counter.v2], commands,",
      ),
  );
  expect(served.commands).toEqual([
    {
      key: "again",
      title: "Add again",
      keys: [],
      action: { run: { service: "provider.counter@2", member: "add" } },
    },
  ]);
});
