import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { mapJsonSchema } from "./json-schema-walk.ts";
import { commonItemSchema } from "./schema-annotations.ts";

/** What a method that takes nothing takes from JSON: an object with no keys. */
const NO_INPUT = { type: "object", properties: {}, additionalProperties: false } as const;

/** Checks JSON Schema keeps exactly. A pattern keeps only its source, so one
 * with flags (`/a/i`) can't cross; every other check Effect writes as JSON
 * Schema keywords or doesn't write at all, and the decoder still runs it. */
function patternFlags(check: SchemaAST.Check<unknown>): string | undefined {
  const representation = check.annotations?.representation as
    | { readonly id?: string; readonly payload?: { readonly flags?: string } }
    | undefined;
  if (representation?.id === "effect/schema/isPattern" && representation.payload?.flags)
    return representation.payload.flags;
  return check._tag === "FilterGroup" ? check.checks.map(patternFlags).find(Boolean) : undefined;
}

/** A string's length check that JSON Schema would misstate, as the refusal
 * names it: Effect counts a string's length in UTF-16 units and JSON Schema
 * in code points, so they part on any text beyond the Basic Multilingual
 * Plane (an emoji). A non-empty string (`isMinLength(1)`) is the same in both. */
function lengthRefusal(check: SchemaAST.Check<unknown>): string | undefined {
  if (check._tag === "FilterGroup") return check.checks.map(lengthRefusal).find(Boolean);
  const representation = check.annotations?.representation as
    | { readonly id?: string; readonly payload?: Record<string, number> }
    | undefined;
  const payload = representation?.payload ?? {};
  switch (representation?.id) {
    case "effect/schema/isMinLength":
      return (payload.minLength ?? 0) > 1
        ? `Schema.isMinLength(${payload.minLength}): use Schema.isMinCodePoints(${payload.minLength})`
        : undefined;
    case "effect/schema/isMaxLength":
      return (payload.maxLength ?? 0) > 0
        ? `Schema.isMaxLength(${payload.maxLength}): use Schema.isMaxCodePoints(${payload.maxLength})`
        : undefined;
    case "effect/schema/isBetweenLength":
      return `Schema.isBetweenLength(${payload.minimum}, ${payload.maximum}): use Schema.isBetweenCodePoints(${payload.minimum}, ${payload.maximum})`;
    default:
      return undefined;
  }
}

function hasCheck(ast: SchemaAST.AST, ids: readonly string[]): boolean {
  const ofCheck = (check: SchemaAST.Check<unknown>): boolean =>
    ids.includes((check.annotations?.representation as { id?: string } | undefined)?.id ?? "") ||
    (check._tag === "FilterGroup" && check.checks.some(ofCheck));
  return (ast.checks ?? []).some(ofCheck);
}

/**
 * Why the value at `path` isn't plain JSON that JSON Schema describes
 * exactly, or nothing when it is: Matter decodes what crosses from JSON as
 * it arrives, and checks and fingerprints what the schema says, with no
 * "anything" fallback. A check of the author's own (`Schema.makeFilter`) has
 * no JSON Schema: Matter's decoding still runs it. With `lengths`, as for an
 * input Matter checks every call against, a string's length check JSON
 * Schema would misstate is refused too.
 */
export function wireRefusal(
  ast: SchemaAST.AST,
  path: string,
  seen = new Set<SchemaAST.AST>(),
  lengths = false,
): string | undefined {
  if (seen.has(ast)) return undefined;
  seen.add(ast);
  const flags = (ast.checks ?? []).map(patternFlags).find(Boolean);
  if (flags) return `${path} checks a pattern with flags (${flags}), which JSON Schema can't keep`;
  const length =
    lengths && ast._tag === "String"
      ? (ast.checks ?? []).map(lengthRefusal).find(Boolean)
      : undefined;
  if (length)
    return `${path} checks its length in UTF-16 units, as ${length}, which counts in code points as JSON Schema and agents do`;
  const each = (entries: Iterable<[SchemaAST.AST, string]>) => {
    for (const [inner, at] of entries) {
      const found = wireRefusal(inner, at, seen, lengths);
      if (found) return found;
    }
    return undefined;
  };
  switch (ast._tag) {
    case "Declaration":
      // Effect's own JSON value: JSON by its definition, which its decoder checks.
      if (
        (ast.annotations?.representation as { id?: string } | undefined)?.id ===
        "effect/schema/Json"
      )
        return undefined;
      return `${path} is a value of its own kind (a Date, a class, bytes), which JSON has no form of: take it as JSON (a string, say) and decode it with a transformation`;
    case "Unknown":
    case "Any":
    case "ObjectKeyword":
      return `${path} is any value: say its shape`;
    case "Undefined":
    case "Void":
      return `${path} may be undefined, which JSON has no form of: make an optional field Schema.optionalKey`;
    case "BigInt":
      return `${path} is a bigint, which JSON has no form of: take it as a string or a number`;
    case "Symbol":
    case "UniqueSymbol":
      return `${path} is a symbol, which JSON has no form of`;
    case "Number":
      return hasCheck(ast, ["effect/schema/isFinite", "effect/schema/isInt"])
        ? undefined
        : `${path} is any number, NaN and Infinity included, which JSON has no form of: use Schema.Finite or Schema.Int`;
    case "Literal":
      return typeof ast.literal === "bigint"
        ? `${path} is a bigint, which JSON has no form of: take it as a string or a number`
        : undefined;
    case "Arrays":
      return each([
        ...ast.elements.map((element, index): [SchemaAST.AST, string] => [
          element,
          `${path}[${index}]`,
        ]),
        ...ast.rest.map((rest): [SchemaAST.AST, string] => [rest, `${path}[]`]),
      ]);
    case "Objects": {
      const symbolic = ast.propertySignatures.find(({ name }) => typeof name === "symbol");
      if (symbolic) return `${path} has a symbol key, which JSON has no form of`;
      return each([
        ...ast.propertySignatures.map(({ name, type }): [SchemaAST.AST, string] => [
          type,
          `${path}.${String(name)}`,
        ]),
        ...ast.indexSignatures.flatMap(({ parameter, type }): [SchemaAST.AST, string][] => [
          [parameter, `${path}'s keys`],
          [type, `${path}[key]`],
        ]),
      ]);
    }
    case "Union":
      return each(ast.types.map((type): [SchemaAST.AST, string] => [type, path]));
    case "Suspend":
      return wireRefusal(ast.thunk(), path, seen, lengths);
    default:
      return undefined;
  }
}

