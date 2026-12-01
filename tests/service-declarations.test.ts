import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import * as Effect from "effect/Effect";
import * as JsonSchema from "effect/JsonSchema";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { build } from "esbuild";
import { onTestFinished, test } from "vitest";
import { JsonCheck } from "../src/quark-host/json-check.ts";
import { agentMessageSchema, personMessageSchema } from "../src/sdk/agents.ts";
import { readDeclarationBundle } from "../src/sdk/build/declaration-process.ts";
import { manifestSchema } from "../src/sdk/build/manifest.ts";
import {
  checkStateSchema,
  inputJsonSchema,
  outputJsonSchema,
} from "../src/sdk/build/wire-json-schema.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { timeoutMs } from "../src/sdk/limits.ts";
import { defineService } from "../src/sdk/service.ts";
import { runQuark } from "../src/testing/index.ts";

/** A quark whose service declares each method's input: one with a default the
 * schema fills, one that answers what it was given. */
async function notes() {
  // Under the checkout, so the quark resolves @matter/* as a quark in quarks/ does.
  const root = resolve("artifacts", `declarations-${process.pid}-${Date.now()}`);
  onTestFinished(() =>
    Effect.runPromise(
      removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    ),
  );
  const folder = join(root, "notes");
  await mkdir(join(folder, "src"), { recursive: true });
  await writeFile(
    join(folder, "quark.json"),
    JSON.stringify({
      id: "notes",
      title: "Notes",
      version: "0.1.0",
      kit: "2026.11.30.05",
      description: "Keeps notes.",
    }),
  );
  await writeFile(
    join(folder, "src", "index.ts"),
    `import { defineQuark, implement } from "@matter/sdk/backend";
import { defineService } from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
const notes = defineService("workspace", { add: {
 input: { text: Schema.NonEmptyString, pinned: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))) },
 output: Schema.Struct({text: Schema.String, pinned: Schema.Boolean}),
}, use: {
 input: { name: Schema.String }, output: Schema.String,
 tool: { title: "Use a notebook", description: "Answers the notebook now in use.", read: true },
} });
export default defineQuark({services: [notes], start: Effect.succeed([
 implement(notes, {add: (input) => Effect.succeed(input), use: ({name}) => Effect.succeed(name)})
])});`,
  );
  return folder;
}

it.live("a method gets parsed defaults, and refuses invalid or undeclared input", () =>
  Effect.gen(function* () {
    const workspace = defineService("workspace", {
      add: {
        input: { text: Schema.String },
        output: Schema.Struct({ text: Schema.String, pinned: Schema.Boolean }),
      },
      count: {},
    });
    const folder = yield* Effect.promise(notes);
    const quark = yield* runQuark({ folder });
    expect(yield* quark.call(workspace.add, { text: "milk" })).toEqual({
      text: "milk",
      pinned: false,
    });
    for (const input of [{ text: "", pinned: "yes" }])
      expect(yield* Effect.flip(quark.call(workspace.add, input))).toMatchObject({
        _tag: "INVALID_INPUT",
      });
    // A member it never declared isn't called, a name every object has included.
    for (const member of ["count", "toString"])
      expect(yield* Effect.flip(quark.call({ ...workspace.count, member }))).toMatchObject({
        _tag: "UNKNOWN_METHOD",
      });
    // A member named as a contract's key names its own method is a service's
    // to take: built, listed and called as a tool by its own name.
    expect(yield* quark.agent.mcp("matter_notes_use", { name: "Field notes" })).toMatchObject({
      content: [{ type: "text", text: "Field notes" }],
    });
  }),
);

test("a method takes a deadline of its own, whole milliseconds up to an hour", () => {
  expect(timeoutMs(600_000, "workspace.add")).toBe(600_000);
  expect(timeoutMs("1 hour", "workspace.add")).toBe(3_600_000);
  for (const ms of [0, 3_600_001]) {
    expect(() => timeoutMs(ms, "workspace.add")).toThrow(/up to an hour/);
  }
});

