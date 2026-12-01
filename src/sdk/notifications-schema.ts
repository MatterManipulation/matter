import * as Schema from "effect/Schema";
import { AGENT_ADDRESS_MAX, NOTIFICATION_LIMITS } from "./notifications.ts";
import { placeSchema } from "./places-schema.ts";

/** What a quark's backend tells the person, through `Person.notify`.
 * Main reads it again from the quark's process, so its shape is checked twice;
 * `place` is checked against the quark's installed views by the quark host. */
export const notificationSchema = Schema.Struct({
  /** One line that says what happened, e.g. "Report due in an hour". */
  title: Schema.Trim.check(Schema.isMinCodePoints(1)).check(
    Schema.isMaxCodePoints(NOTIFICATION_LIMITS.titleChars),
  ),
  /** More, when the title needs it. */
  body: Schema.optional(Schema.Trim.check(Schema.isMaxCodePoints(NOTIFICATION_LIMITS.bodyChars))),
  /** Where opening it takes the quark's window: one of its views and its
   * params; absent, the window where the person was in it last. */
  place: Schema.optional(placeSchema),
  /** A notification with the key of one the person hasn't seen yet replaces it. */
  key: Schema.optional(
    Schema.String.check(Schema.isMinCodePoints(1)).check(
      Schema.isMaxCodePoints(NOTIFICATION_LIMITS.keyChars),
    ),
  ),
});

/** What a quark tells an agent (`Agents.tell`). */
export const agentNoteSchema = Schema.Trim.check(Schema.isMinCodePoints(1)).check(
  Schema.isMaxCodePoints(1000),
);

// Not in `notifications.ts`: the window loads that, and holds no Effect Schema until Effect is a module it shares.
export const agentAddressSchema = Schema.String.check(
  Schema.isBetweenCodePoints(1, AGENT_ADDRESS_MAX),
);
