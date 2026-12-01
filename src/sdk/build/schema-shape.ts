import { SCHEMA_ANNOTATIONS } from "./schema-annotations.ts";

/** Keywords whose value is a schema, an array of schemas, or schemas by name. */
const SUBSCHEMA = new Set([
  "items",
  "additionalItems",
  "additionalProperties",
  "contains",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
  "allOf",
  "anyOf",
  "oneOf",
]);
const SUBSCHEMAS_BY_NAME = new Set(["properties", "patternProperties", "definitions", "$defs"]);
/** Keywords whose array is a set: its order says nothing. */
const SETS = new Set(["required", "enum", "type"]);

/** A reference to one of a schema's definitions, by its name. */
const DEFINITION_REF = /^#\/definitions\/([^/]+)$/;

/** What a schema takes or holds, as JSON Schema without what changes
 * nothing: no annotations, sets in one order, and its definitions named `d0`,
 * `d1`, … in the order a walk meets their references, keywords and names in
 * sorted order, leaving out any nothing references, so neither the names an
 * emitter gave them nor field order shows. Two schemas of one shape take, or answer, the same values. */
export function schemaShape(schema: unknown): unknown {
  const shaped = withoutAnnotations(schema);
  if (typeof shaped !== "object" || shaped === null || Array.isArray(shaped)) return shaped;
  const { definitions, ...root } = shaped as Record<string, unknown>;
  const defined =
    typeof definitions === "object" && definitions !== null
      ? (definitions as Record<string, unknown>)
      : {};
  const found: string[] = [];
  const rename = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(rename);
    if (typeof node !== "object" || node === null) return node;
    const record = node as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((keyword) => {
          const value = record[keyword];
          const name =
            keyword === "$ref" && typeof value === "string"
              ? DEFINITION_REF.exec(value)?.[1]
              : undefined;
          if (name !== undefined && Object.hasOwn(defined, name)) {
            if (!found.includes(name)) found.push(name);
            return [keyword, `#/definitions/d${found.indexOf(name)}`];
          }
          if (SUBSCHEMA.has(keyword)) return [keyword, rename(value)];
          if (SUBSCHEMAS_BY_NAME.has(keyword) && typeof value === "object" && value !== null) {
            const named = value as Record<string, unknown>;
            return [
              keyword,
              Object.fromEntries(
                Object.keys(named)
                  .sort()
                  .map((each) => [each, rename(named[each])]),
              ),
            ];
          }
          return [keyword, value];
        }),
    );
  };
  const renamed = rename(root) as Record<string, unknown>;
  // Each definition renamed may meet another, which joins `found` as it goes.
  const ordered: Record<string, unknown> = {};
  for (let at = 0; at < found.length; at++)
    ordered[`d${at}`] = rename(defined[found[at] as string]);
  return found.length ? { ...renamed, definitions: ordered } : renamed;
}

/** `schema` without annotations, and with its sets in one order. */
function withoutAnnotations(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutAnnotations);
  if (typeof schema !== "object" || schema === null) return schema;
  return Object.fromEntries(
    Object.entries(schema).flatMap(([keyword, value]: [string, unknown]) => {
      if (keyword === "$schema" || SCHEMA_ANNOTATIONS.has(keyword)) return [];
      if (SUBSCHEMA.has(keyword)) return [[keyword, withoutAnnotations(value)]];
      if (SUBSCHEMAS_BY_NAME.has(keyword) && typeof value === "object" && value !== null)
        return [
          [
            keyword,
            Object.fromEntries(
              Object.entries(value).map(([name, sub]: [string, unknown]) => [
                name,
                withoutAnnotations(sub),
              ]),
            ),
          ],
        ];
      if (SETS.has(keyword) && Array.isArray(value))
        return [
          [keyword, [...value].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))],
        ];
      return [[keyword, value]];
    }),
  );
}
