import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { linkKit } from "../src/sdk/build/links.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { tempFolder } from "./temp-folder.ts";

/** Builds Shelf, whose `add` takes `addInput` and runs for `addTimeout`,
 * and whose state `books` is `books`. */
async function buildShelf({
  addInput = "{ title: Schema.String, at: Schema.optionalKey(Schema.Int) }",
  addTimeout = '"2 minutes"',
  books = "Schema.Array(Schema.String)",
  backendImports = "",
  addTool = '{ title: "Add a book", description: "Adds a book." }',
  // Without the type check, which refuses a contradictory tool first, as
  // what the build itself reads must (a cast, or plain JavaScript).
  typeCheck = true,
} = {}) {
  const root = await tempFolder("effect-declarations");
  const folder = join(root, "shelf");
  const files = {
    "quark.json": JSON.stringify({
      id: "shelf",
      title: "Shelf",
      description: "Keeps books.",
      version: "1.0.0",
      kit: "2026.11.30.05",
      permissions: [{ id: "edit", title: "Edit the shelf" }],
    }),
    "src/service.ts": `import * as Schema from "effect/Schema";
import { defineService } from "@matter/sdk";
export const Shelf = defineService("shelf", {
  books: ${books},
  add: {
    input: ${addInput},
    output: Schema.Number,
    permission: "edit",
    timeout: ${addTimeout},
    tool: ${addTool},
  },
  count: { output: Schema.Number, tool: { title: "Count", description: "Counts.", read: true } },
  clear: { tool: { title: "Clear", description: "Clears.", destructive: true, outside: true } },
  reindex: {},
});`,
    "src/index.ts": `${backendImports}import * as Effect from "effect/Effect";
import { defineQuark, implement, State } from "@matter/sdk/backend";
import { Shelf } from "./service.js";
export default defineQuark({
  services: [Shelf],
  start: Effect.gen(function* () {
    const books = yield* State.memory(Shelf.books, []);
    return [
      implement(Shelf, {
        books,
        add: () => Effect.succeed(1),
        count: () => Effect.succeed(0),
        clear: () => Effect.void,
        reindex: () => Effect.void,
      }),
    ];
  }),
});`,
  };
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, file)), { recursive: true });
    await writeFile(join(folder, file), text);
  }
  await Effect.runPromise(
    linkKit(folder, fileURLToPath(new URL("../node_modules", import.meta.url))),
  );
  return Effect.runPromise(
    buildQuarkPackage({ directory: folder, output: join(root, "built"), typeCheck }),
  );
}

const NO_INPUT = { type: "object", properties: {}, additionalProperties: false };

test("each method is a service member with its input's JSON Schema, and each tool an operation the method serves", async () => {
  const { manifest } = await buildShelf();
  const add = {
    type: "object",
    properties: {
      title: { type: "string" },
      at: { type: "integer", minimum: -9007199254740991, maximum: 9007199254740991 },
    },
    required: ["title"],
    additionalProperties: false,
  };
  expect(manifest.services).toEqual({
    "shelf.shelf": {
      add: { input: add, timeoutMs: 120_000, permission: "edit" },
      count: { input: NO_INPUT },
      clear: { input: NO_INPUT },
      reindex: { input: NO_INPUT },
    },
  });
  expect(manifest.operations).toEqual([
    {
      name: "matter_shelf_add",
      title: "Add a book",
      description: "Adds a book.",
      inputSchema: add,
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
        destructiveHint: false,
      },
      _meta: { "matter/permission": "edit", "matter/timeoutMs": 120_000 },
      effect: "write",
      permission: "edit",
      timeoutMs: 120_000,
      service: "shelf.shelf",
      member: "add",
    },
    expect.objectContaining({
      name: "matter_shelf_count",
      inputSchema: NO_INPUT,
      annotations: { readOnlyHint: true, openWorldHint: false },
      effect: "read",
      member: "count",
    }),
    expect.objectContaining({
      name: "matter_shelf_clear",
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: true },
      effect: "write",
      member: "clear",
    }),
  ]);
});

test("a tool that asks the person on every call is marked so where tools/list lists it", async () => {
  const { manifest } = await buildShelf({
    addTool: '{ title: "Add a book", description: "Adds a book.", asks: true }',
  });
  expect(manifest.operations[0]?._meta).toEqual({
    "matter/permission": "edit",
    "matter/timeoutMs": 120_000,
    "matter/asksThePerson": true,
  });
});

test("a tool whose pictures are for the agent says so on its operation, and no other does", async () => {
  const { manifest } = await buildShelf({
    addTool: '{ title: "Add a book", description: "Adds a book.", picturesFor: "agent" }',
  });
  expect(manifest.operations.map((operation) => operation.picturesFor)).toEqual([
    "agent",
    undefined,
    undefined,
  ]);
});

test.each([
  [
    "a timeout over an hour",
    { addTimeout: '"61 minutes"' },
    /shelf\.shelf\.add's timeout is whole milliseconds up to an hour/,
  ],
  [
    "an input JSON can't carry",
    { addInput: "{ title: Schema.String, at: Schema.Date }" },
    /shelf\.shelf\.add: input\.at is a value of its own kind/,
  ],
  [
    "a tool that only reads and asks the person",
    {
      addTool: '{ title: "Add a book", description: "Adds a book.", read: true, asks: true }',
      typeCheck: false,
    },
    /shelf\.shelf\.add is a tool that only reads and asks the person/,
  ],
  [
    "a tool that only reads and destroys",
    {
      addTool:
        '{ title: "Add a book", description: "Adds a book.", read: true, destructive: true }',
      typeCheck: false,
    },
    /shelf\.shelf\.add is a tool that only reads and destroys/,
  ],
  [
    "a backend importing Effect's RPC, which only the quark's process uses",
    { backendImports: 'import * as Rpc from "effect/rpc/Rpc";\nvoid Rpc;\n' },
    /effect\/rpc\/Rpc isn't one of the Effect modules a quark shares with Matter/,
  ],
  [
    "a state its schema transforms",
    { books: "Schema.Array(Schema.FiniteFromString)" },
    /shelf\.shelf\.books: a state's value crosses as it is, so its schema can't transform it/,
  ],
  [
    "a state JSON can't carry",
    { books: "Schema.Array(Schema.Date)" },
    /shelf\.shelf\.books: a state's value crosses as it is/,
  ],
  [
    "an optional field that may be undefined",
    { addInput: "{ title: Schema.optional(Schema.String) }" },
    /input\.title may be undefined.*Schema\.optionalKey/,
  ],
])("%s fails the build, naming the member", async (_, fixture, message) => {
  await expect(buildShelf(fixture)).rejects.toThrow(message);
});
