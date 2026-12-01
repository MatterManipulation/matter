import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { matterFailure } from "../../sdk/coded-error.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import type { CodedEnvelope } from "../../sdk/errors.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { noFields } from "../../sdk/no-fields.ts";
import { codedFailureSchema } from "../../sdk/problems-schema.ts";
import {
  type ScheduleRepeat,
  scheduleDraftSchema,
  scheduleRepeatSchema,
} from "../../sdk/schedules-schema.ts";
import type { SecretAskReply } from "../../sdk/secret-requests.ts";
import type { Caller } from "../callers.ts";
import type { PortFailure } from "../ports.ts";
import {
  answeredMain,
  answeredOtherwise,
  askMain,
  asTask,
  type MainSilent,
} from "./main-requests.ts";
import { type McpRequest, matterTool, type ToolKit } from "./table.ts";

const secretAskInput = Schema.Struct({
  quark: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description: "The quark's id.",
  }),
  key: Schema.String.check(Schema.isMinCodePoints(1)).annotate({
    description:
      "One of the quark's secrets, by key, as matter_quarks({ quark }) lists them; for a family (`prefix*`), a key that starts with its prefix.",
  }),
});
/** One of a quark's declared secrets, which an agent asks the person for. */
export type SecretAsk = typeof secretAskInput.Type;
/** Saved: its key; anything else, why not. The value is never part of it. */
const secretAskReplySchema: Schema.Codec<SecretAskReply> = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), set: Schema.String }),
  codedFailureSchema,
]);
/** The person types a secret however long they take; saving it has this long. */
const SECRET_ASK_MS = 30_000;

// The shared wire normalizer preserves the published tool JSON Schema.
const scheduleText = scheduleDraftSchema.fields.text;
// The published schema drops a check's words, so its fields say them too.
const scheduleSetInput = Schema.Struct({
  id: Schema.optionalKey(Schema.String.check(Schema.isUUID())).annotate({
    description: `To change a schedule, its id from ${MATTER_TOOLS.schedules}: only the fields given change. Omit to add one, with text and repeat.`,
  }),
  text: Schema.optionalKey(scheduleText).annotate({
    description:
      "The person's message to you at each run, as they would write it: \"Ask me what I'm working on today\", not the question itself.",
  }),
  repeat: Schema.optionalKey(scheduleRepeatSchema).annotate({
    description:
      "`once` `at` a day and time, on `days` at `hour`:`minute`, both by the computer's clock, or `every` few hours from when it is saved. A run missed while Matter was closed or the computer slept is skipped, never sent late.",
  }),
  on: Schema.optionalKey(Schema.Boolean).annotate({
    description: "false pauses it, true resumes it; a new one starts on.",
  }),
}).check(
  Schema.makeFilter(
    ({ id, text, repeat, on }) =>
      id === undefined
        ? text !== undefined && repeat !== undefined
        : text !== undefined || repeat !== undefined || on !== undefined,
    { message: "Without id, give text and repeat to add one; with id, give what changes" },
  ),
);
export const scheduleIdInput = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()).annotate({
    description: `The schedule's id, from ${MATTER_TOOLS.schedules}.`,
  }),
});
/** What an agent asks of its own conversation's schedules, and that conversation. */
export type ScheduleAsk = { conversation: ConversationAddress } & (
  | { action: "list" }
  | { action: "add"; text: string; repeat: ScheduleRepeat; on?: boolean }
  | { action: "change"; id: string; text?: string; repeat?: ScheduleRepeat; on?: boolean }
  | ({ action: "remove" } & typeof scheduleIdInput.Type)
  | ({ action: "run" } & typeof scheduleIdInput.Type)
);
/** A schedule as its conversation's agent reads it: `next` by the computer's
 * clock, while it is on, and why its last run was skipped, when it was. */
const listedScheduleSchema = Schema.Struct({
  name: Schema.String,
  id: Schema.String,
  text: Schema.String,
  repeat: Schema.Union([scheduleRepeatSchema, Schema.Struct({ kind: Schema.Literal("reset") })]),
  on: Schema.Boolean,
  next: Schema.optionalKey(Schema.String),
  skipped: Schema.optionalKey(Schema.String),
});
type ListedSchedule = typeof listedScheduleSchema.Type;
/** Run now answers `sent`, or why its run was `skipped`. */
export type ScheduleAskReply =
  | { ok: true; schedules: ListedSchedule[] }
  | { ok: true; name: string; added: string }
  | { ok: true; name: string; changed: string }
  | { ok: true; name: string; removed: string }
  | { ok: true; name: string; sent: string }
  | { ok: true; skipped: string }
  | CodedEnvelope;
const scheduleAskReplySchema: Schema.Codec<ScheduleAskReply> = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    schedules: Schema.mutable(Schema.Array(listedScheduleSchema)),
  }),
  Schema.Struct({ ok: Schema.Literal(true), name: Schema.String, added: Schema.String }),
  Schema.Struct({ ok: Schema.Literal(true), name: Schema.String, changed: Schema.String }),
  Schema.Struct({ ok: Schema.Literal(true), name: Schema.String, removed: Schema.String }),
  Schema.Struct({ ok: Schema.Literal(true), name: Schema.String, sent: Schema.String }),
  Schema.Struct({ ok: Schema.Literal(true), skipped: Schema.String }),
  codedFailureSchema,
]);
/** The person decides however long they take; writing their answer has this long. */
const SCHEDULE_ASK_MS = 30_000;

/** An agent outside Matter has no conversation of Matter's to schedule in. */
class ScheduleNoConversation extends matterFailure<ScheduleNoConversation>()(
  "SCHEDULE_NO_CONVERSATION",
  {
    message: "Only an agent in Matter has a conversation to schedule messages in.",
    guidance:
      "The person can set one in Matter, with Schedule… in the + menu under a conversation's input.",
  },
) {}

