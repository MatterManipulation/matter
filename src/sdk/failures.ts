import * as Schema from "effect/Schema";
import { AgentEngineChoice } from "./agents.ts";
import {
  type CodedFailure,
  type MatterFailure,
  matterFailure,
  matterFailureOf,
} from "./coded-error.ts";
import { MATTER_TOOLS } from "./matter-names.ts";
import { QUICK_ANSWER_LIMITS } from "./quick-answer.ts";

// Matter's failures that its services name in their types. Each method may
// fail with any of them undeclared; Matter's boundary writes their code and
// words as it writes a quark's own.

/** A used contract's provider isn't connected: it is starting
 * (`connecting`), or absent, off, failed or offering another shape
 * (`unavailable`). `mayHaveRun` is false only if the call was never sent,
 * as Matter always says; a failure built without it may have run. */
export class DependencyUnavailable extends matterFailure<DependencyUnavailable>()(
  "DEPENDENCY_UNAVAILABLE",
  {
    fields: {
      provider: Schema.String,
      state: Schema.Literals(["connecting", "unavailable"]),
      mayHaveRun: Schema.optionalKey(Schema.Boolean),
    },
    message: ({ provider, state }) =>
      state === "connecting" ? `${provider} is starting.` : `${provider} isn't running.`,
    guidance: "Turn it on in Settings, or update it, then try again.",
  },
) {}

/** A gluon kind the provider doesn't offer, which `Gluons.ref` refuses. */
export class GluonKindUnknown extends matterFailure<GluonKindUnknown>()("GLUON_KIND_UNKNOWN", {
  fields: { provider: Schema.String, kind: Schema.String, offered: Schema.Array(Schema.String) },
  message: "This quark doesn't offer that kind of gluon.",
  guidance: "Ask for one of the kinds it offers.",
  agentGuidance: ({ provider, kind, offered }) =>
    `Ask for one of the kinds it offers.\n${
      offered.length
        ? `${provider} offers no ${kind}: its kinds are ${offered.join(", ")}.`
        : `${provider} offers no items to hold.`
    }`,
}) {}

/** An item its owner says isn't there any more, which `Gluons.ref` refuses. */
export class GluonGone extends matterFailure<GluonGone>()("GLUON_GONE", {
  fields: { provider: Schema.String, kind: Schema.String, id: Schema.String },
  message: "That item is no longer there.",
  guidance: "Add another gluon, or make the item again in its quark.",
  agentGuidance: ({ kind }) =>
    `Hold another, or make it again through its provider's contract.\nThat ${kind} isn't there any more.`,
}) {}

/** The person said no. */
export class Declined extends matterFailure<Declined>()("DECLINED", {
  /** What they wrote as they declined, for whoever asked to read. */
  fields: { note: Schema.optionalKey(Schema.String) },
  // Read by the person and by the agent that asked, so it names no one.
  message: "Declined.",
  agentGuidance: ({ note }) =>
    note === undefined
      ? "The person said no. Don't ask again unless they ask for it."
      : "The person said no, and wrote you `note`.",
}) {}

/** Nobody answered before the request ended. */
export class ActionUnconfirmed extends matterFailure<ActionUnconfirmed>()("ACTION_UNCONFIRMED", {
  message: "Nobody confirmed it.",
}) {}

/** The person is already answering another request of this quark's. */
export class ConfirmationBusy extends matterFailure<ConfirmationBusy>()("CONFIRMATION_BUSY", {
  message: "Another request is waiting for your answer.",
  guidance: "Answer it first.",
}) {}

/** The person turned this allowed action off, before or while it was asked. */
export class PermissionOff extends matterFailure<PermissionOff>()("PERMISSION_OFF", {
  fields: { permission: Schema.String },
  message: "This allowed action is off for the quark.",
  guidance: "Turn on that allowed action in Settings → Allowed actions.",
  agentGuidance:
    "Only the person can turn that allowed action on, in Settings → Allowed actions. Don't retry; tell them what you wanted to do.",
}) {}

/** A state's write didn't reach its file; the state is as it was. */
export class StateWriteFailed extends matterFailure<StateWriteFailed>()("STATE_WRITE_FAILED", {
  fields: { file: Schema.String },
  message: "The change couldn't be saved.",
  agentGuidance: "Matter's log has the cause.",
}) {}

/** A process start or operation was refused: the broker code and message survive. */
export class ProcessFailed extends matterFailure<ProcessFailed>()("PROCESS_FAILED", {
  fields: { command: Schema.String, reason: Schema.String, description: Schema.String },
  message: ({ description }) => description,
  agentGuidance: "Matter's log has why.",
}) {}

