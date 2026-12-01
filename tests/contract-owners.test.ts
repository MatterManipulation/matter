import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { test } from "vitest";
import { CONTRACT_OWNER } from "../src/sdk/build/contract-identity.ts";
import { checkUsedContractOwners } from "../src/sdk/build/contract-owners.ts";
import { linkKit } from "../src/sdk/build/links.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { defineService } from "../src/sdk/service.ts";
import { runQuark } from "../src/testing/index.ts";
import { tempFolder } from "./temp-folder.ts";

const COUNTER = `import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";
`;
const counter = `publicInterface({ provider: "board", name: "counter" }, { v1: { read: { output: Schema.Int } } })`;

/** A consumer of `counter` from `imported`, with Board's and Relay's contracts
 * placed beside it, each module as `contracts` gives it, and any other files. */
async function consumer(
  imported: string,
  contracts: Record<string, string>,
  others: Record<string, string> = {},
) {
  const folder = join(await tempFolder("contract-owners"), "tally");
  const files: Record<string, string> = {
    "quark.json": JSON.stringify({
      id: "tally",
      title: "Tally",
      description: "Counts.",
      version: "1.0.0",
      kit: "2026.11.30.05",
    }),
    "src/index.ts": `import { defineQuark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
${imported}
export default defineQuark({ services: [], uses: [counter.v1], start: Effect.succeed([]) });`,
    ...contracts,
    ...others,
  };
  for (const quark of ["board", "relay"])
    files[`node_modules/@matter/${quark}/package.json`] = JSON.stringify({
      name: `@matter/${quark}`,
      type: "module",
      [CONTRACT_OWNER]: quark,
    });
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, file)), { recursive: true });
    await writeFile(join(folder, file), text);
  }
  await Effect.runPromise(linkKit(folder, resolve("node_modules")));
  const build = () =>
    Effect.runPromise(
      buildQuarkPackage({ directory: folder, output: join(folder, "..", "built") }),
    );
  return Object.assign(build, { folder });
}

/** Tally with a window whose ui/index.tsx starts with `imported` and shows
 * `shown`, beside Board's contract, which holds a schema too, and any files. */
function windowed(imported: string, files: Record<string, string> = {}) {
  return consumer(
    'import { counter } from "@matter/board/counter.ts";',
    {
      "node_modules/@matter/board/counter.ts": `${COUNTER}export const counter = ${counter};
export const countSchema = Schema.Finite;`,
    },
    {
      "quark.json": JSON.stringify({
        id: "tally",
        title: "Tally",
        description: "Counts.",
        version: "1.0.0",
        kit: "2026.11.30.05",
        window: { width: 400, height: 300 },
      }),
      "ui/index.tsx": `${imported}
import { defineUi } from "@matter/sdk/window";
import "./styles.css";
import { views } from "./views.js";
export default defineUi({ views, components: { main: () => <p>{String(shown)}</p> } });
`,
      "ui/views.ts": `import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
export const views = defineViews({ main: { title: "Tally", params: Schema.Struct({}) } });
`,
      "ui/styles.css": ".tally { color: var(--matter-text); }",
      ...files,
    },
  );
}

const refused = { code: "WINDOW_IMPORTS_CONTRACT" };

test("a window that imports a value from another quark's contract fails the build, and one that imports only its types passes", async () => {
  const valued = await windowed(
    'import { countSchema } from "@matter/board/counter.ts";\nconst shown = countSchema;',
  );
  await expect(valued()).rejects.toMatchObject({
    ...refused,
    agentGuidance: expect.stringContaining("ui/index.tsx"),
  });

  const typed = await windowed(
    'import type { counter } from "@matter/board/counter.ts";\nconst shown: typeof counter | undefined = undefined;',
  );
  await expect(typed()).resolves.toMatchObject({ manifest: { id: "tally" } });
});

test("a window's imports are followed through the quark's package.json import aliases", async () => {
  const aliased = await windowed(
    'import { countSchema } from "#bridge";\nconst shown = countSchema;',
    {
      "package.json": JSON.stringify({
        name: "tally",
        type: "module",
        imports: { "#bridge": "./ui/bridge.ts" },
      }),
      "ui/bridge.ts": 'export { countSchema } from "@matter/board/counter.ts";',
    },
  );
  await expect(aliased()).rejects.toMatchObject(refused);
});

test("a window's import is another quark's contract by the file it reaches, however it is written", async () => {
  const aliased = await windowed(
    'import { countSchema } from "#counter";\nconst shown = countSchema;',
    {
      "package.json": JSON.stringify({
        name: "tally",
        type: "module",
        imports: { "#counter": "@matter/board/counter.ts" },
      }),
    },
  );
  await expect(aliased()).rejects.toMatchObject({
    ...refused,
    agentGuidance: expect.stringContaining("ui/index.tsx"),
  });
  const byPath = await windowed(
    'import { countSchema } from "../node_modules/@matter/board/counter.ts";\nconst shown = countSchema;',
  );
  await expect(byPath()).rejects.toMatchObject(refused);
});

