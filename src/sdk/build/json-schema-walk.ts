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

/** Walk schema positions only: a default, example or const may itself contain
 * objects named items or properties, and must keep its literal value. */
export function mapJsonSchema(
  schema: unknown,
  visit: (schema: Record<string, unknown>, path: string) => Record<string, unknown>,
  path = "",
): unknown {
  if (!record(schema)) return schema;
  const mapped = Object.fromEntries(
    Object.entries(schema).map(([key, value]) => {
      const at = `${path}/${pointer(key)}`;
      if ((NAMED.has(key) || key === "dependencies") && record(value))
        return [
          key,
          Object.fromEntries(
            Object.entries(value).map(([name, child]) => [
              name,
              mapJsonSchema(child, visit, `${at}/${pointer(name)}`),
            ]),
          ),
        ];
      if (NESTED.has(key))
        return [
          key,
          Array.isArray(value)
            ? value.map((child, index) => mapJsonSchema(child, visit, `${at}/${index}`))
            : mapJsonSchema(value, visit, at),
        ];
      return [key, value];
    }),
  );
  return visit(mapped, path);
}
