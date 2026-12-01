import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

export const Message = Schema.Struct({
  to: Schema.NonEmptyString,
  text: Schema.NonEmptyString.check(Schema.isMaxCodePoints(500)),
});
export const Sent = Schema.Struct({ ...Message.fields, at: Schema.String });

export const views = defineViews({
  sent: {
    title: "Sent message",
    card: {
      input: Message,
      result: Sent,
    },
  },
});