test("a window is read for production: an import only production takes fails, one only development takes passes", async () => {
  const production = await windowed(
    'const shown = process.env.NODE_ENV === "production" ? import("@matter/board/counter.ts") : undefined;',
  );
  await expect(production()).rejects.toMatchObject(refused);

  const development = await windowed(
    'const shown = process.env.NODE_ENV !== "production" ? import("@matter/board/counter.ts") : undefined;',
  );
  await expect(development()).resolves.toMatchObject({ manifest: { id: "tally" } });
});

it.live.each([
  ['import { counter } from "@matter/relay/counter.ts";', `export const counter = ${counter};`],
  ['import counter from "@matter/relay/counter.ts";', `export default ${counter};`],
  [
    'import { v1 } from "@matter/relay/counter.ts"; const counter = { v1 };',
    `export const { v1 } = ${counter};`,
  ],
  [
    'import { counter } from "@matter/relay/counter.ts";',
    'export { counter } from "@matter/board/counter.ts";',
  ],
] as const)("a used version must name its package's owner: %s, %s", ([imported, exported]) =>
  Effect.gen(function* () {
    const build = yield* Effect.promise(() =>
      consumer(imported, {
        "node_modules/@matter/relay/counter.ts": `${COUNTER}${exported}`,
        "node_modules/@matter/board/counter.ts": `${COUNTER}export const counter = ${counter};`,
      }),
    );
    const error = yield* Effect.promise(() =>
      build().then(
        () => undefined,
        (error) => error,
      ),
    );
    expect(error).toMatchObject({
      code: "CONTRACT_OWNER_MISMATCH",
      agentGuidance: expect.any(String),
      detail: { provider: "board", owner: "relay" },
    });
  }),
);

/** What the build of `consumer`'s quark failed with, or nothing. */
const failure = (build: () => Promise<unknown>) =>
  Effect.promise(() =>
    build().then(
      () => undefined,
      (error) => error,
    ),
  );

it.live(
  "a used version pasted into the quark's own source, from no contract package, doesn't build",
  () =>
    Effect.gen(function* () {
      const build = yield* Effect.promise(() =>
        consumer(
          `import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";
const counter = ${counter};`,
          {},
        ),
      );
      expect(yield* failure(build)).toMatchObject({
        code: "CONTRACT_NOT_IMPORTED",
        detail: { provider: "board" },
      });
    }),
);

it.live(
  "a contract package that exports a version naming another quark doesn't build its consumer",
  () =>
    Effect.gen(function* () {
      const build = yield* Effect.promise(() =>
        consumer(
          'import { counter } from "@matter/board/counter.ts"; import { counter as copy } from "@matter/relay/counter.ts"; void copy;',
          {
            "node_modules/@matter/board/counter.ts": `${COUNTER}export const counter = ${counter};`,
            "node_modules/@matter/relay/counter.ts": `${COUNTER}export const counter = ${counter};`,
          },
        ),
      );
      expect(yield* failure(build)).toMatchObject({
        code: "CONTRACT_OWNER_MISMATCH",
        detail: { provider: "board", owner: "relay" },
      });
    }),
);

it.live("an honest contract builds and its consumer reaches its provider", () =>
  Effect.gen(function* () {
    const build = yield* Effect.promise(() =>
      consumer(
        'import { counter } from "@matter/board/counter.ts";',
        { "node_modules/@matter/board/counter.ts": `${COUNTER}export const counter = ${counter};` },
        {
          "src/index.ts": `import { defineQuark, implement } from "@matter/sdk/backend";
import { defineService } from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { counter } from "@matter/board/counter.ts";
const Probe = defineService("probe", { read: { output: Schema.Int } });
export default defineQuark({ services: [Probe], uses: [counter.v1], start: Effect.gen(function* () {
  const client = yield* counter.v1;
  return [implement(Probe, { read: () => client.read() })];
}) });`,
        },
      ),
    );
    const provider = join(build.folder, "..", "board");
    yield* Effect.promise(async () => {
      await mkdir(join(provider, "src"), { recursive: true });
      await writeFile(
        join(provider, "quark.json"),
        JSON.stringify({
          id: "board",
          title: "Board",
          description: "Counts.",
          version: "1.0.0",
          kit: "2026.11.30.05",
        }),
      );
      await writeFile(
        join(provider, "src/index.ts"),
        `${COUNTER}
import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
const counter = ${counter};
export default defineQuark({ services: [counter.v1], start: Effect.succeed([implement(counter.v1, { read: () => Effect.succeed(37) })]) });`,
      );
    });
    yield* linkKit(provider, resolve("node_modules"));
    const built = yield* Effect.promise(build);
    expect(built.manifest.optionalDependencies).toHaveProperty("board");
    const quark = yield* runQuark({
      folder: join(build.folder, "..", "built"),
      providers: [provider],
    });
    const Probe = defineService("probe", { read: { output: Schema.Int } });
    expect(yield* quark.call(Probe.read)).toBe(37);
  }),
);

test("a contract module's other exports, null among them, are no contract and build", () => {
  const counterV1 = { v1: {} };
  expect(() =>
    checkUsedContractOwners({ uses: [] } as never, [
      { owner: "board", exports: { optional: null, count: 3, make: () => counterV1 } },
    ]),
  ).not.toThrow();
});
