import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { clockReading, passed } from "../home/schedule-times.ts";
import type { Check } from "../home/schedules.ts";
import type { Caller } from "../quark-host/callers.ts";
import { sourcesOf } from "../quark-host/connectors.ts";
import {
  type ScheduleAsk,
  type ScheduleAskReply,
  type ScriptAsk,
  scheduleIdInput,
} from "../quark-host/matter-tools/asks.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { Scripts } from "../quark-host/scripts.ts";
import { pageAddress } from "../quark-host/web-page.ts";
import { type ClockStyle, clockText } from "../sdk/clock.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { type ConfirmationInput, MATTER_REQUESTER } from "../sdk/confirmations.ts";
import { sameConversation } from "../sdk/conversations.ts";
import { callLine } from "../sdk/described-call.ts";
import { problemOf } from "../sdk/errors.ts";
import type { JsonValue } from "../sdk/json.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import {
  connectorTitle,
  repeatText,
  type ScheduleView,
  scheduleName,
  sourceOf,
} from "../sdk/schedules.ts";
import type { ScheduleDraft, ScheduleRepeat } from "../sdk/schedules-schema.ts";
import { type AskContext, personDecides } from "./agent-asks.ts";
import { envelopeOf } from "./agent-envelope.ts";
import { callerOf, mendWords, Scheduler, SchedulerPorts } from "./scheduler.ts";
import { refuseRepeat, ScheduleFixed } from "./scheduler-failures.ts";

/** Matter's card for an agent's schedule: exactly the message it sends and
 * when, in the words the person's own form uses. */
export function scheduleCard(
  ask: "add" | "remove",
  {
    text,
    repeat,
    on = true,
    check,
  }: Pick<ScheduleView, "text" | "repeat" | "check"> & {
    on?: boolean;
  },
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
    details: { label: check ? "Checks" : "Message", items: [{ body: text }] },
    confirmLabel: ask === "add" ? "Add" : "Remove",
  };
}

/** Matter's card for a check: the name its agent gave it, and what Matter
 * itself knows of it, never that it is a script. */
function checkCard(
  { text, repeat }: Pick<ScheduleDraft, "text" | "repeat">,
  reads: readonly { readonly source?: string; readonly title: string }[],
  clock: ClockStyle,
  act: "Start" | "Restart" | "Change",
): ConfirmationInput {
  const often = repeatText(repeat, clock);
  const from = new Intl.ListFormat(clock.locale ?? "en", { type: "conjunction" }).format(
    reads.map(({ title }) => title),
  );
  return {
    title: `${act} “${scheduleName(text)}”?`,
    summary: `Checks ${from} ${often.charAt(0).toLowerCase()}${often.slice(1)} and tells you here when there's something new. It can't change anything.`,
    rows: [],
    // A page has no icon: nothing asks its site for one before the yes.
    reads: reads.flatMap(({ source }) => source ?? []),
    confirmLabel: act,
  };
}

/** Whether two drafts say the same: message, repeat and switch. */
const sameDraft = (a: ScheduleDraft, b: ScheduleDraft) =>
  a.text === b.text && a.on === b.on && JSON.stringify(a.repeat) === JSON.stringify(b.repeat);

/** Matter's card for an agent's change of a schedule: what changes, beside
 * what it was, in the words the person's own form uses. Only the switch
 * changing reads as a pause or a resume. */
