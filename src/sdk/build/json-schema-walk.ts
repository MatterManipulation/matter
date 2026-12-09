const NAMED = new Set([
  "properties",
  "patternProperties",
  "definitions",
  "$defs",
  "dependentSchemas",
]);
const NESTED = new Set([
  "items",
  "additionalItems",
  "additionalProperties",
  "propertyNames",
  "contains",
  "prefixItems",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "if",
  "then",
  "else",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contentSchema",
]);
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const pointer = (name: string) => name.replaceAll("~", "~0").replaceAll("/", "~1");

/** Whether `key` is a JSON Schema keyword whose value holds subschemas rather
 * than literal data (`default`, `const`, `enum`, `required`). */
export const isSchemaKeyword = (key: string): boolean =>
  NAMED.has(key) || key === "dependencies" || NESTED.has(key);

/** Walk schema positions only: a default, example or const may itself contain
 * objects named items or properties, and must keep its literal value. */
export function mapJsonSchema(
  schema: unknown,
  visit: (schema: Record<string, unknown>, path: string) => Record<string, unknown>,
  path = "",
  options?: { readonly sorted?: boolean },
): unknown {
  if (!record(schema)) return schema;
  const entries = options?.sorted
    ? Object.keys(schema)
        .sort()
        .map((key) => [key, schema[key]] as const)
    : Object.entries(schema);
  const mapped = Object.fromEntries(
    entries.map(([key, value]) => {
      const at = `${path}/${pointer(key)}`;
      if ((NAMED.has(key) || key === "dependencies") && record(value)) {
        const childEntries = options?.sorted
          ? Object.keys(value)
              .sort()
              .map((name) => [name, value[name]] as const)
          : Object.entries(value);
        return [
          key,
          Object.fromEntries(
            childEntries.map(([name, child]) => [
              name,
              mapJsonSchema(child, visit, `${at}/${pointer(name)}`, options),
            ]),
          ),
        ];
      }
      if (NESTED.has(key))
        return [
          key,
          Array.isArray(value)
            ? value.map((child, index) => mapJsonSchema(child, visit, `${at}/${index}`, options))
            : mapJsonSchema(value, visit, at, options),
        ];
      return [key, value];
    }),
  );
  return visit(mapped, path);
}
