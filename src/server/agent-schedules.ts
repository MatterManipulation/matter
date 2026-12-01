import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Caller } from "../quark-host/callers.ts";
import { scheduleIdInput } from "../quark-host/matter-tools/asks.ts";
import type { ScheduleAsk, ScheduleAskReply } from "../quark-host/matter-tools.ts";
import { type ClockStyle, clockText } from "../sdk/clock.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { type ConfirmationInput, MATTER_REQUESTER } from "../sdk/confirmations.ts";
import { sameConversation } from "../sdk/conversations.ts";
import { callLine } from "../sdk/described-call.ts";
import { problemOf } from "../sdk/errors.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { repeatText, type ScheduleView, scheduleName } from "../sdk/schedules.ts";
import type { ScheduleDraft, ScheduleRepeat } from "../sdk/schedules-schema.ts";
import { isThrown } from "../unmoved.ts";
import { type AskContext, personDecides } from "./agent-asks.ts";
import { envelopeOf } from "./agent-envelope.ts";
import { clockReading } from "./schedule-times.ts";
import { Scheduler, SchedulerPorts } from "./scheduler.ts";
import { ScheduleFixed } from "./scheduler-failures.ts";

/** Matter's card for an agent's schedule: exactly the message it sends and
 * when, in the words the person's own form uses. */
export function scheduleCard(
  ask: "add" | "remove",
  { text, repeat, on = true }: Pick<ScheduleView, "text" | "repeat"> & { on?: boolean },
  clock: ClockStyle,
): ConfirmationInput {
  // One added paused says so: it runs nothing until the person turns it on.
  const paused = ask === "add" && !on;
  return {
    title: ask === "add" ? "Add a schedule?" : "Remove a schedule?",
    ...(ask === "add"
      ? {
          summary: paused
            ? "Matter sends this to the agent as your message once you turn it on."
            : "Matter sends this to the agent as your message.",
        }
      : {}),
    rows: [
      { label: "When", value: repeatText(repeat, clock) },
      ...(paused ? [{ label: "Starts", value: "Paused, until you turn it on" }] : []),
    ],
    details: { label: "Message", items: [{ body: text }] },
    confirmLabel: ask === "add" ? "Add" : "Remove",
  };
}

/** Whether two drafts say the same: message, repeat and switch. */
const sameDraft = (a: ScheduleDraft, b: ScheduleDraft) =>
  a.text === b.text && a.on === b.on && JSON.stringify(a.repeat) === JSON.stringify(b.repeat);

/** Matter's card for an agent's change of a schedule: what changes, beside
 * what it was, in the words the person's own form uses. Only the switch
 * changing reads as a pause or a resume. */
function scheduleChangeCard(
  was: Pick<ScheduleView, "text" | "on"> & { repeat: ScheduleRepeat },
  next: ScheduleDraft,
  clock: ClockStyle,
): ConfirmationInput {
  const reworded = was.text !== next.text;
  const repeated = JSON.stringify(was.repeat) !== JSON.stringify(next.repeat);
  const switched = was.on !== next.on;
  const when = repeatText(next.repeat, clock);
  const before =
    was.repeat.kind === "days" &&
    next.repeat.kind === "days" &&
    JSON.stringify(was.repeat.days) === JSON.stringify(next.repeat.days)
      ? clockText(new Date(2000, 0, 1, was.repeat.hour, was.repeat.minute), clock)
      : repeatText(was.repeat, clock);
  const [title, confirmLabel] =
    reworded || repeated
      ? ["Change a schedule?", "Change"]
      : next.on
        ? ["Resume a schedule?", "Resume"]
        : ["Pause a schedule?", "Pause"];
  return {
    title,
    rows: [
      {
        label: "When",
        value: repeated ? `${when} (was ${before})` : when,
      },
      ...((reworded || repeated) && switched
        ? [{ label: "Then", value: next.on ? "On" : "Paused" }]
        : []),
    ],
    details: {
      label: "Message",
      items: reworded
        ? [
            { title: "Now", body: next.text },
            { title: "Was", body: was.text },
          ]
        : [{ body: next.text }],
    },
    confirmLabel,
  };
}

/**
 * An agent's schedule tools as main answers them, always in the agent's own
 * conversation: listing its schedules and running one now, and adding,
 * changing or removing one once the person accepts Matter's card. What the card showed is what is saved: an
 * agent's record made again meanwhile refuses the new schedule, and a
 * schedule the person changed meanwhile stays.
 */
/** The agent's own conversation has no schedule under this ID. */
class NoSuchSchedule extends matterFailure<NoSuchSchedule>()("SCHEDULE_NOT_FOUND", {
  message: "This conversation has no schedule with that id.",
  guidance: "Open this conversation's schedules again.",
  agentGuidance: `List them with ${MATTER_TOOLS.schedules}.`,
}) {}

