import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { manifestSchema, parseManifest } from "../src/sdk/build/manifest.ts";
import { parseSourceManifest } from "../src/sdk/build/source-manifest.ts";
import { KIT } from "../src/sdk/kit-version.ts";

const source = { id: "sample", title: "Sample", version: "1", kit: KIT, description: "Sample" };
const built = { ...source, icon: "icon.svg", backend: { entry: "backend.mjs" }, operations: [] };

test("manifest boundaries retain stripping, strict records and code-point limits", () => {
  expect(
    Schema.decodeUnknownSync(manifestSchema, { onExcessProperty: "error" })({
      ...built,
      extra: true,
    }),
  ).toEqual(built);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })({
        ...built,
        backend: { entry: "backend.mjs", extra: true },
      }),
    ),
  ).toBe(false);
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })({
        ...built,
        backend: { entry: "../backend.mjs" },
      }),
    ),
  ).toBe(false);
  expect(
    parseSourceManifest({ ...source, description: "😀".repeat(200) }).description,
  ).toHaveLength(400);
  for (const fields of [{ title: undefined }, { kit: {} }, { extra: true }]) {
    expect(() => parseSourceManifest({ ...source, ...fields })).toThrow(/title|kit|extra/);
  }
  expect(() =>
    parseSourceManifest({ ...source, window: { width: 600, height: 400, extra: true } }),
  ).toThrow(/extra/);
});

test("a package is held to Matter's limits: a title counted in characters, a deadline above none, interfaces under its own name", () => {
  const reads = (fields: Record<string, unknown>) =>
    Result.isSuccess(
      Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })({
        ...built,
        ...fields,
      }),
    );
  // 256 characters, each two UTF-16 units.
  expect(reads({ title: "😀".repeat(256) })).toBe(true);
  expect(reads({ title: "😀".repeat(257) })).toBe(false);
  const method = (timeoutMs: number) => ({
    services: { "sample.main": { read: { input: {}, timeoutMs } } },
  });
  expect(reads(method(1))).toBe(true);
  expect(reads(method(0))).toBe(false);
  const exporting = (address: string) => ({
    exports: { [address]: { 1: { read: "a".repeat(64) } } },
    builtWith: "2026.11.08.10",
  });
  expect(reads(exporting("sample.workspace"))).toBe(true);
  expect(reads(exporting("board.workspace"))).toBe(false);
});

test("MCP tool metadata survives manifest parsing and strips unknown annotation fields", () => {
  const operation = {
    name: "matter_sample_read",
    title: "Read",
    description: "Read",
    effect: "read",
    service: "sample.main",
    member: "read",
    inputSchema: { type: "object" },
    outputSchema: { type: "object", properties: { answer: { type: "string" } }, extra: true },
    icons: [{ src: "icon.svg", sizes: ["16x16"], theme: "dark", extra: true }],
    annotations: { readOnlyHint: true, extra: true },
    execution: { taskSupport: "forbidden" },
    _meta: { anything: { kept: true } },
    extra: true,
  };
  const parsed = Schema.decodeUnknownSync(manifestSchema, { onExcessProperty: "error" })({
    ...built,
    operations: [operation],
  }).operations[0];
  expect(parsed).toEqual({
    ...operation,
    extra: undefined,
    icons: [{ src: "icon.svg", sizes: ["16x16"], theme: "dark" }],
    annotations: { readOnlyHint: true },
  });
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(manifestSchema, { onExcessProperty: "error" })({
        ...built,
        operations: [{ ...operation, outputSchema: { type: "array" } }],
      }),
    ),
  ).toBe(false);
});

test("a tool whose input isn't a JSON Schema object is refused as the package is read", () => {
  const operation = {
    name: "matter_sample_read",
    title: "Read",
    description: "Read",
    effect: "read",
    service: "sample.main",
    member: "read",
  };
  const read = (inputSchema: unknown) =>
    parseManifest({ ...built, operations: [{ ...operation, inputSchema }] });
  expect(read({ type: "object", properties: {} }).operations[0]?.inputSchema.type).toBe("object");
  // Every agent's tools/list carries it: one that isn't an object would fail them all.
  expect(() => read({})).toThrow(/operations\.0\.inputSchema/);
  expect(() => read({ type: "string" })).toThrow(/operations\.0\.inputSchema/);
});

test("a package cannot serve positional tuples or dialect-specific validation keywords", () => {
  const read = (field: object) =>
    parseManifest({
      ...built,
      operations: [
        {
          name: "matter_sample_collect",
          title: "Collect",
          description: "Collects files.",
          effect: "read",
          service: "sample.main",
          member: "collect",
          inputSchema: { type: "object", properties: { files: field } },
        },
      ],
    });
  for (const [field, problem] of [
    [
      { type: "array", items: [{ type: "string" }], additionalItems: { type: "string" } },
      /items.*use an object with named fields/,
    ],
    [{ type: "object", dependencies: { a: ["b"] } }, /dependencies.*read differently/],
    [{ type: "array", additionalItems: false }, /additionalItems.*read differently/],
  ] as const) {
    expect(() => read(field)).toThrow(/matter_sample_collect.*input/);
    expect(() => read(field)).toThrow(problem);
  }
});

test("a tool's schemas are read as their package wrote them, key for key in that order", () => {
  // An agent reads this text in every session: reading a manifest never rewrites it.
  const written = {
    $schema: "http://json-schema.org/draft-07/schema#",
    additionalProperties: false,
    required: ["later", "first"],
    properties: { later: { type: "string" }, first: { minLength: 1, type: "string" } },
    type: "object",
  };
  const [tool] = parseManifest({
    ...built,
    operations: [
      {
        name: "matter_sample_read",
        title: "Read",
        description: "Read",
        effect: "read",
        service: "sample.main",
        member: "read",
        inputSchema: written,
        outputSchema: written,
      },
    ],
  }).operations;
  expect(JSON.stringify(tool?.inputSchema)).toBe(JSON.stringify(written));
  expect(JSON.stringify(tool?.outputSchema)).toBe(JSON.stringify(written));
});
