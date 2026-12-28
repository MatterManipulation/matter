import * as Schema from "effect/Schema";
// Not in `schedules.ts`: the window loads that, and holds no Effect Schema until Effect is a module it shares.
import { AGENT_MESSAGE_MAX } from "./agents.ts";
import { clockParts, WEEKDAYS } from "./schedules.ts";
/** How a schedule runs: once, at a day and time; on chosen days at a time
 * of day (every day is all seven); every few hours; or, for a check alone,
 * which costs no agent's turn, every few minutes. Days and times are the
 * computer's clock's. */
export const scheduleRepeatSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("once"),
    at: Schema.String.check(
      Schema.makeFilter((at) => clockParts(at) !== undefined, {
        message: "A day and time on the clock, as YYYY-MM-DDTHH:MM",
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("days"),
    days: Schema.mutable(Schema.Array(Schema.Literals(WEEKDAYS)))
      .check(Schema.isMinLength(1))
      .check(
        Schema.makeFilter(
          (days) => days.join() === WEEKDAYS.filter((day) => days.includes(day)).join(),
          { message: "Each day once, in the week's order" },
        ),
      ),
    hour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
    minute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 59 })),
  }),
  Schema.Struct({
    kind: Schema.Literal("hours"),
    every: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 168 })),
  }),
  Schema.Struct({
    kind: Schema.Literal("minutes"),
    every: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 59 })),
  }),
]);
export type ScheduleRepeat = typeof scheduleRepeatSchema.Type;

/** What the person sets a schedule to: the message it sends as theirs, how
 * it repeats, and whether it is on. */
export const scheduleDraftSchema = Schema.Struct({
  text: Schema.String.check(
    Schema.makeFilter((text) => text.trim() !== "", { message: "A schedule sends some words" }),
    // Last: a description added later goes on the last check, and only one JSON
    // Schema knows carries it to agents.
    Schema.isMaxCodePoints(AGENT_MESSAGE_MAX),
  ),
  repeat: scheduleRepeatSchema,
  on: Schema.Boolean,
});
export type ScheduleDraft = typeof scheduleDraftSchema.Type;
