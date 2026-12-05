// A call's input as Matter's own card shows it to the person, before any of
// the quark's code has run: each value by its path of keys, the `title` its
// tool's schema gives it beside that as a quark's words, a value named `path`
// first, and
// every value its tool's schema may mark `writeOnly` (a password, a token)
// masked. The schema is read as JSON Schema, references resolved within it
// and every branch of a union looked in; where Matter can't tell what
// applies to a value, the whole value is masked.

import type { JsonValue } from "../sdk/json.ts";

/** What a masked value reads as. */
export const MASKED = "••••••";
/** The most values a card lists, and the most characters of each. */
const MOST_FIELDS = 40;
const LONGEST_VALUE = 2_000;

/** One value of the input, by its path in it. */
export interface ShownField {
  readonly name: string;
  readonly value: string;
  readonly masked?: true;
  /** A value whose key is `path`, as a file's: listed first, and the card
   * shows it whole. */
  readonly path?: true;
  /** The title the quark's schema gives the value, shown beside its `name`,
   * never in its place (`titleOf`). */
  readonly title?: string;
}

/** The key whose value the card shows first and whole: where a file goes or
 * comes from, as quarks name it. */
const PATH_KEY = "path";

type Schema = Readonly<Record<string, unknown>>;
/** The schemas that apply at one place in the input, or none Matter can read. */
type Applying = readonly Schema[] | "unknown";

/** Keywords that apply schemas by conditions Matter doesn't evaluate. */
const CONDITIONAL = ["if", "then", "else", "dependentSchemas", "$dynamicRef", "$recursiveRef"];

const isSchema = (value: unknown): value is Schema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The schema a local reference names (`#`, `#/$defs/Name`), if it names one. */
function referenced(root: unknown, ref: string): unknown {
  if (ref === "#") return root;
  if (!ref.startsWith("#/")) return undefined;
  let at: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const key = decodeURIComponent(raw).replaceAll("~1", "/").replaceAll("~0", "~");
    if (!isSchema(at) && !Array.isArray(at)) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}

/** Every schema `schemas` apply at one place: references followed, and each
 * branch of `allOf`, `anyOf` and `oneOf` taken, since any may be the one. */
function expanded(root: unknown, schemas: readonly unknown[]): Applying {
  const all: Schema[] = [];
  const seen = new Set<unknown>();
  const pending = [...schemas];
  while (pending.length) {
    const schema = pending.pop();
    // `true`, `false` and nothing say nothing of a value.
    if (schema === undefined || typeof schema === "boolean") continue;
    if (!isSchema(schema)) return "unknown";
    if (seen.has(schema)) continue;
    seen.add(schema);
    if (CONDITIONAL.some((keyword) => keyword in schema)) return "unknown";
    if (schema.$ref !== undefined) {
      const target = typeof schema.$ref === "string" ? referenced(root, schema.$ref) : undefined;
      if (target === undefined) return "unknown";
      pending.push(target);
    }
    for (const keyword of ["allOf", "anyOf", "oneOf"]) {
      const branches = schema[keyword];
      if (branches === undefined) continue;
      if (!Array.isArray(branches)) return "unknown";
      pending.push(...branches);
    }
    all.push(schema);
  }
  return all;
}

/** What applies to the property `key` of an object under `schemas`: its
 * named schema and every pattern its key matches, else the additional one. */
function property(schemas: readonly Schema[], key: string): unknown[] | "unknown" {
  const applying: unknown[] = [];
  for (const schema of schemas) {
    // A named property and every pattern its key matches apply alike.
    const named = isSchema(schema.properties) ? schema.properties[key] : undefined;
    if (named !== undefined) applying.push(named);
    let matched = named !== undefined;
    if (isSchema(schema.patternProperties))
      for (const [pattern, each] of Object.entries(schema.patternProperties)) {
        try {
          if (!new RegExp(pattern, "u").test(key)) continue;
        } catch {
          return "unknown";
        }
        matched = true;
        applying.push(each);
      }
    if (!matched && schema.additionalProperties !== undefined)
      applying.push(schema.additionalProperties);
  }
  return applying;
}

/** What applies to the item `index` of an array under `schemas`. */
function item(schemas: readonly Schema[], index: number): unknown[] {
  return schemas.flatMap((schema) => {
    if (Array.isArray(schema.prefixItems) && index < schema.prefixItems.length)
      return [schema.prefixItems[index]];
    if (Array.isArray(schema.items))
      return [index < schema.items.length ? schema.items[index] : schema.additionalItems];
    return schema.items === undefined ? [] : [schema.items];
  });
}

const said = (value: JsonValue) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const points = Array.from(text);
  return points.length > LONGEST_VALUE ? `${points.slice(0, LONGEST_VALUE - 1).join("")}…` : text;
};

/** The longest title shown beside a value's name: a label, which never
 * crowds the value it names out of the card. */
const LONGEST_TITLE = 80;

/** What a title shown on the card may not hold: control and format
 * characters (bidi controls among them), line and paragraph separators, and
 * every space but the plain one, any of which could make it read as another
 * field or move what is beside it. */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|(?! )\p{Zs}/u;

/** The one title the schemas at a place give it, if they agree on one that
 * is plain text of at most `LONGEST_TITLE` characters; otherwise none. It is
 * the quark's words, so the card shows it only beside the value's own key. */
function titleOf(schemas: readonly Schema[]): string | undefined {
  const titles = new Set(
    schemas.flatMap((each) => (typeof each.title === "string" ? [each.title.trim()] : [])),
  );
  const [title] = titles;
  return titles.size === 1 &&
    title &&
    !UNSHOWN.test(title) &&
    Array.from(title).length <= LONGEST_TITLE
    ? title
    : undefined;
}

/** `input` as the card lists it, under its tool's input `schema`. */
export function shownInput(input: JsonValue | undefined, schema: unknown): ShownField[] {
  const fields: ShownField[] = [];
  /** `step` is the value's key in its object, or its place in its array. */
  const walk = (
    value: JsonValue,
    applying: unknown[] | "unknown",
    parent: string,
    step: { key: string } | { index: number } | undefined,
  ) => {
    if (fields.length >= MOST_FIELDS) return;
    const schemas = applying === "unknown" ? "unknown" : expanded(schema, applying);
    const own = step === undefined ? "" : "index" in step ? `${step.index + 1}` : step.key;
    const name = parent && own ? `${parent}.${own}` : own;
    // A value Matter can't place, or one any schema marks, is masked whole.
    if (schemas === "unknown" || schemas.some((each) => each.writeOnly === true)) {
      fields.push({ name, value: MASKED, masked: true });
      return;
    }
    if (Array.isArray(value)) {
      for (const [index, each] of value.entries())
        walk(each, item(schemas, index), name, { index });
      return;
    }
    if (typeof value === "object" && value !== null) {
      for (const [key, each] of Object.entries(value))
        walk(each, property(schemas, key), name, { key });
      return;
    }
    const path = step !== undefined && "key" in step && step.key === PATH_KEY;
    const title = titleOf(schemas);
    fields.push({
      name,
      value: said(value),
      ...(path ? { path: true as const } : {}),
      ...(title ? { title } : {}),
    });
  };
  if (input === undefined) return fields;
  walk(input, [schema], "", undefined);
  // Where it goes first, whatever order the agent sent its fields in.
  return [...fields.filter((field) => field.path), ...fields.filter((field) => !field.path)];
}