function scheduleChangeCard(
  was: Pick<ScheduleView, "text" | "on" | "check"> & { repeat: ScheduleRepeat },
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
      label: was.check ? "Checks" : "Message",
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

/** When a schedule just set runs next, by the computer's clock. */
const nextOf = Effect.fnUntraced(function* (id: string) {
  const views = yield* Scheduler.use((scheduler) => scheduler.views);
  const next = views.find((view) => view.id === id)?.next;
  const zone = yield* SchedulerPorts.use((ports) => ports.zone);
  return next === undefined ? {} : { next: clockReading(next, zone) };
});

/**
 * An agent's schedule tools as main answers them, always in the agent's own
 * conversation: listing its schedules and running one now, and adding,
 * changing or removing one once the person accepts Matter's card. What the card showed is what is saved: an
 * agent's record made again meanwhile refuses the new schedule, and a
 * schedule the person changed meanwhile stays.
 */
export const agentSchedules = Effect.fn("AgentSchedules.ask")(function* (
  request: ScheduleAsk,
  context: AskContext & { readonly clock: ClockStyle },
) {
  return yield* answerOf(request, context).pipe(
    Effect.catch((error) =>
      Effect.sync((): ScheduleAskReply => envelopeOf(problemOf(error), "SCHEDULE_FAILED")),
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
      const own = yield* ownOf(request);
      const asked = own.filter(({ id }) => request.id === undefined || id === request.id);
      if (request.id !== undefined && !asked.length) return yield* new NoSuchSchedule({});
      const whole = request.id === undefined ? undefined : yield* scheduler.checkOf(request.id);
      return {
        ok: true as const,
        schedules: asked.map(({ id, text, repeat, on, next, last, check }) => ({
          name: scheduleName(text),
          id,
          text,
          repeat: repeat.kind === "reset" ? { kind: "reset" as const } : repeat,
          on,
          ...(next !== undefined ? { next: clockReading(next, zone) } : {}),
          // A check that finds nothing says it looked, and one whose time went that it ran.
          ...(last?.outcome === "sent" || last?.outcome === "checked"
            ? { [last.outcome]: clockReading(last.at, zone) }
            : {}),
          ...(last?.outcome === "skipped" ? { skipped: last.reason } : {}),
          ...(last?.outcome === "stopped" ? { stopped: last.detail } : {}),
          ...(whole
            ? {
                check: {
                  script: whole.script,
                  uses: whole.uses.map(({ quark: _quark, ...tool }) => tool),
                  last: whole.last,
                },
              }
            : check
              ? { check: true as const }
              : {}),
        })),
      };
    }
    case "add": {
      const { text, repeat, on = true } = request;
      yield* refuseRepeat(repeat, request.check !== undefined);
      const first = request.check && (yield* untriedPages(request.check, request));
      const before = first
        ? undefined
        : request.check && (yield* triedCheck(request.check, null, request));
      const asked = first ?? before?.check;
      const refusal = yield* personDecides(
        asked
          ? checkCard({ text, repeat }, yield* readsOf(asked), context.clock, "Start")
          : scheduleCard("add", { text, repeat, on }, context.clock),
        "this schedule",
        MATTER_REQUESTER,
        context,
      );
      if (refusal) return refusal;
      const tried = before ?? (request.check && (yield* triedCheck(request.check, null, request)));
      // Exactly the message and repeat the card showed.
      const id = yield* scheduler.add(request.conversation, { text, repeat, on }, tried?.check);
      return {
        ok: true as const,
        name: scheduleName(text),
        added: id,
        ...(yield* nextOf(id)),
        ...(first && tried ? { starts: tried.check.last } : {}),
        ...(tried?.wake === undefined ? {} : { found: tried.wake }),
      };
    }
    case "change": {
      // Only a schedule of the agent's own conversation, refused before the person is asked.
      const schedule = (yield* ownOf(request)).find((view) => view.id === request.id);
      if (!schedule) return yield* new NoSuchSchedule({});
      if (schedule.repeat.kind === "reset") return yield* new ScheduleFixed({});
      // A one-off whose time came and had its run is off for that alone: given
      // another, it runs. One paused before that time stays paused.
      const zone = yield* SchedulerPorts.use((ports) => ports.zone);
      const again =
        request.repeat !== undefined &&
        schedule.last !== undefined &&
        passed(schedule.repeat, schedule.last.at, zone);
      const next: ScheduleDraft = {
        text: request.text ?? schedule.text,
        repeat: request.repeat ?? schedule.repeat,
        // A check set again starts again.
        on: request.on ?? (request.check !== undefined || again || schedule.on),
      };
      const shown = {
        text: schedule.text,
        repeat: schedule.repeat,
        on: schedule.on,
        ...(schedule.check ? { check: schedule.check } : {}),
      };
      // Nothing changes: nothing to ask.
      if (sameDraft(next, shown) && !request.check)
        return { ok: true as const, name: scheduleName(next.text), changed: schedule.id };
      const was = yield* scheduler.checkOf(schedule.id);
      yield* refuseRepeat(next.repeat, (request.check ?? was) !== undefined);
      // One switched on again is tried as it is, as one set again is.
      const trial =
        request.check ??
        (was && next.on && !schedule.on
          ? { script: was.script, uses: was.uses.map(({ name }) => name) }
          : undefined);
      // What tools answered never reaches a check of pages, nor a page's words one of tools.
      const last =
        was && trial && readsPages(was.uses.map(({ name }) => name)) === readsPages(trial.uses)
          ? was.last
          : null;
      const first = trial && (yield* untriedPages(trial, request));
      const before = first ? undefined : trial && (yield* triedCheck(trial, last, request));
      const check = first ?? before?.check ?? was;
      // Its agent mended what stopped, and all the person approved is as it
      // was: its name, how often, and the quarks it reads. One of pages always
      // asks (`untriedPages`).
      const mended =
        was?.proven === true &&
        before !== undefined &&
        !schedule.on &&
        schedule.last?.outcome === "stopped" &&
        sameDraft(next, { ...shown, on: true }) &&
        within(sourcesOf(before.check.uses), sourcesOf(was.uses));
      const refusal = mended
        ? undefined
        : yield* personDecides(
            // A pause reads as any schedule's.
            check && next.on
              ? checkCard(
                  next,
                  yield* readsOf(check),
                  context.clock,
                  schedule.on ? "Change" : "Restart",
                )
              : scheduleChangeCard({ ...schedule, ...shown }, next, context.clock),
            "this change",
            MATTER_REQUESTER,
            context,
          );
      if (refusal) return refusal;
      const tried = before ?? (trial && (yield* triedCheck(trial, last, request)));
      // Exactly what the card showed, over exactly what it showed it was.
      yield* scheduler.update(schedule.id, next, { ...shown, mended }, tried?.check);
      return {
        ok: true as const,
        name: scheduleName(next.text),
        changed: schedule.id,
        ...(yield* nextOf(schedule.id)),
        ...(mended
          ? {
              restarted:
                "It runs again, with its tools as they are now. The person wasn't asked, so tell them.",
            }
          : {}),
        ...(first && tried ? { starts: tried.check.last } : {}),
        ...(tried?.wake === undefined ? {} : { found: tried.wake }),
      };
    }
    case "run": {
      // Unasked: its message is one the person approved, and no schedule changes.
      const schedule = (yield* ownOf(request)).find((view) => view.id === request.id);
      if (!schedule) return yield* new NoSuchSchedule({});
      const last = yield* scheduler.runNow(schedule.id, true);
      const name = scheduleName(schedule.text);
      switch (last.outcome) {
        case "sent":
          return { ok: true as const, name, sent: schedule.id };
        case "checked":
          return { ok: true as const, name, checked: schedule.id };
        case "stopped":
          return {
            ok: true as const,
            name,
            stopped: `${last.detail} ${mendWords((yield* scheduler.checkOf(schedule.id))?.proven === true)}`,
          };
        case "skipped":
          return { ok: true as const, skipped: last.reason };
      }
      return last satisfies never;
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

/** A check run before the person is asked, so none that fails ever reaches
 * them: what it finds is its agent's to say, and what it remembers is where
 * its runs start. It runs again on that, as its next run will: a script that
 * misreads what it remembered fails here, not on its first look. */
const triedCheck = Effect.fnUntraced(function* (
  { script, uses: names }: ScriptAsk,
  last: JsonValue,
  { conversation }: ScheduleAsk,
) {
  const caller = callerOf(conversation);
  if (!caller) return yield* new NoSuchSchedule({});
  const scripts = yield* Scripts;
  const uses = yield* scripts.tools(names, caller);
  const { wake, remember = last } = yield* scripts.check({ script, uses, last }, caller);
  const check: Check = { script, uses, last: remember };
  yield* scripts.check(check, caller);
  return { check, wake };
});

const readsPages = (names: readonly string[]) =>
  names.some((name) => pageAddress(name) !== undefined);

/** The check, untried, where it reads pages: nothing is asked of a site before
 * the person's yes, whatever they said yes to before. */
const untriedPages = Effect.fnUntraced(function* (
  { script, uses: names }: ScriptAsk,
  { conversation }: ScheduleAsk,
) {
  const caller = callerOf(conversation);
  if (!caller || !readsPages(names)) return undefined;
  const uses = yield* Scripts.use((scripts) => scripts.tools(names, caller));
  return { script, uses, last: null } satisfies Check;
});

type Sources = ReturnType<typeof sourcesOf>;
/** Whether every quark and connector of `now` is among those of `approved`. */
const within = (now: Sources, approved: Sources) =>
  now.quarks.every((quark) => approved.quarks.includes(quark)) &&
  now.connectors.every(({ engine, name }) =>
    approved.connectors.some((each) => each.engine === engine && each.name === name),
  );

/** What a check reads, as the person knows it: each quark by its title, and
 * each connector by its name and engine: two accounts may each have a Gmail. */
const readsOf = ({ uses }: Check) =>
  Effect.map(
    QuarkStates.use((states) => SubscriptionRef.get(states.state)),
    ({ quarks }) => {
      const sources = sourcesOf(uses);
      return [
        ...quarks.flatMap(({ manifest: { id, title } }) =>
          sources.quarks.includes(id) ? [{ source: id, title }] : [],
        ),
        ...sources.connectors.map((each) => ({
          source: sourceOf(each),
          title: connectorTitle(each),
        })),
        ...(sources.pages ?? []).map((title) => ({ title })),
      ];
    },
  );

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