test("a method asks under one permission the quark declares", () => {
  const manifest = {
    id: "notes",
    title: "Notes",
    version: "0.1.0",
    kit: "2026.11.30.05",
    description: "Keeps notes.",
    backend: { entry: "matter/backend.mjs" },
    icon: "matter/icon.svg",
    operations: [],
    permissions: [
      { id: "share", title: "Share notes" },
      { id: "sync", title: "Sync notes" },
    ],
  };
  const method = (policy: Record<string, unknown>) => ({
    ...manifest,
    services: { "notes.workspace": { add: { input: { type: "object" }, ...policy } } },
  });
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })(
        method({ permission: "share" }),
      ),
    ),
  ).toBe(true);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })(
        method({ permission: "unshared" }),
      ),
    ),
  ).toBe(false);
  // A tool and the method it calls can't ask under two.
  const tool = {
    name: "matter_notes_add",
    title: "Add a note",
    description: "Adds a note.",
    effect: "write" as const,
    service: "notes.workspace",
    member: "add",
    inputSchema: { type: "object" },
  };
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })({
        ...method({ permission: "sync" }),
        operations: [{ ...tool, permission: "share" }],
      }),
    ),
  ).toBe(false);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })({
        ...method({ permission: "sync" }),
        operations: [{ ...tool, permission: "sync" }],
      }),
    ),
  ).toBe(true);
});

test("a non-empty homogeneous array has one item schema and keeps Draft-07's accepted values", () => {
  const schema = Schema.Struct({ files: Schema.NonEmptyArray(Schema.String) });
  const before = JsonSchema.toDocumentDraft07(
    Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" }),
  ).schema;
  const after = inputJsonSchema(schema, 1, "files");
  expect(after).toMatchObject({
    properties: { files: { type: "array", items: { type: "string" }, minItems: 1 } },
  });
  expect(JSON.stringify(after)).not.toContain("additionalItems");
  const check = new JsonCheck();
  for (const [files, accepted] of [
    [["a"], true],
    [["a", "b", ""], true],
    [[], false],
    [["a", 2], false],
    ["a", false],
  ] as const) {
    const value = { files };
    expect(check.problem(before, value, "input") === undefined).toBe(accepted);
    expect(check.problem(after, value, "input") === undefined).toBe(accepted);
  }
  expect(() => new Ajv2020({ strict: false }).compile(after)).not.toThrow();
});

test("homogeneous prefixes keep their bounds in inputs, answers and referenced definitions", () => {
  const arrays = [
    Schema.TupleWithRest(Schema.Tuple([Schema.String, Schema.String]), [Schema.String]),
    Schema.Tuple([Schema.String, Schema.String]),
  ];
  const example = {
    files: ["a", "b"] as [string, string],
    items: [{ type: "literal" }],
    additionalItems: "literal",
  };
  for (const array of arrays) {
    const schema = Schema.Struct({ files: array.annotate({ identifier: "Files" }) }).annotate({
      examples: [example],
    });
    const before = JsonSchema.toDocumentDraft07(
      Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" }),
    );
    const original = { ...before.schema, definitions: before.definitions };
    for (const written of [
      inputJsonSchema(schema, 1, "files"),
      outputJsonSchema(schema, "files"),
    ]) {
      expect(written.examples).toEqual([example]);
      expect(written.definitions).toMatchObject({
        Files: { items: { type: "string" }, minItems: 2 },
      });
      const check = new JsonCheck();
      for (const files of [[], ["a"], ["a", "b"], ["a", "b", "c"], ["a", 2]])
        expect(check.problem(written, { files }, "input") === undefined).toBe(
          check.problem(original, { files }, "input") === undefined,
        );
      expect(() => new Ajv2020({ strict: false }).compile(written)).not.toThrow();
    }
  }
});

