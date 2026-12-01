import { mapJsonSchema } from "./json-schema-walk.ts";

// Both validators accept extensions, as JSON Schema does. These keywords
// change validation between dialects even when both meta-schemas accept them.
const DIALECT_SPECIFIC = new Set([
  "additionalItems",
  "dependencies",
  "prefixItems",
  "dependentRequired",
  "dependentSchemas",
  "unevaluatedItems",
  "unevaluatedProperties",
  "minContains",
  "maxContains",
  "$dynamicRef",
  "$dynamicAnchor",
]);
/** Refuse the representations engines and the host read differently. This
 * walk is also safe on startup: dialect validation belongs to the build. */
export function toolSchemaProblem(
  schema: Record<string, unknown>,
  path: string,
): string | undefined {
  let difference: string | undefined;
  mapJsonSchema(schema, (node, at) => {
    if (Array.isArray(node.items))
      difference ??= `${path}${at}/items is a positional tuple; use an object with named fields`;
    for (const key of Object.keys(node))
      if (DIALECT_SPECIFIC.has(key))
        difference ??= `${path}${at}/${key} is read differently by Draft-07 and 2020-12`;
    return node;
  });
  return difference;
}
