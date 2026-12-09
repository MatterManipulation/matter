import { Ajv, type ValidateFunction } from "ajv";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

/** Keywords JSON Schema can't read as the quark's own schema does: a regex
 * keeps no flags (`/abc/i` is written `"abc"`), a format is another
 * validator's reading of it, and a multiple is taken by dividing floats. The
 * quark's own decoding, which every input goes through, decides them. */
const LEFT_TO_THE_QUARK = new Set(["pattern", "format", "multipleOf"]);
/** Keywords holding subschemas by name: their keys are names, not keywords. */
const NAMED = new Set(["properties", "patternProperties", "definitions", "$defs"]);
/** Keywords holding a subschema, or a list of them. */
const NESTED = new Set([
  "items",
  "additionalItems",
  "additionalProperties",
  "propertyNames",
  "contains",
  "anyOf",
  "allOf",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `schema` without what is left to the quark. "Exactly one of" goes too:
 * without a pattern, two branches may fit what only one of them would. */
function checkable(schema: unknown): unknown {
  if (!isRecord(schema)) return schema;
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (LEFT_TO_THE_QUARK.has(key)) continue;
    if (key === "oneOf") kept.anyOf = Array.isArray(value) ? value.map(checkable) : value;
    else if (NAMED.has(key) && isRecord(value))
      kept[key] = Object.fromEntries(
        Object.entries(value).map(([name, sub]) => [name, checkable(sub)]),
      );
    else if (NESTED.has(key))
      kept[key] = Array.isArray(value) ? value.map(checkable) : checkable(value);
    else kept[key] = value;
  }
  return kept;
}

/** How many compiled schemas a check holds before it starts again: a quark
 * changed and installed again and again would otherwise keep every schema
 * it ever declared compiled, here and in Ajv's own cache. */
export const SCHEMAS_HELD = 256;

/**
 * Checks what an agent or another quark sends against the JSON Schema a
 * quark's tool, view or method declares, before the quark sees it, as JSON
 * Schema writes it: a value the quark's schema would transform into shape (a
 * number written as text) is refused unless it fits the type written, and
 * what JSON Schema reads differently is left to the quark. All problems at once, each schema compiled
 * once while it is held. A problem names the value as the agent calls it
 * ("input must have required property 'id'"), never the validator's "data".
 */
// Ajv counts a string's length in code points, as the schemas' own checks do.
const freshAjv = () =>
  new Ajv({
    strict: false,
    validateSchema: false,
    allErrors: true,
    // Validators are cached by the schema's content here; Ajv keeping each
    // root by its $id would refuse an updated schema with the same $id.
    addUsedSchema: false,
  });

export class JsonCheck {
  private ajv = freshAjv();
  private compiled = new Map<string, ValidateFunction>();

  /** How many compiled schemas it holds: at most `SCHEMAS_HELD`. */
  get held(): number {
    return this.compiled.size;
  }

  /** What is wrong with `value`, or undefined when it fits. A schema that
   * doesn't compile throws: that is the declaring package's fault. */
  problem(schema: object, value: unknown, name: string): string | undefined {
    const key = JSON.stringify(schema);
    let validate = this.compiled.get(key);
    if (!validate) {
      // Clearing the map alone frees nothing: Ajv's own cache holds each too.
      if (this.compiled.size === SCHEMAS_HELD) {
        this.compiled.clear();
        this.ajv = freshAjv();
      }
      validate = this.ajv.compile(checkable(schema) as object);
      this.compiled.set(key, validate);
    }
    return validate(value) ? undefined : this.ajv.errorsText(validate.errors, { dataVar: name });
  }
}

/** One shared JSON Schema validator cache for the host's router, slot
 * lifecycle, window watches, and Matter's tools. */
export class HostJsonCheck extends Context.Service<HostJsonCheck, JsonCheck>()(
  "@matter/JsonCheck",
) {
  static readonly layer: Layer.Layer<HostJsonCheck> = Layer.sync(
    HostJsonCheck,
    () => new JsonCheck(),
  );
}