/** Draft-07, as Matter's host checks it (`JsonCheck`, Ajv's default dialect),
 * with its definitions inside it, where its `$ref`s point. */
function draft07(schema: Schema.Constraint, what: string): Record<string, unknown> {
  try {
    const { schema: root, definitions } = JsonSchema.toDocumentDraft07(
      Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" }),
    );
    return mapJsonSchema(
      Object.keys(definitions).length ? { ...root, definitions } : { ...root },
      (node) => {
        const { items, additionalItems, ...rest } = node;
        // A required prefix followed by the same kind accepts exactly an array
        // with its existing minimum. Keep real positional tuples for non-tools.
        if (Array.isArray(items) && items.length) {
          const unbounded = commonItemSchema([...items, additionalItems]);
          if (unbounded !== undefined) return { ...rest, items: unbounded };
          const bounded = commonItemSchema(items);
          if (
            bounded !== undefined &&
            (additionalItems === false ||
              (typeof node.maxItems === "number" && node.maxItems <= items.length))
          )
            return {
              ...rest,
              items: bounded,
              maxItems: Math.min((node.maxItems as number) ?? items.length, items.length),
            };
        }
        return node;
      },
    ) as Record<string, unknown>;
  } catch (error) {
    throw new Error(
      `${what} has no JSON Schema: ${error instanceof Error ? error.message : "its schema can't be written as one"}`,
    );
  }
}

/** A method's input as JSON Schema, which Matter checks every call against
 * before the quark sees it: an object refusing keys it doesn't name, of
 * values JSON can carry as the method decodes them. */
export function inputJsonSchema(
  input: Schema.Constraint,
  fields: number,
  what: string,
): Record<string, unknown> {
  if (!fields) return { ...NO_INPUT };
  const refused = wireRefusal(SchemaAST.toEncoded(input.ast), "input", new Set(), true);
  if (refused) throw new Error(`${what}: ${refused}`);
  return draft07(input, what);
}

/** A method's answer as JSON Schema, as Matter sends it: in its JSON form
 * (`Schema.toCodecJson`), which a card draws as the tool's structured result. */
export function outputJsonSchema(output: Schema.Constraint, what: string): Record<string, unknown> {
  const refused = wireRefusal(SchemaAST.toEncoded(Schema.toCodecJson(output).ast), "answer");
  if (refused) throw new Error(`${what}: ${refused}`);
  return draft07(output, what);
}

/** What an agent needs to write input. The package and the caller's decoder
 * keep their checks; listing their safe-integer ceiling and UUID regex adds
 * nothing to integer and uuid. Nor does it list that an object takes no other
 * fields: OpenCode then drops one the agent gives and calls without it, where
 * Matter refuses the call. Walk schema positions, leaving literals alone. */
export function listedJsonSchema<T extends Record<string, unknown>>(schema: T): T {
  return mapJsonSchema(schema, (node) => {
    if (node.type === "integer" && node.maximum === Number.MAX_SAFE_INTEGER) delete node.maximum;
    if (node.format === "uuid") delete node.pattern;
    if (node.additionalProperties === false) delete node.additionalProperties;
    return node;
  }) as T;
}

/** Whether anything in `ast` decodes from another form (an encoding), its
 * checks aside, which `toEncoded` drops too. */
function transforms(ast: SchemaAST.AST, seen: Set<SchemaAST.AST>): boolean {
  if (seen.has(ast)) return false;
  seen.add(ast);
  if (ast.encoding !== undefined) return true;
  switch (ast._tag) {
    // A value of its own kind, which only an encoding could carry.
    case "Declaration":
      return true;
    case "Arrays":
      return [...ast.elements, ...ast.rest].some((inner) => transforms(inner, seen));
    case "Objects":
      return [
        ...ast.propertySignatures.map(({ type }) => type),
        ...ast.indexSignatures.map(({ type }) => type),
      ].some((inner) => transforms(inner, seen));
    case "Union":
      return ast.types.some((inner) => transforms(inner, seen));
    case "Suspend":
      return transforms(ast.thunk(), seen);
    default:
      return false;
  }
}

/** Refuses a state member Matter can't carry as it is: its value crosses
 * whole and as its changes, never encoded, so its schema has no encoding
 * (a transformation, a `Date`) and holds only what JSON can. */
export function checkStateSchema(state: Schema.Constraint, what: string): void {
  if (transforms(state.ast, new Set()))
    throw new Error(
      `${what}: a state's value crosses as it is, so its schema can't transform it (a Date, a FiniteFromString): keep it in its JSON form and decode it where it is read`,
    );
  const refused = wireRefusal(state.ast, "state");
  if (refused) throw new Error(`${what}: ${refused}`);
}
