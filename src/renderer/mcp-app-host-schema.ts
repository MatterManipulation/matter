import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { urlSchema } from "../sdk/url-schema.ts";

const record = Schema.Record(Schema.String, Schema.Unknown);
const message = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
  method: Schema.String,
  params: Schema.optional(record),
});
const toolCall = Schema.Struct({ name: Schema.NonEmptyString, arguments: Schema.optional(record) });
const link = Schema.Struct({ url: urlSchema() });
const size = Schema.Struct({ height: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)) });
export const readAppMessage = (value: unknown) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(message)(value));
export const readAppSize = (value: unknown) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(size)(value));
export const parseAppToolCall = Schema.decodeUnknownSync(toolCall);
export const parseAppLink = Schema.decodeUnknownSync(link);