/** No agent could give a quick answer, for one of two reasons the person
 * can act on: none is chosen or the one asked is signed out (`signed-out`),
 * or it couldn't start or be asked (`failed`: Matter's log has why). */
export class GenerateUnavailable extends matterFailure<GenerateUnavailable>()(
  "GENERATE_UNAVAILABLE",
  {
    fields: { reason: Schema.Literals(["signed-out", "failed"]) },
    message: "No agent can give a quick answer right now.",
  },
) {
  get guidance() {
    return this.reason === "signed-out"
      ? "Sign in to an agent in Settings → Providers."
      : "Try again. If it keeps failing, Matter's log says why.";
  }
}

export class GenerateUnreadable extends matterFailure<GenerateUnreadable>()("GENERATE_UNREADABLE", {
  message: "Matter couldn't get a usable quick answer.",
  guidance: "Try again, or choose another Quick answers model in Settings → Providers.",
  agentGuidance:
    "Try again, or have the person choose another Quick answers model in Settings → Providers.",
}) {}
export class GenerateLimited extends matterFailure<GenerateLimited>()("GENERATE_LIMITED", {
  fields: { resetsAt: Schema.optionalKey(Schema.Number) },
  message: "The quick answer reached the account's usage limit.",
  guidance: "Wait for the limit to reset, or choose a fallback in Settings → Providers.",
}) {}
export class GenerateTimedOut extends matterFailure<GenerateTimedOut>()("GENERATE_TIMED_OUT", {
  message: `The quick answer took longer than ${QUICK_ANSWER_LIMITS.seconds} seconds.`,
  guidance: "Try again, or choose a faster Quick answers model in Settings → Providers.",
}) {}
export class GenerateBusy extends matterFailure<GenerateBusy>()("GENERATE_BUSY", {
  message: `This quark already has ${QUICK_ANSWER_LIMITS.waiting + 1} quick answers running or waiting.`,
  guidance: "Wait for an answer before asking again.",
}) {}
export class GenerateTooLarge extends matterFailure<GenerateTooLarge>()("GENERATE_TOO_LARGE", {
  message: "The quick answer request is too large.",
  guidance: "Ask Matter to shorten this quark's request.",
  agentGuidance: `Use at most ${QUICK_ANSWER_LIMITS.promptCodePoints.toLocaleString("en-US")} code points for the prompt, ${QUICK_ANSWER_LIMITS.purposeCodePoints} for its purpose and ${QUICK_ANSWER_LIMITS.schemaBytes / 1024} KB for its JSON Schema.`,
}) {}
/** Every failure `Generate.run` declares, as main's answer decodes to them. */
export const GenerateFailure = Schema.Union([
  GenerateUnavailable,
  GenerateUnreadable,
  GenerateLimited,
  GenerateTimedOut,
  GenerateBusy,
  GenerateTooLarge,
]);
export type GenerateFailure = typeof GenerateFailure.Type;

/** An agent this quark started is gone or can't take the message. */
export class AgentUnavailable extends matterFailure<AgentUnavailable>()("AGENT_UNAVAILABLE", {
  fields: { agent: Schema.String, reason: Schema.String, description: Schema.String },
  message: ({ description }) => description,
}) {}

/** A stored state's file can't be read or doesn't hold the state's shape:
 * the quark doesn't start, and the file is left as it is. `newer` where a
 * newer version of the quark saved it: the file's version and this one's. */
export class StateUnreadable extends matterFailure<StateUnreadable>()("STATE_UNREADABLE", {
  fields: {
    file: Schema.String,
    newer: Schema.optionalKey(Schema.Struct({ saved: Schema.Int, reads: Schema.Int })),
  },
  message: ({ file, newer }) =>
    newer === undefined
      ? `Its saved data in ${file} can't be read. The file is untouched.`
      : `Its saved data in ${file} was saved by a newer version of this quark, as version ${newer.saved}, and this one reads up to version ${newer.reads}. The file is untouched.`,
  guidance: ({ newer }) =>
    newer === undefined ? undefined : "Update the quark, and it opens the file again.",
  agentGuidance: ({ newer }) =>
    newer === undefined
      ? `The quark's log names the file and what's wrong with it (${MATTER_TOOLS.log} with the quark); the file is untouched.`
      : "Updating the quark to a version that reads this file opens it again; the file is untouched.",
}) {}

/** A state's file from an older version couldn't be brought to this one:
 * its copy (`copy`, the one used, where there is one), its `migrate`, the
 * schema's check of the result or the final save failed, and the file is as
 * it was (or as another writer left it). With `replaced`, the migrated file
 * did replace it, but its folder couldn't be synced, so the disk may not
 * keep that: the data from before is the copy. */
