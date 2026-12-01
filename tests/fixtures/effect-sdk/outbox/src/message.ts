import * as Schema from "effect/Schema";

/** A message as the method takes it and its card shows it. */
export const Message = Schema.Struct({
  to: Schema.NonEmptyString,
  text: Schema.NonEmptyString.check(Schema.isMaxCodePoints(500)),
});
export const Sent = Schema.Struct({ ...Message.fields, at: Schema.String });
