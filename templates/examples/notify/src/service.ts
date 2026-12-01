import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const Reminder = Schema.Struct({
  title: Schema.NonEmptyString.check(Schema.isMaxCodePoints(120)),
  at: Schema.String,
});
export type Reminder = typeof Reminder.Type;
export const Reminders = defineService("reminders", {
  state: Schema.Struct({ due: Schema.Array(Reminder) }),
  remind: {
    input: {
      title: Reminder.fields.title,
      inMinutes: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 525600 })),
    },
    output: Reminder,
    tool: {
      title: "Set a reminder",
      description: "Reminds the person in `inMinutes` minutes; answers `{title, at}`.",
    },
  },
});