export class StateMigrationFailed extends matterFailure<StateMigrationFailed>()(
  "STATE_MIGRATION_FAILED",
  {
    fields: {
      file: Schema.String,
      copy: Schema.optionalKey(Schema.String),
      replaced: Schema.optionalKey(Schema.Literal(true)),
    },
    message: ({ copy, replaced }) =>
      copy === undefined
        ? "Its saved data couldn't be copied before updating it for this version. It is untouched."
        : replaced
          ? `Matter couldn't confirm the update of its saved data for this version. Your data from before it is at ${copy}.`
          : `Its saved data couldn't be updated for this version. It is untouched, and a copy is at ${copy}.`,
    guidance: ({ replaced }) =>
      replaced ? "Start the quark again: its next start opens its data as it is now." : undefined,
    agentGuidance: ({ replaced }) =>
      replaced
        ? `The file was replaced by the migrated one but its folder couldn't be synced (${MATTER_TOOLS.log} with the quark says why); the next start opens it, and the copy holds the data from before.`
        : `The quark's log says which step failed and why (${MATTER_TOOLS.log} with the quark); the file is untouched.`,
  },
) {}

/** What a window reads when a call failed with something no one declared:
 * a bug, logged with its cause. */
export class UnexpectedFailure extends matterFailure<UnexpectedFailure>()("UNEXPECTED", {
  // A bug: nothing says how far its call got, so it may have run.
  fields: { mayHaveRun: Schema.Literal(true) },
  message: "Something went wrong.",
  agentGuidance: "It's a bug: Matter's log has the cause.",
}) {}

/** A setting or command used that the quark's definition doesn't list:
 * Matter refuses it where it is first used (`Settings.get`, `useSetting`,
 * `useCommand`), as nothing else would show it. */
export class NotListed extends matterFailure<NotListed>()("NOT_LISTED", {
  fields: { field: Schema.Literals(["settings", "commands"]), key: Schema.String },
  message: "The quark used a setting or command it hasn't declared.",
  agentGuidance: ({ field, key }) =>
    `Add it to defineQuark's settings or commands, as the diagnosis names, and install again.\n"${key}" isn't one of this quark's ${field}.`,
}) {}

/** A web request main refused: its code (`reason`) and words survive. */
export class WebFailed extends matterFailure<WebFailed>()("WEB_FAILED", {
  fields: { reason: Schema.String, description: Schema.String },
  message: ({ description }) => description,
}) {}

/** A failure of Matter's as it arrived from another process, with Matter's
 * own code, words and fields, as main or the provider said them (a
 * provider's title, whether the call may have run); with no code, a bug. */
export const arrivedMatterFailure = (failure: ArrivedFailure): MatterFailure =>
  failure.code === undefined
    ? new UnexpectedFailure({ mayHaveRun: true })
    : matterFailureOf(failure);

/** A failure as it arrived from another process: one `errors` declares, as
 * its own class with its fields; else one of Matter's. */
export function arrivedFailure(errors: unknown, failure: ArrivedFailure): CodedFailure {
  if (errors && failure.code !== undefined) {
    const fields =
      typeof failure.detail === "object" && failure.detail !== null ? failure.detail : {};
    const declared = Schema.decodeUnknownOption(errors as Schema.Codec<CodedFailure, unknown>)({
      ...fields,
      _tag: failure.code,
    });
    if (declared._tag === "Some") return declared.value;
  }
  return arrivedMatterFailure(failure);
}

interface ArrivedFailure {
  readonly code?: string;
  readonly message: string;
  readonly guidance?: string;
  readonly agentGuidance?: string;
  readonly detail?: unknown;
}

/** A native publish cannot preserve the supplied identities or shape. */
export class InvalidInput extends matterFailure<InvalidInput>()("INVALID_INPUT", {
  fields: { description: Schema.String },
  message: ({ description }) => description,
}) {}

/** The chosen engine cannot fork at all, at this turn or in this folder. */
export class AgentForkRefused extends matterFailure<AgentForkRefused>()("AGENT_FORK_REFUSED", {
  fields: {
    reason: Schema.Literals(["folder", "unsupported", "turn"]),
    fork: AgentEngineChoice.fields.fork,
  },
  message: ({ reason }) =>
    reason === "folder"
      ? "This engine can fork only in the same folder."
      : reason === "unsupported"
        ? "This engine cannot fork conversations."
        : "Choose an ended turn with an engine checkpoint.",
}) {}
