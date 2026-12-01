import * as Schema from "effect/Schema";

const block = Schema.StructWithRest(Schema.Struct({ type: Schema.String }), [
  Schema.Record(Schema.String, Schema.Unknown),
]);
const answer = Schema.StructWithRest(Schema.Struct({ content: Schema.Array(block) }), [
  Schema.Record(Schema.String, Schema.Unknown),
]);
/** MCP results retain extension fields on both the result and its content. */
export const parseToolAnswer = Schema.decodeUnknownSync(answer, { onExcessProperty: "error" });
