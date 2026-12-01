import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { parseManifest } from "../src/sdk/build/manifest.ts";
import { parseSourceManifest } from "../src/sdk/build/source-manifest.ts";
import { issuesText } from "../src/sdk/errors.ts";
import { KIT } from "../src/sdk/kit-version.ts";

/** What decoding `value` strictly says is wrong with it, every problem at once. */
function said(schema: Schema.Codec<unknown, unknown>, value: unknown): string | undefined {
  const decoded = Schema.decodeUnknownResult(schema, { onExcessProperty: "error", errors: "all" })(
    value,
  );
  return Result.isFailure(decoded) ? issuesText(decoded.failure) : undefined;
}

const text = (least: number, most: number) =>
  Schema.String.check(Schema.isMinCodePoints(least)).check(Schema.isMaxCodePoints(most));
const note = Schema.Struct({
  title: text(1, 3),
  kind: Schema.Literals(["idea", "task"]),
  stars: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }))),
  secret: Schema.optional(
    Schema.Union([
      Schema.Struct({ key: Schema.String, description: Schema.String }),
      Schema.Struct({ prefix: Schema.String, description: Schema.String }),
    ]),
  ),
});

test("a missing field and one the format doesn't have are said in plain words, at their place", () => {
  expect(said(note, { kind: "idea" })).toBe("title: is missing");
  expect(said(note, { title: "a", kind: "idea", colour: "red" })).toBe(
    "colour: isn't a known field",
  );
  expect(
    said(note, { title: "a", kind: "idea", secret: { key: "a", description: "b", x: 1 } }),
  ).toBe("secret.x: isn't a known field");
});

test("a text's length is said in characters", () => {
  expect(said(note, { title: "", kind: "idea" })).toBe("title: Expected at least 1 character");
  expect(said(note, { title: "four", kind: "idea" })).toBe("title: Expected at most 3 characters");
  expect(said(Schema.String.check(Schema.isBetweenCodePoints(2, 4)), "x")).toBe(
    "Expected 2 to 4 characters",
  );
});

test("a rule's own words are kept, and a wrong value says what it takes", () => {
  const dated = Schema.String.check(
    Schema.isPattern(/^\d{4}$/, { message: "a year, four digits" }),
  );
  expect(said(dated, "99")).toBe("a year, four digits");
  expect(said(note, { title: "a", kind: "note" })).toBe('kind: Expected "idea" | "task"');
  expect(said(note, { title: "a", kind: "idea", stars: 9 })).toBe(
    "stars: Expected a value between 1 and 5",
  );
});

test("every problem is said, a field's own before the fields it doesn't have", () => {
  expect(said(note, { colour: "red", title: "", kind: "idea", size: 1 })).toBe(
    "title: Expected at least 1 character; colour: isn't a known field; size: isn't a known field",
  );
});

test("one of several shapes fits none: the nearest one's problems are said, not every shape's", () => {
  expect(said(note, { title: "a", kind: "idea", secret: { key: "a" } })).toBe(
    "secret.description: is missing",
  );
  expect(said(note, { title: "a", kind: "idea", secret: { prefix: "a" } })).toBe(
    "secret.description: is missing",
  );
});

test("the nearest shape is the one whose fields the value names, however much of it is missing", () => {
  const place = Schema.Union([
    Schema.Struct({
      config: Schema.Struct({ host: Schema.String, port: Schema.Int, token: Schema.String }),
    }),
    Schema.Struct({ path: Schema.String }),
  ]);
  expect(said(place, { config: {} })).toBe(
    "config.host: is missing; config.port: is missing; config.token: is missing",
  );
});

const source = { id: "sample", title: "Sample", version: "1", kit: KIT, description: "Sample" };

test("a wrong quark.json is refused in those words, in its source and built", () => {
  expect(() => parseSourceManifest({ ...source, permisions: [] })).toThrow(
    "permisions: isn't a known field",
  );
  const { title: _, ...untitled } = source;
  expect(() => parseSourceManifest(untitled)).toThrow("title: is missing");
  const secret = { key: "TOKEN", title: "Token" };
  expect(() => parseSourceManifest({ ...source, secrets: [secret] })).toThrow(
    /secrets\.0\.description: is missing(?!.*prefix)/,
  );
  const built = { ...source, icon: "icon.svg", backend: { entry: "backend.mjs", extra: 1 } };
  expect(() => parseManifest({ ...built, operations: [] })).toThrow(
    "backend.extra: isn't a known field",
  );
});
