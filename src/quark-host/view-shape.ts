import type { ManifestViews } from "../sdk/views.ts";

type JsonSchema = Readonly<Record<string, unknown>>;

/** A JSON Schema in short, as TypeScript writes its type: without its
 * descriptions and limits. */
function typeText(schema: JsonSchema): string {
  if (Array.isArray(schema.enum))
    return schema.enum.map((value) => JSON.stringify(value)).join("|");
  const either = (schema.anyOf ?? schema.oneOf) as readonly JsonSchema[] | undefined;
  if (either) return [...new Set(either.map(typeText))].join("|");
  if (schema.type === "array") {
    const item = typeText((schema.items ?? {}) as JsonSchema);
    return item.includes("|") ? `(${item})[]` : `${item}[]`;
  }
  if (schema.type !== "object") return String(schema.type ?? "any");
  const required = (schema.required ?? []) as readonly string[];
  const fields = Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>).map(
    ([name, field]) => `${name}${required.includes(name) ? "" : "?"}: ${typeText(field)}`,
  );
  const others = schema.additionalProperties;
  if (others !== false || schema.patternProperties)
    fields.push(`[key]: ${typeText((others || {}) as JsonSchema)}`);
  return `{${fields.join(", ")}}`;
}

/** Each view's params in short, by the view's name: what an agent needs to
 * open most places. */
export const viewsInShort = (views: ManifestViews): Record<string, string> =>
  Object.fromEntries(Object.entries(views).map(([name, { params }]) => [name, typeText(params)]));
