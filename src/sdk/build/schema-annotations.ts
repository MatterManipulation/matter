import { mapJsonSchema } from "./json-schema-walk.ts";

/** Documentation and usage hints, never validation. Effect writes the first
 * six directly; custom exporters can also write $comment and deprecated.
 * Keep format and content* as constraints, as Effect's writer does. Dialect
 * and reference keywords are not annotations of a value. */
export const SCHEMA_ANNOTATIONS: ReadonlySet<string> = new Set([
  "title",
  "description",
  "default",
  "examples",
  "readOnly",
  "writeOnly",
  "$comment",
  "deprecated",
]);

/** A schema with what describes it set aside: what it accepts, and nothing else. */
const bare = (schema: unknown): unknown =>
  mapJsonSchema(schema, (node) =>
    Object.fromEntries(Object.entries(node).filter(([key]) => !SCHEMA_ANNOTATIONS.has(key))),
  );

/** One item schema for positions that accept the same values: theirs when
 * they also say the same, else without what describes them, since no one
 * description is true of every position. None when the positions differ in
 * what they accept: those are a positional tuple. */
export function commonItemSchema(schemas: readonly unknown[]): unknown {
  const [first] = schemas;
  const accepts = JSON.stringify(bare(first));
  if (schemas.some((schema) => JSON.stringify(bare(schema)) !== accepts)) return undefined;
  const said = JSON.stringify(first);
  return schemas.every((schema) => JSON.stringify(schema) === said) ? first : bare(first);
}
