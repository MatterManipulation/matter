import * as Effect from "effect/Effect";
import { matterFailure } from "../sdk/coded-error.ts";
import type { ScheduleRepeat } from "../sdk/schedules-schema.ts";

export class SchedulePast extends matterFailure<SchedulePast>()("SCHEDULE_PAST", {
  message: "This time has already passed.",
  guidance: "Pick a day and time still to come.",
}) {}

/** Continue at reset, for a limit that has reset already. */
export class LimitResetPast extends matterFailure<LimitResetPast>()("SCHEDULE_PAST", {
  message: "Its limit has already reset.",
  guidance: "Send a message to go on.",
}) {}

export class AgentReplaced extends matterFailure<AgentReplaced>()("AGENT_REPLACED", {
  message: "This conversation's agent is gone, or another was made under its name.",
  guidance: "Open the conversation again from its quark.",
}) {}

export class ScheduleExists extends matterFailure<ScheduleExists>()("SCHEDULE_EXISTS", {
  message: "It's already set to continue then.",
}) {}

export class ScheduleFixed extends matterFailure<ScheduleFixed>()("SCHEDULE_FIXED", {
  message: "Continue at reset can't be changed.",
  guidance: "Remove it instead.",
}) {}

export class ScheduleChanged extends matterFailure<ScheduleChanged>()("SCHEDULE_CHANGED", {
  message: "The schedule changed while the person was asked; it stays.",
  guidance: "List the schedules again, and ask again only if it is still wanted.",
}) {}

export class ScheduleNotFound extends matterFailure<ScheduleNotFound>()("SCHEDULE_NOT_FOUND", {
  message: "This schedule is no longer there.",
  guidance: "Open the schedules again to see them as they are.",
}) {}

export class ScheduleTooOften extends matterFailure<ScheduleTooOften>()("SCHEDULE_TOO_OFTEN", {
  message: "A message can go every hour at most.",
  agentGuidance: "Every few minutes is for a check: give script and uses.",
}) {}

export class ScheduleCheckOnce extends matterFailure<ScheduleCheckOnce>()("SCHEDULE_CHECK_ONCE", {
  message: "A check repeats.",
  agentGuidance: "For one time, add a message to yourself, with no script.",
}) {}

/** What a repeat is for: every few minutes a check alone, as each message is
 * an agent's turn, and once a message alone. */
export const refuseRepeat = (
  { kind }: ScheduleRepeat,
  check: boolean,
): Effect.Effect<void, ScheduleTooOften | ScheduleCheckOnce> => {
  if (kind === "minutes" && !check) return Effect.fail(new ScheduleTooOften({}));
  if (kind === "once" && check) return Effect.fail(new ScheduleCheckOnce({}));
  return Effect.void;
};

/** An agent's run of a paused check of pages. */
export class CheckPaused extends matterFailure<CheckPaused>()("CHECK_PAUSED", {
  message: "This check is paused.",
  agentGuidance: "Its site is asked nothing till it is on again, which the person is asked first.",
}) {}

/** Run now while no run can be recorded first. */
export class SchedulesUnsaved extends matterFailure<SchedulesUnsaved>()("SCHEDULES_UNSAVED", {
  message: "Matter couldn't save its schedules, so it sent nothing.",
  guidance: "Try again in a minute.",
}) {}

/** A quark agent's run, for a quark no longer installed. */
export class ScheduledQuarkNotInstalled extends matterFailure<ScheduledQuarkNotInstalled>()(
  "QUARK_NOT_INSTALLED",
  { message: "This quark isn't installed." },
) {}