/** The conversation a schedule call is about: always its caller's own, a
 * helper's included. */
const scheduling = (caller: Caller): Effect.Effect<ConversationAddress, ScheduleNoConversation> =>
  caller.kind === "agent"
    ? Effect.succeed(caller.conversation)
    : Effect.fail(new ScheduleNoConversation());

/** One of an agent's asks of its schedules that asks nobody: main's reply, in its bound. */
const scheduleNow = (ask: ScheduleAsk, kit: ToolKit) =>
  askMain(kit, SCHEDULE_ASK_MS, scheduleAskReplySchema, (main, context) =>
    main.schedule(ask, context),
  );

/** One of an agent's asks of its schedules that waits for the person, as a
 * task once it does: its reply as the agent reads it. */
const scheduleTask = (tool: string, ask: ScheduleAsk, request: McpRequest, kit: ToolKit) =>
  asTask(tool, SCHEDULE_ASK_MS, scheduleAskReplySchema)(request, kit, (main, context) =>
    main.schedule(ask, context),
  );

/** Matter's tools that ask the person for a quark's secret, and for the
 * schedules of the caller's own conversation. */
export const askTools = {
  // It waits for the person, so it answers with a task once it does.
  [MATTER_TOOLS.secretRequest]: matterTool<never>()({
    description:
      "Ask the person for one of a quark's secrets, such as an API token, on Matter's card: what they type goes to its store and never reaches you. Answers with a task while they decide.",
    input: secretAskInput,
    // Checked: `AgentSecrets.answered` (src/server/agent-secrets.ts)
    // saves only a value the person typed into its card and confirmed.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    deadlineMs: SECRET_ASK_MS,
    run: (input, request, kit) =>
      asTask(MATTER_TOOLS.secretRequest, SECRET_ASK_MS, secretAskReplySchema)(
        request,
        kit,
        (main, context) => main.secret(input, context),
      ),
  }),
  [MATTER_TOOLS.schedules]: matterTool<
    ScheduleNoConversation | PortFailure | MainSilent | Schema.SchemaError
  >()({
    description: `This conversation's schedules: name, text, repeat, on, next run and last skip. Names for people; ids for calls.`,
    input: noFields,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: (_input, { caller }, kit) =>
      Effect.gen(function* () {
        const reply = yield* scheduleNow(
          { action: "list", conversation: yield* scheduling(caller) },
          kit,
        );
        if (reply.ok && !("schedules" in reply))
          return yield* answeredOtherwise("Matter answered schedules with something else");
        return answeredMain(reply);
      }),
  }),
  // It waits for the person, so it answers with a task once it does.
  [MATTER_TOOLS.scheduleSet]: matterTool<ScheduleNoConversation>()({
    description:
      "Ask the person to schedule a message to you while Matter is open, or change or pause one by id. Answers with a task while they decide; its result names the schedule; ids are for calls.",
    input: scheduleSetInput,
    // Checked: `src/server/agent-schedules.ts` "add" and "change" save
    // only after `personDecides` returns no refusal, and a change refuses a
    // schedule not the conversation's unasked.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    deadlineMs: SCHEDULE_ASK_MS,
    run: ({ id, text, repeat, on }, request, kit) =>
      // Bound to the caller's life as it calls: one made again meanwhile doesn't get it.
      Effect.flatMap(scheduling(request.caller), (conversation) => {
        const given = {
          ...(text === undefined ? {} : { text }),
          ...(repeat === undefined ? {} : { repeat }),
          ...(on === undefined ? {} : { on }),
        };
        const ask: ScheduleAsk | undefined =
          id !== undefined
            ? { action: "change", conversation, id, ...given }
            : text !== undefined && repeat !== undefined
              ? { action: "add", conversation, ...given, text, repeat }
              : undefined;
        // The input's check gives one or the other.
        if (!ask) return Effect.die(new Error("A schedule set past its input's check"));
        return scheduleTask(MATTER_TOOLS.scheduleSet, ask, request, kit);
      }),
  }),
  // It waits for the person, so it answers with a task once it does.
  [MATTER_TOOLS.scheduleRemove]: matterTool<ScheduleNoConversation>()({
    description:
      "Ask the person to remove one of this conversation's schedules by id. Answers with a task while they decide; its result names the schedule; ids are for calls.",
    input: scheduleIdInput,
    // Checked: `src/server/agent-schedules.ts` "remove" refuses a schedule
    // not the conversation's unasked, and removes only after `personDecides`.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    deadlineMs: SCHEDULE_ASK_MS,
    run: (input, request, kit) =>
      Effect.flatMap(scheduling(request.caller), (conversation) =>
        scheduleTask(
          MATTER_TOOLS.scheduleRemove,
          { action: "remove", conversation, ...input },
          request,
          kit,
        ),
      ),
  }),
  [MATTER_TOOLS.scheduleRun]: matterTool<
    ScheduleNoConversation | PortFailure | MainSilent | Schema.SchemaError
  >()({
    description:
      "Send a schedule now for a turn of its own; its next run stays. The answer names it; ids are for calls.",
    input: scheduleIdInput,
    // No card: it sends a message the person already approved, as their
    // Run now does, and changes no schedule.
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    run: ({ id }, { caller }, kit) =>
      Effect.gen(function* () {
        const reply = yield* scheduleNow(
          { action: "run", conversation: yield* scheduling(caller), id },
          kit,
        );
        if (reply.ok && !("sent" in reply) && !("skipped" in reply))
          return yield* answeredOtherwise("Matter answered a run with something else");
        return answeredMain(reply);
      }),
  }),
};
