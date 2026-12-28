import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AgentEngine } from "../sdk/agents.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { ConversationAddress } from "../sdk/conversations.ts";
import { conversationAddressSchema } from "../sdk/conversations-schema.ts";
import type { JsonValue } from "../sdk/json.ts";
import type { ResetRule, ScheduleLast, ScheduleRepeat } from "../sdk/schedules.ts";
import { scheduleDraftSchema, scheduleRepeatSchema } from "../sdk/schedules-schema.ts";
import { text, type Unsaved } from "./file.ts";
import { type HomeFiles, held, opened } from "./home-files.ts";

const FILE = "schedules.json";

/** A run as its conversation takes it: the person's message, its words and
 * which schedule and run it is. The run's ID is the message's. */
/** A run found due longer ago than this was missed, the computer asleep or
 * Matter closed at its time: the scheduler looks well within it otherwise.
 * Past a usage limit's reset by this much, its continuation can no longer
 * go, so what the limit held goes (`limitHolding`). */
export const MISSED_MS = 120_000;

export interface ScheduledMessage {
  text: string;
  schedule: { id: string; occurrence: string };
  /** Continue at reset's: it goes in only while the turn it continues is
   * still the conversation's last, on the same engine. */
  continues?: { turn: string; engine: AgentEngine };
}

/** A tool as a check uses it: its name, and what it takes and says it
 * answers, as they were when the check was last set or switched on. */
export interface CheckTool {
  name: string;
  /** Whose it is; none for a connector's, whose name says (`connectorNamed`). */
  quark?: string;
  /** Null where a connector's engine doesn't say. */
  takes: JsonValue;
  gives?: JsonValue;
}
/** A script an agent wrote, which Matter runs in its place: it reads through
 * `uses` alone, and its agent hears of it only when it finds something. */
export interface Check {
  script: string;
  uses: readonly CheckTool[];
  /** What its last run remembered, which its next starts from. */
  last: JsonValue;
  /** A run of it went well since it was last started: should it stop, its
   * agent may restart it as the person approved it, asking nobody. */
  proven?: true;
}
export const CHECK_LIMITS = {
  /** Its title, in code points. */
  title: 60,
  /** Tools one check may use. */
  uses: 8,
  /** What it may remember, as JSON bytes: every change of a schedule writes it. */
  rememberBytes: 16_384,
} as const;

/** What Continue at reset sends, as the person would type it. */
const CONTINUE_TEXT = "continue";

export type Schedule = {
  id: string;
  conversation: ConversationAddress;
  on: boolean;
  /** Its runs are the slots after this one (schedule-times.ts): for a day's
   * repeat a reading of the clock, with no zone; every few hours an instant
   * on its grid. It is set when the rule takes effect (the schedule is set,
   * switched on, or given another repeat) and moved past each run handled.
   * Its next run is worked out from it, never stored, so a change of time
   * zone rewrites nothing, and a crash never sends the same slot again. */
  after: number;
  /** What its last run did, and when: shown, never counted. */
  last?: ScheduleLast;
} /** `text` is its message; a check's is its name. */ & (
  | { text: string; repeat: ScheduleRepeat; check?: Check }
  /** Continue at reset's, whose words are always `CONTINUE_TEXT`. */
  | { text?: never; repeat: ResetRule; check?: never }
);

/** The words a schedule sends. */
export const textOf = (schedule: Schedule): string => schedule.text ?? CONTINUE_TEXT;

