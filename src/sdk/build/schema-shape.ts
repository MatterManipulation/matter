import { mapJsonSchema } from "./json-schema-walk.ts";
import { SCHEMA_ANNOTATIONS } from "./schema-annotations.ts";

/** Keywords whose array is a set: its order says nothing. */
const SETS = new Set(["required", "enum", "type"]);

/** A reference to one of a schema's definitions (Draft 2020-12 `$defs` or
 * Draft-07 `definitions`), by its name. */
const DEFINITION_REF = /^#\/(\$defs|definitions)\/([^/]+)$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What a schema takes or holds, as JSON Schema without what changes
 * nothing: no annotations, sets in one order, and its definitions named `d0`,
 * `d1`, … in the order a walk meets their references, keywords and names in
 * sorted order, leaving out any nothing references, so neither the names an
 * emitter gave them nor field order shows. Two schemas of one shape take, or
 * answer, the same values. */
export function schemaShape(schema: unknown): unknown {
  const shaped = mapJsonSchema(
    schema,
    (node) =>
      Object.fromEntries(
        Object.entries(node).flatMap(([keyword, value]) => {
          if (keyword === "$schema" || SCHEMA_ANNOTATIONS.has(keyword)) return [];
          if (SETS.has(keyword) && Array.isArray(value))
            return [
              [
                keyword,
                [...value].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
              ],
            ];
          return [[keyword, value]];
        }),
      ),
    "",
    { sorted: true },
  );
  if (!isRecord(shaped)) return shaped;
  const { definitions, $defs, ...root } = shaped;
  const sections: Readonly<Record<string, Record<string, unknown>>> = {
    ...(isRecord(definitions) ? { definitions } : {}),
    ...(isRecord($defs) ? { $defs } : {}),
  };
  const found: Array<readonly [section: string, name: string]> = [];
  const indexOf = (section: string, name: string): number => {
    const at = found.findIndex(([s, n]) => s === section && n === name);
    if (at !== -1) return at;
    found.push([section, name]);
    return found.length - 1;
  };
  const rename = (target: unknown): unknown =>
    mapJsonSchema(
      target,
      (node) => {
        const ref = node.$ref;
        if (typeof ref !== "string") return node;
        const match = DEFINITION_REF.exec(ref);
        const section = match?.[1];
        const name = match?.[2];
        if (section === undefined || name === undefined) return node;
        const pool = sections[section];
        if (!pool || !Object.hasOwn(pool, name)) return node;
        return { ...node, $ref: `#/$defs/d${indexOf(section, name)}` };
      },
      "",
      { sorted: true },
    );
  const renamed = rename(root) as Record<string, unknown>;
  // Each definition renamed may meet another, which joins `found` as it goes.
  const ordered: Record<string, unknown> = {};
  for (let at = 0; at < found.length; at++) {
    const entry = found[at];
    if (!entry) continue;
    const [section, name] = entry;
    ordered[`d${at}`] = rename(sections[section]?.[name]);
  }
  return found.length ? { ...renamed, $defs: ordered } : renamed;
}