async function arrayDeclaration(input: string, tool: boolean) {
  const folder = await notes();
  await writeFile(
    join(folder, "src", "index.ts"),
    `
import { defineQuark } from "@matter/sdk/backend";
import { defineService } from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
const service = defineService("workspace", { collect: {
  input: { nested: Schema.Struct({ files: ${input} }) },
  ${tool ? 'tool: { title: "Collect files", description: "Collects files.", read: true },' : ""}
} });
export default defineQuark({ services: [service], start: Effect.succeed([]) });
`,
  );
  const bundle = join(folder, "backend.mjs");
  await build({
    entryPoints: [join(folder, "src", "index.ts")],
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["effect", "effect/*"],
  });
  return readDeclarationBundle(bundle, bundle, "notes");
}

test.each([
  [
    "fixed pair",
    'Schema.Tuple([Schema.String.annotate({ description: "First", title: "Shared" }), Schema.String.annotate({ description: "Second", title: "Shared" })])',
    2,
  ],
  [
    "prefix and rest",
    'Schema.TupleWithRest(Schema.Tuple([Schema.String.annotate({ description: "First", title: "Shared" })]), [Schema.String.annotate({ description: "Rest", title: "Shared" })])',
    1,
  ],
])(
  "a tool's homogeneous %s whose positions are described differently is one item schema without their words",
  async (_name, array, minimum) => {
    const { operations } = await arrayDeclaration(String(array), true);
    expect(operations[0]?.inputSchema).toMatchObject({
      properties: {
        nested: { properties: { files: { type: "array", minItems: minimum } } },
      },
    });
    const nested = operations[0]?.inputSchema.properties?.nested;
    if (!nested) throw new Error("The tool has no nested input");
    const files = (nested as { properties: { files: Record<string, unknown> } }).properties.files;
    // No one description is true of every position, so the item carries none.
    expect(files.items).toEqual({ type: "string" });
    expect(files).not.toHaveProperty("additionalItems");
    if (minimum === 2) expect(files.maxItems).toBe(2);
  },
);

test("positions that differ in a literal stay a positional tuple, a field named like an annotation included", () => {
  const literal = (description: string) =>
    Schema.Struct({ description: Schema.Literal(description) });
  const positional = inputJsonSchema(
    Schema.Struct({ files: Schema.Tuple([literal("First"), literal("Second")]) }),
    1,
    "literal",
  );
  const check = new JsonCheck();
  expect(
    check.problem(
      positional,
      { files: [{ description: "First" }, { description: "Second" }] },
      "input",
    ),
  ).toBeUndefined();
  expect(
    check.problem(
      positional,
      { files: [{ description: "Second" }, { description: "First" }] },
      "input",
    ),
  ).toBeDefined();
  expect(positional).toMatchObject({ properties: { files: { items: expect.any(Array) } } });
});

test("a tuple in a tool's input fails the build with its tool, path and way on", async () => {
  await expect(
    arrayDeclaration("Schema.Tuple([Schema.String, Schema.Finite])", true),
  ).rejects.toThrow(/matter_notes_collect.*input.*nested.*files.*use an object with named fields/s);
});

test.each([
  [
    'Schema.Array(Schema.String).check(Schema.makeFilter(() => true, { toJsonSchema: () => ({ minItems: "one" }) }))',
    /matter_notes_collect.*input.*minItems.*must be integer/s,
  ],
  [
    'Schema.Array(Schema.String).check(Schema.makeFilter(() => true, { toJsonSchema: () => ({ $ref: "#/definitions/missing" }) }))',
    /matter_notes_collect.*input.*can't compile.*missing/s,
  ],
])(
  "the build alone refuses an invalid minimum or unresolved reference: %s",
  async (array, problem) => {
    await expect(arrayDeclaration(array, true)).rejects.toThrow(problem);
  },
);

test("a tuple in a window-only method still builds and keeps its positional checks", async () => {
  const { declarations, operations } = await arrayDeclaration(
    "Schema.Tuple([Schema.String, Schema.Finite])",
    false,
  );
  expect(operations).toEqual([]);
  const input = declarations.services?.["notes.workspace"]?.collect?.input;
  expect(input).toBeDefined();
  const check = new JsonCheck();
  expect(check.problem(input ?? {}, { nested: { files: ["a", 1] } }, "input")).toBeUndefined();
  expect(check.problem(input ?? {}, { nested: { files: [1, "a"] } }, "input")).toBeDefined();
});