/** A time as `Date` holds one: none lies past its range. */
const instant = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8.64e15 }));
const scheduleBase = {
  id: Schema.String.check(Schema.isUUID()),
  conversation: conversationAddressSchema,
  on: Schema.Boolean,
  after: instant,
  last: Schema.optional(
    Schema.Union([
      Schema.Struct({ outcome: Schema.Literal("sent"), at: instant }),
      Schema.Struct({ outcome: Schema.Literal("skipped"), at: instant, reason: text(1_000) }),
      Schema.Struct({ outcome: Schema.Literal("checked"), at: instant }),
      Schema.Struct({
        outcome: Schema.Literal("stopped"),
        at: instant,
        reason: text(1_000),
        detail: Schema.String,
      }),
    ]),
  ),
};
const checkSchema = Schema.Struct({
  script: Schema.String,
  uses: Schema.Array(
    Schema.Struct({
      name: text(256),
      quark: Schema.optionalKey(text(256)),
      takes: Schema.Json,
      gives: Schema.optionalKey(Schema.Json),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(CHECK_LIMITS.uses)),
  last: Schema.Json,
  proven: Schema.optionalKey(Schema.Literal(true)),
});
const formatSchema = Schema.Array(
  Schema.Union([
    Schema.Struct({
      ...scheduleBase,
      text: scheduleDraftSchema.fields.text,
      repeat: scheduleRepeatSchema,
      check: Schema.optional(checkSchema),
    }),
    Schema.Struct({
      ...scheduleBase,
      repeat: Schema.Struct({
        kind: Schema.Literal("reset"),
        at: instant,
        turn: text(256),
        engine: AgentEngine,
      }),
    }),
  ]),
).check(
  Schema.makeFilter(
    (schedules) =>
      new Set(schedules.map((each) => each.id)).size === schedules.length ||
      "Each schedule has an ID of its own",
  ),
);

function repeatOf(repeat: ScheduleRepeat): ScheduleRepeat {
  switch (repeat.kind) {
    case "once":
      return { kind: "once", at: repeat.at };
    case "days":
      return { kind: "days", days: [...repeat.days], hour: repeat.hour, minute: repeat.minute };
    case "hours":
    case "minutes":
      return { kind: repeat.kind, every: repeat.every };
  }
}

const checkOf = ({ script, uses, last, proven }: Check): Check => ({
  script,
  uses: uses.map(({ name, quark, takes, gives }) => ({
    name,
    ...(quark === undefined ? {} : { quark }),
    takes,
    ...(gives === undefined ? {} : { gives }),
  })),
  last,
  ...(proven ? { proven } : {}),
});

/** Explicit fields keep runtime additions out of the file. */
const toFormat = (schedules: readonly Schedule[]): Schedule[] =>
  schedules.map((schedule) => {
    const base = {
      id: schedule.id,
      conversation: addressOf(schedule.conversation),
      on: schedule.on,
      after: schedule.after,
      ...(schedule.last ? { last: { ...schedule.last } } : {}),
    };
    const { repeat } = schedule;
    return repeat.kind === "reset"
      ? {
          ...base,
          repeat: { kind: "reset", at: repeat.at, turn: repeat.turn, engine: repeat.engine },
        }
      : {
          ...base,
          text: textOf(schedule),
          repeat: repeatOf(repeat),
          ...(schedule.check ? { check: checkOf(schedule.check) } : {}),
        };
  });

function addressOf(conversation: ConversationAddress): ConversationAddress {
  switch (conversation.kind) {
    case "matter":
      return { kind: "matter" };
    case "side":
      return { kind: "side", side: conversation.side };
    case "quark":
      return {
        kind: "quark",
        installation: conversation.installation,
        key: conversation.key,
        record: conversation.record,
      };
    case "helper":
      return {
        kind: "helper",
        parent:
          conversation.parent.kind === "computer"
            ? { ...conversation.parent }
            : (addressOf(conversation.parent) as typeof conversation.parent),
        helper: conversation.helper,
      };
  }
}

/** `schedules.json` couldn't be read as Matter started: no schedule runs,
 * and none is saved over it. */
export class SchedulesUnreadable extends matterFailure<SchedulesUnreadable>()(
  "SCHEDULES_UNREADABLE",
  {
    message: "Matter can't read your schedules, so none runs and it won't save over them.",
    agentGuidance:
      "schedules.json can only be edited or restored with Matter stopped: tell the person.",
  },
) {}

/**
 * `<home>/schedules.json`: every conversation's schedules. Main is the one
 * owner. A missing file is a first use. Each change is written before it is
 * kept, one at a time, each on what the one before left: a write that fails
 * changes nothing.
 */
export class Schedules extends Context.Service<
  Schedules,
  {
    readonly current: Effect.Effect<readonly Schedule[]>;
    /** Writes what `edit` makes of the schedules as they are when its turn
     * comes, then keeps it; `edit` fails to refuse the change. */
    readonly change: <E>(
      edit: (now: readonly Schedule[]) => Effect.Effect<readonly Schedule[], E>,
    ) => Effect.Effect<void, E | Unsaved | SchedulesUnreadable>;
  }
>()("@matter/Schedules") {
  static readonly layer: Layer.Layer<Schedules, never, HomeFiles> = Layer.effect(
    Schedules,
    Effect.gen(function* () {
      const read = yield* opened(FILE, formatSchema, [], () => new SchedulesUnreadable());
      const kept = yield* held<readonly Schedule[], typeof formatSchema.Type, SchedulesUnreadable>(
        FILE,
        formatSchema,
        toFormat(read.value),
        (schedules) => schedules,
        read.refused,
      );
      return {
        current: kept.current,
        change: (edit) =>
          kept.change((now) => Effect.map(edit(now), (next) => Option.some(toFormat(next)))),
      };
    }),
  );
}
