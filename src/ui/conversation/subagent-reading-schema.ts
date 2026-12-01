import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const input = Schema.Struct({ prompt: Schema.NonEmptyString });
export const subagentInput = (value: unknown) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(input)(value));
