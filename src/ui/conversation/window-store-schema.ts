import * as Schema from "effect/Schema";

/** A storage boundary compiles its strict decoder once for reads and writes. */
export const windowDecoder = <T>(schema: Schema.Codec<T>) =>
  Schema.decodeUnknownSync(schema, { onExcessProperty: "error" });