test("any JSON value, Effect's own Schema.Json, crosses as input and answer; a Date still doesn't", () => {
  const schema = Schema.Struct({ value: Schema.Json });
  const input = inputJsonSchema(schema, 1, "any");
  expect(() => outputJsonSchema(schema, "any")).not.toThrow();
  expect(
    new JsonCheck().problem(input, { value: { list: [1, "x", null, true] } }, "input"),
  ).toBeUndefined();
  expect(() => inputJsonSchema(Schema.Struct({ at: Schema.Date }), 1, "when")).toThrow(
    /input\.at is a value of its own kind/,
  );
});

test("Matter's JSON check and the method's schema agree on lengths and tagged inputs", () => {
  const fields = {
    code: Schema.String.check(Schema.isPattern(/^[a-z]+$/)),
    mark: Schema.String.check(Schema.isMinCodePoints(2), Schema.isMaxCodePoints(2)),
    pick: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("a") }),
      Schema.Struct({
        kind: Schema.Literal("b"),
        n: Schema.Finite.check(Schema.isLessThanOrEqualTo(3)),
      }),
    ]),
  };
  const schema = Schema.Struct(fields);
  const input = inputJsonSchema(schema, 3, "check");
  const check = new JsonCheck();
  const fits = { code: "ab", mark: "😀😀", pick: { kind: "b", n: 3 } };
  expect(Schema.is(schema)(fits)).toBe(true);
  expect(check.problem(input, fits, "input")).toBeUndefined();
  for (const wrong of [
    { ...fits, mark: "abc" },
    { ...fits, pick: { kind: "c" } },
    { ...fits, pick: { kind: "b", n: 4 } },
    { code: "ab", mark: "ab" },
  ]) {
    expect(Schema.is(schema)(wrong)).toBe(false);
    expect(check.problem(input, wrong, "input")).toBeDefined();
  }
});

test("a person's message is one the build takes as input, answer and state, and Matter takes it as sent", () => {
  const holding = Schema.Struct({ message: personMessageSchema });
  expect(() => inputJsonSchema(holding, 1, "hold")).not.toThrow();
  expect(() => outputJsonSchema(holding, "held")).not.toThrow();
  expect(() => checkStateSchema(holding, "held")).not.toThrow();
  // Every part a person can write, as JSON: the form sent is the form kept.
  const whole = {
    id: "first",
    text: "Fix the build",
    context: [
      { kind: "file", path: "/work/build.log" },
      { kind: "link", url: "https://example.com/log", title: "The log" },
      { kind: "text", title: "Quote", text: "exit 1", source: "answer-1" },
    ],
    gluons: [
      {
        quark: { id: "notes", installation: "notes-1", title: "Notes" },
        kind: "note",
        id: "n1",
        title: "A note",
      },
    ],
    attachments: [
      {
        id: "0b0f6f0e-6f3c-4b6e-9a53-0d5f3f1f2a11",
        name: "shot.png",
        kind: "image",
        type: "image/png",
        size: 12,
        window: { id: "w1", title: "Notes", quark: "notes", view: "note", params: { id: "n1" } },
      },
    ],
  };
  const strict = { onExcessProperty: "error" } as const;
  const kept = Schema.decodeUnknownSync(personMessageSchema)(whole, strict);
  expect(kept).toEqual(whole);
  expect(
    Schema.decodeUnknownSync(agentMessageSchema)({ ...kept, from: { kind: "person" } }, strict),
  ).toEqual({ ...whole, from: { kind: "person" } });
  // The same limits as the message Matter sends: nothing said is no message.
  expect(() => Schema.decodeUnknownSync(personMessageSchema)({ id: "blank", text: " " })).toThrow();
});
