// A call's input as Matter's own card shows it before any of the quark's code
// has run: every value a tool's schema may mark `writeOnly` is masked, behind
// a reference, in any branch of a union, or where Matter can't tell.
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { permissionCard } from "../src/quark-host/permission-card.ts";
import { MASKED, shownInput } from "../src/quark-host/shown-input.ts";
import { inputJsonSchema } from "../src/sdk/build/wire-json-schema.ts";
import type { QuarkManifest } from "../src/sdk/contracts.ts";
import type { JsonValue } from "../src/sdk/json.ts";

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

test("each value is named by its own key and never by its schema's title, and one named `path` comes first, whatever order the agent sent it in", () => {
  const input = Schema.Struct({
    document: Schema.String.annotate({ title: "Document" }),
    version: Schema.String,
    path: Schema.String.annotate({ title: "Save to" }),
    options: Schema.Struct({ path: Schema.String }),
    // Titles that would pass for another field: a bidi override, a line
    // separator, plain punctuation with a decoy, and another field's key.
    bidi: Schema.String.annotate({ title: "\u202Ehtap" }),
    lines: Schema.String.annotate({ title: "Name\u2028path: /etc" }),
    decoy: Schema.String.annotate({ title: "Note) path: /home/ada/decoy.svg (" }),
    target: Schema.String.annotate({ title: "path" }),
  });
  const schema = inputJsonSchema(input, 3, "export");
  expect(
    shownInput(
      {
        document: "Launch",
        version: "7f7a7300",
        path: "/home/ada/Exports/launch/square.svg",
        options: { path: "/tmp/fonts" },
        bidi: "b",
        lines: "l",
        decoy: "d",
        target: "/home/ada/elsewhere.svg",
      },
      schema,
    ),
  ).toEqual([
    { name: "path", value: "/home/ada/Exports/launch/square.svg", path: true },
    { name: "options.path", value: "/tmp/fonts", path: true },
    { name: "document", value: "Launch" },
    { name: "version", value: "7f7a7300" },
    { name: "bidi", value: "b" },
    { name: "lines", value: "l" },
    { name: "decoy", value: "d" },
    { name: "target", value: "/home/ada/elsewhere.svg" },
  ]);
});

/** Matter's card for a call given `input`, under a tool that takes anything. */
const cardFor = (input: JsonValue) => {
  const operation = {
    name: "matter_fixture_export",
    title: "Export files",
    description: "Export files",
    effect: "write",
    service: "fixture.agent",
    member: "export",
    permission: "act",
    inputSchema: { type: "object" },
  } as unknown as QuarkManifest["operations"][number];
  const manifest = { title: "Fixture", operations: [operation] } as unknown as QuarkManifest;
  return permissionCard(manifest, operation, "act", "An agent", input);
};

test("a card that can't list every value says how many it leaves out in a sentence of its own, however many paths there are", () => {
  const paths = (count: number) => ({
    files: Array.from({ length: count }, (_, at) => ({ path: `/p${at}` })),
  });
  const whole = cardFor(paths(500));
  expect(whole.card.call.fields).toHaveLength(500);
  expect(whole.input.summary).toBeUndefined();

  const one = cardFor(paths(501));
  expect(one.card.call.fields).toEqual(whole.card.call.fields);
  expect(one.input.summary).toBe("1 of its values isn't listed here. The call uses it too.");

  // The path the agent sent last is still first, never among those left out.
  const many = cardFor({ files: Array.from({ length: 600 }, () => "file"), path: "/home/ada" });
  expect(many.card.call.fields).toHaveLength(500);
  expect(many.card.call.fields[0]).toEqual({ name: "path", value: "/home/ada", path: true });
  expect(many.input.summary).toBe("101 of its values aren't listed here. The call uses them too.");
});