/** The schedules of the asking agent's own conversation. */
const ownOf = (request: ScheduleAsk) =>
  Effect.map(
    Scheduler.use((scheduler) => scheduler.views),
    (views) => views.filter((view) => sameConversation(view.conversation, request.conversation)),
  );

/**
 * An agent's ask of its own conversation's schedules: list them, add one or
 * remove one, the last two on the person's card in Matter's words and times,
 * and done exactly as the card showed them. A failure is answered as the
 * agent reads it.
 */
export const agentSchedules = Effect.fn("AgentSchedules.ask")(function* (
  request: ScheduleAsk,
  context: AskContext & { readonly clock: ClockStyle },
) {
  return yield* answerOf(request, context).pipe(
    Effect.catch((error) =>
      Effect.sync(
        (): ScheduleAskReply =>
          envelopeOf(problemOf(isThrown(error) ? error.error : error), "SCHEDULE_FAILED"),
      ),
    ),
  );
});

const answerOf = Effect.fn("AgentSchedules.answer")(function* (
  request: ScheduleAsk,
  context: AskContext & { readonly clock: ClockStyle },
) {
  const scheduler = yield* Scheduler;
  switch (request.action) {
    case "list": {
      const zone = yield* SchedulerPorts.use((ports) => ports.zone);
      return {
        ok: true as const,
        schedules: (yield* ownOf(request)).map(({ id, text, repeat, on, next, last }) => ({
          name: scheduleName(text),
          id,
          text,
          repeat: repeat.kind === "reset" ? { kind: "reset" as const } : repeat,
          on,
          ...(next !== undefined ? { next: clockReading(next, zone) } : {}),
          ...(last?.outcome === "skipped" ? { skipped: last.reason } : {}),
        })),
      };
    }
    case "add": {
      const { text, repeat, on = true } = request;
      const refusal = yield* personDecides(
        scheduleCard("add", { text, repeat, on }, context.clock),
        "this schedule",
        MATTER_REQUESTER,
        context,
      );
      if (refusal) return refusal;
      // Exactly the message and repeat the card showed.
      const id = yield* scheduler.add(request.conversation, { text, repeat, on });
      return { ok: true as const, name: scheduleName(text), added: id };
    }
    case "change": {
      // Only a schedule of the agent's own conversation, refused before the person is asked.
      const schedule = (yield* ownOf(request)).find((view) => view.id === request.id);
      if (!schedule) return yield* new NoSuchSchedule({});
      if (schedule.repeat.kind === "reset") return yield* new ScheduleFixed({});
      const next: ScheduleDraft = {
        text: request.text ?? schedule.text,
        repeat: request.repeat ?? schedule.repeat,
        on: request.on ?? schedule.on,
      };
      const shown = { text: schedule.text, repeat: schedule.repeat, on: schedule.on };
      // Nothing changes: nothing to ask.
      if (sameDraft(next, shown))
        return { ok: true as const, name: scheduleName(next.text), changed: schedule.id };
      const refusal = yield* personDecides(
        scheduleChangeCard(shown, next, context.clock),
        "this change",
        MATTER_REQUESTER,
        context,
      );
      if (refusal) return refusal;
      // Exactly what the card showed, over exactly what it showed it was.
      yield* scheduler.update(schedule.id, next, shown);
      return { ok: true as const, name: scheduleName(next.text), changed: schedule.id };
    }
    case "run": {
      // Unasked: its message is one the person approved, and no schedule changes.
      const schedule = (yield* ownOf(request)).find((view) => view.id === request.id);
      if (!schedule) return yield* new NoSuchSchedule({});
      const last = yield* scheduler.runNow(schedule.id);
      return last.outcome === "sent"
        ? { ok: true as const, name: scheduleName(schedule.text), sent: schedule.id }
        : { ok: true as const, skipped: last.reason };
    }
    case "remove": {
      // Only a schedule of the agent's own conversation, refused before the person is asked.
      const schedule = (yield* ownOf(request)).find((view) => view.id === request.id);
      if (!schedule) return yield* new NoSuchSchedule({});
      const refusal = yield* personDecides(
        scheduleCard("remove", schedule, context.clock),
        "removing this schedule",
        MATTER_REQUESTER,
        context,
      );
      if (refusal) return refusal;
      yield* scheduler.remove(schedule.id, schedule);
      return { ok: true as const, name: scheduleName(schedule.text), removed: schedule.id };
    }
  }
});

/** A run-now approval names only a schedule of the stamped caller's own conversation. */
export function scheduleRunLine(
  input: string | undefined,
  caller: Caller | undefined,
  schedules: readonly ScheduleView[],
): string | undefined {
  if (caller?.kind !== "agent") return undefined;
  const decoded = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.fromJsonString(scheduleIdInput))(input),
  );
  const schedule =
    decoded &&
    schedules.find(
      (view) => view.id === decoded.id && sameConversation(view.conversation, caller.conversation),
    );
  return schedule ? callLine`Run “${scheduleName(schedule.text)}” now` : undefined;
}
