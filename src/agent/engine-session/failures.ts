import * as Schema from "effect/Schema";
import { matterFailures } from "../../sdk/coded-error.ts";

const codes = [
  "MODE_REFUSED",
  "AGENT_MODE_UNAVAILABLE",
  "AGENT_OPTION_UNAVAILABLE",
  "AGENT_ENDED",
  "ENGINE_ENDED",
  "AGENT_OPTION_REFUSED",
  "AGENT_CHOICE_NOT_SAVED",
  "AGENT_SWITCHES_NOT_SAVED",
  "PLAN_NOT_OPEN",
  "IMPLEMENT_REFUSED",
  "IMPLEMENT_ACCESS_CHANGED",
  "APP_UNKNOWN",
  "APP_ENGINE_CHANGED",
  "APP_SESSION_CHANGED",
  "APP_SERVER_CHANGED",
  "APP_UNAVAILABLE",
  "APP_TOOL_REFUSED",
  "APP_CLOSED",
  "APP_TOOL_DECLINED",
  "AGENT_NOT_READY",
  "AGENT_BUSY",
  "TRANSCRIPT_WRITE_FAILED",
  "ENGINE_START_FAILED",
  "NOTE_WITHOUT_DECLINE",
  "ANSWER_NOT_KEPT",
  "ANSWER_PAST_BOUND",
  "APP_ASKING",
  "SUBAGENT_NOT_STOPPABLE",
  "COMMAND_NOT_STOPPABLE",
] as const;
const fields = {
  words: Schema.String,
  advice: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  cause: Schema.Defect(),
};
/** Each says the words and advice its call site gave and sends its data, but
 * an app's lost session, which tells the person the same every time and
 * gives the agent the call site's words. */
const made = matterFailures(codes, fields, (code) =>
  code === "APP_SESSION_CHANGED"
    ? {
        message: "This app is no longer connected.",
        guidance: "Ask the agent to show it again.",
        agentGuidance: ({ words, advice }) => (advice ? `${advice} ${words}` : words),
        detail: ({ data }) => data,
      }
    : {
        message: ({ words }) => words,
        guidance: ({ advice }) => advice,
        detail: ({ data }) => data,
      },
);

/** The same table, each class typed as making its own failure, so
 * `failures[code]` makes the failure its code names. */
const failures: {
  readonly [Code in keyof typeof made]: new (
    shared: Schema.Struct.Type<typeof fields>,
  ) => SessionFailure<Code>;
} = made;
/** One of the session's failures by its code, so a method that fails with it
 * declares exactly that. Its code, words and detail are what the process
 * boundary sends. */
export type SessionFailure<Code extends keyof typeof made = keyof typeof made> = InstanceType<
  (typeof made)[Code]
>;
export function failure<Code extends keyof typeof failures>(
  code: Code,
  words: string,
  options: { guidance?: string; detail?: Record<string, unknown>; cause?: unknown } = {},
): SessionFailure<Code> {
  const Failure = failures[code];
  return new Failure({
    words,
    ...(options.guidance ? { advice: options.guidance } : {}),
    ...(options.detail ? { data: options.detail } : {}),
    cause: options.cause,
  });
}

type ModeRefused = SessionFailure<"MODE_REFUSED">;
type AgentModeUnavailable = SessionFailure<"AGENT_MODE_UNAVAILABLE">;
type AgentOptionUnavailable = SessionFailure<"AGENT_OPTION_UNAVAILABLE">;
type AgentEnded = SessionFailure<"AGENT_ENDED">;
type EngineEnded = SessionFailure<"ENGINE_ENDED">;
type AgentOptionRefused = SessionFailure<"AGENT_OPTION_REFUSED">;
type AgentChoiceNotSaved = SessionFailure<"AGENT_CHOICE_NOT_SAVED">;
type AgentSwitchesNotSaved = SessionFailure<"AGENT_SWITCHES_NOT_SAVED">;
type PlanNotOpen = SessionFailure<"PLAN_NOT_OPEN">;
type ImplementRefused = SessionFailure<"IMPLEMENT_REFUSED">;
type ImplementAccessChanged = SessionFailure<"IMPLEMENT_ACCESS_CHANGED">;
type AppUnknown = SessionFailure<"APP_UNKNOWN">;
type AppEngineChanged = SessionFailure<"APP_ENGINE_CHANGED">;
type AppSessionChanged = SessionFailure<"APP_SESSION_CHANGED">;
type AppServerChanged = SessionFailure<"APP_SERVER_CHANGED">;
type AppUnavailable = SessionFailure<"APP_UNAVAILABLE">;
type AppToolRefused = SessionFailure<"APP_TOOL_REFUSED">;
type AppClosed = SessionFailure<"APP_CLOSED">;
type AppToolDeclined = SessionFailure<"APP_TOOL_DECLINED">;
type AgentNotReady = SessionFailure<"AGENT_NOT_READY">;
type AgentBusy = SessionFailure<"AGENT_BUSY">;
type TranscriptWriteFailed = SessionFailure<"TRANSCRIPT_WRITE_FAILED">;
type EngineStartFailed = SessionFailure<"ENGINE_START_FAILED">;
type NoteWithoutDecline = SessionFailure<"NOTE_WITHOUT_DECLINE">;
type AnswerNotKept = SessionFailure<"ANSWER_NOT_KEPT">;
type AnswerPastBound = SessionFailure<"ANSWER_PAST_BOUND">;
type AppAsking = SessionFailure<"APP_ASKING">;
type SubagentNotStoppable = SessionFailure<"SUBAGENT_NOT_STOPPABLE">;
type CommandNotStoppable = SessionFailure<"COMMAND_NOT_STOPPABLE">;

/** Each by name, as the kit's declarations name a conversation's failures
 * (`tests/kit-declarations.ts`). @public */
export type {
  AgentBusy,
  AgentChoiceNotSaved,
  AgentEnded,
  AgentModeUnavailable,
  AgentNotReady,
  AgentOptionRefused,
  AgentOptionUnavailable,
  AgentSwitchesNotSaved,
  AnswerNotKept,
  AnswerPastBound,
  AppAsking,
  AppClosed,
  AppEngineChanged,
  AppServerChanged,
  AppSessionChanged,
  AppToolDeclined,
  AppToolRefused,
  AppUnavailable,
  AppUnknown,
  CommandNotStoppable,
  EngineEnded,
  EngineStartFailed,
  ImplementAccessChanged,
  ImplementRefused,
  ModeRefused,
  NoteWithoutDecline,
  PlanNotOpen,
  SubagentNotStoppable,
  TranscriptWriteFailed,
};

type MessageFailures = typeof import("./message-errors.ts");
/** One of the failures a message's own steps declare (`message-errors.ts`). */
type MessageFailure = InstanceType<MessageFailures[keyof MessageFailures]>;
/** Every failure an engine session declares: its own, its messages', the
 * home's as it reads and writes the conversation, and its driver's. */
export type SessionError =
  | SessionFailure
  | MessageFailure
  | import("../../home/file.ts").StoredFailure
  | import("../drivers/engine.ts").EngineFailure;
