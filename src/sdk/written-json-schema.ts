import * as Schema from "effect/Schema";
import type { JsonValue } from "./json.ts";

/** Any JSON value, said as its shape, which a quark's build can carry and its
 * state keep: `Schema.Json` is a value of its own kind to the build. */
export const writtenJsonSchema: Schema.Codec<JsonValue> = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
  Schema.Array(Schema.suspend((): Schema.Codec<JsonValue> => writtenJsonSchema)),
  Schema.Record(
    Schema.String,
    Schema.suspend((): Schema.Codec<JsonValue> => writtenJsonSchema),
  ),
]);
