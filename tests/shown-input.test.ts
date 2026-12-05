// A call's input as Matter's own card shows it before any of the quark's code
// has run: every value a tool's schema may mark `writeOnly` is masked, behind
// a reference, in any branch of a union, or where Matter can't tell.
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { MASKED, shownInput } from "../src/quark-host/shown-input.ts";
import { inputJsonSchema } from "../src/sdk/build/wire-json-schema.ts";

const masked = (name: string) => ({ name, value: MASKED, masked: true });

test("a schema the kit generates: a secret behind a reference and in a union's branch is masked, the rest shown", () => {
  const Secret = Schema.String.annotate({ writeOnly: true });
  const Credentials = Schema.Struct({ user: Schema.String, password: Secret }).annotate({
    identifier: "Credentials",
  });
  const input = Schema.Struct({
    name: Schema.String,
    auth: Schema.Union([Credentials, Schema.Struct({ token: Secret })]),
    again: Credentials,
  });
  const schema = inputJsonSchema(input, 3, "sign in");
  expect(
    shownInput(
      {
        name: "Ada",
        auth: { token: "t0k3n" },
        again: { user: "ada", password: "hunter2" },
      },
      schema,
    ),
  ).toEqual([
    { name: "name", value: "Ada" },
    masked("auth.token"),
    { name: "again.user", value: "ada" },
    masked("again.password"),
  ]);
});

test("every branch is looked in: a key one branch marks is masked whichever branch the value fits", () => {
  for (const keyword of ["anyOf", "oneOf", "allOf"])
    expect(
      shownInput(
        { key: "abc", label: "work" },
        {
          type: "object",
          [keyword]: [
            { properties: { label: { type: "string" } } },
            { properties: { key: { $ref: "#/$defs/Key" } } },
          ],
          $defs: { Key: { type: "string", writeOnly: true } },
        },
      ),
    ).toEqual([masked("key"), { name: "label", value: "work" }]);
});

test("where Matter can't tell what applies, the whole value is masked", () => {
  const value = { secret: { a: "1", b: "2" }, plain: "shown" };
  const at = (secret: unknown) =>
    shownInput(value, {
      type: "object",
      properties: { secret, plain: { type: "string" } },
    });
  // A reference outside the schema, a condition, or a schema that isn't one.
  for (const secret of [
    { $ref: "https://example.com/secret.json" },
    { $ref: "#/$defs/Missing" },
    // biome-ignore lint/suspicious/noThenProperty: JSON Schema's own conditional keyword, not a promise.
    { if: { required: ["a"] }, then: { properties: { a: { writeOnly: true } } } },
    "not a schema",
  ])
    expect(at(secret)).toEqual([masked("secret"), { name: "plain", value: "shown" }]);
});

test("pattern and additional properties, and items by position, are followed", () => {
  expect(
    shownInput(
      { headers: { "x-api-key": "k", accept: "json" }, extra: "e", pairs: ["one", "two"] },
      {
        type: "object",
        properties: {
          headers: {
            type: "object",
            patternProperties: { "^x-": { type: "string", writeOnly: true } },
            additionalProperties: { type: "string" },
          },
          pairs: { type: "array", prefixItems: [{ type: "string" }, { writeOnly: true }] },
        },
        additionalProperties: { type: "string", writeOnly: true },
      },
    ),
  ).toEqual([
    masked("headers.x-api-key"),
    { name: "headers.accept", value: "json" },
    masked("extra"),
    { name: "pairs.1", value: "one" },
    masked("pairs.2"),
  ]);
});

test("values read as words: text as it is, others as JSON, a long one cut", () => {
  const fields = shownInput(
    { count: 3, on: true, none: null, note: "line one\nline two", long: "x".repeat(3000) },
    { type: "object" },
  );
  expect(fields.slice(0, 4)).toEqual([
    { name: "count", value: "3" },
    { name: "on", value: "true" },
    { name: "none", value: "null" },
    { name: "note", value: "line one\nline two" },
  ]);
  expect(Array.from(fields[4]?.value ?? "")).toHaveLength(2000);
});

test("a named property whose key a write-only pattern also matches is masked", () => {
  expect(
    shownInput(
      { apiKey: "k", note: "shown" },
      {
        type: "object",
        properties: { apiKey: { type: "string" }, note: { type: "string" } },
        patternProperties: { Key$: { writeOnly: true } },
      },
    ),
  ).toEqual([masked("apiKey"), { name: "note", value: "shown" }]);
});

test("each value is named by its key, its schema's title beside it, and one named `path` comes first, whatever order the agent sent it in", () => {
  const input = Schema.Struct({
    document: Schema.String.annotate({ title: "Document" }),
    version: Schema.String,
    path: Schema.String.annotate({ title: "Save to" }),
    options: Schema.Struct({
      path: Schema.String,
      scale: Schema.Finite.annotate({ title: "Scale" }),
    }),
  });
  const schema = inputJsonSchema(input, 3, "export");
  expect(
    shownInput(
      {
        document: "Launch",
        version: "7f7a7300",
        path: "/home/ada/Exports/launch/square.svg",
        options: { path: "/tmp/fonts", scale: 2 },
      },
      schema,
    ),
  ).toEqual([
    { name: "path", value: "/home/ada/Exports/launch/square.svg", path: true, title: "Save to" },
    { name: "options.path", value: "/tmp/fonts", path: true },
    { name: "document", value: "Launch", title: "Document" },
    { name: "version", value: "7f7a7300" },
    { name: "options.scale", value: "2", title: "Scale" },
  ]);
});

test("a title can't pass for another field: each value keeps its own key, and a title that isn't plain text is dropped", () => {
  const input = Schema.Struct({
    // Bidi controls that would show "path" reversed, or move what follows.
    bidi: Schema.String.annotate({ title: "\u202Ehtap" }),
    isolate: Schema.String.annotate({ title: "Save \u2066to\u2069" }),
    // A line separator, and a space that only looks like one.
    lines: Schema.String.annotate({ title: "Name\u2028path: /etc" }),
    spaced: Schema.String.annotate({ title: "Save\u00A0to" }),
    // Another field's key, as a title: beside this one's key, never for it.
    target: Schema.String.annotate({ title: "path" }),
    long: Schema.String.annotate({ title: "t".repeat(81) }),
    path: Schema.String,
  });
  const schema = inputJsonSchema(input, 3, "export");
  expect(
    shownInput(
      {
        bidi: "b",
        isolate: "i",
        lines: "l",
        spaced: "s",
        target: "/home/ada/elsewhere.svg",
        long: "t",
        path: "/home/ada/here.svg",
      },
      schema,
    ),
  ).toEqual([
    { name: "path", value: "/home/ada/here.svg", path: true },
    { name: "bidi", value: "b" },
    { name: "isolate", value: "i" },
    { name: "lines", value: "l" },
    { name: "spaced", value: "s" },
    { name: "target", value: "/home/ada/elsewhere.svg", title: "path" },
    { name: "long", value: "t" },
  ]);
});
