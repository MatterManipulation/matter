import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import { toolSchemaProblem } from "./tool-json-schema.ts";

const dialects = [
  [
    "2020-12",
    "https://json-schema.org/draft/2020-12/schema",
    new Ajv2020({ strict: false, allErrors: true, addUsedSchema: false }),
  ],
  [
    "Draft-07",
    "http://json-schema.org/draft-07/schema#",
    new Ajv({ strict: false, allErrors: true, addUsedSchema: false }),
  ],
] as const;

/** The build checks the dialects engines and the host use. Runtime package
 * reads need only the structural check: the build and package epoch own this. */
export function validateToolSchema(
  schema: Record<string, unknown>,
  path: string,
): string | undefined {
  const difference = toolSchemaProblem(schema, path);
  if (difference) return difference;
  // Engines choose their dialect themselves; a package's label can't change it.
  const { $schema: _dialect, ...shape } = schema;
  for (const [name, meta, ajv] of dialects) {
    try {
      // validateSchema chooses the dialect from $schema. Validate against
      // each meta-schema explicitly, keeping the label itself checked too.
      if (!ajv.validate(meta, schema)) {
        const error = ajv.errors?.[0];
        return `${path}${error?.instancePath ?? ""} is invalid JSON Schema ${name}: ${error?.message}`;
      }
      ajv.compile(shape);
    } catch (error) {
      return `${path} can't compile as JSON Schema ${name}: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      ajv.removeSchema(shape);
    }
  }
  return undefined;
}
