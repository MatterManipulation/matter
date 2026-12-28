import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";

// Failures more than one part of Matter answers alike. A quark's own process
// imports this module: it imports nothing a quark's process shouldn't load.

/** A method's input that doesn't fit, where no agent tool is the method:
 * `problem` is the check's own words, each at its field, which the person
 * reads as they are. */
export class MethodInputInvalid extends matterFailure<MethodInputInvalid>()("INVALID_INPUT", {
  fields: { member: Schema.String, problem: Schema.String },
  unsent: ["member", "problem"],
  message: ({ problem }) => problem,
  agentGuidance: "Give the input in the shape the method declares.",
}) {}
export class StateInputInvalid extends matterFailure<StateInputInvalid>()("INVALID_INPUT", {
  fields: { member: Schema.String, problem: Schema.String },
  unsent: ["member", "problem"],
  message: ({ problem }) => problem,
  agentGuidance: "Give the input in the shape the state declares.",
}) {}
/** What a method or a state declares it takes is no schema Matter can check by. */
export class SchemaInvalid extends matterFailure<SchemaInvalid>()("SERVICE_SCHEMA_INVALID", {
  fields: { member: Schema.String, reason: Schema.String, title: Schema.String },
  unsent: ["member", "reason", "title"],
  message: "The quark couldn't check those details.",
  guidance: "Ask your agent to check the request.",
  agentGuidance: ({ member, reason, title }) =>
    `Fix its input schema in ${title} and install it again.\n${member}'s input schema doesn't compile: ${reason}`,
}) {}
export class WatchNameTaken extends matterFailure<WatchNameTaken>()("WATCH_NAME_TAKEN", {
  message: "That subscription is open already.",
}) {}
export class GluonAnswerInvalid extends matterFailure<GluonAnswerInvalid>()(
  "GLUON_ANSWER_INVALID",
  {
    fields: { title: Schema.String, report: Schema.String },
    unsent: ["title"],
    message: ({ title }) => `${title} can't show its items right now`,
    agentGuidance: "Its gluon offer must answer within GLUON_LIMITS (@matter/sdk).",
  },
) {}
/** A note told to an agent of a quark's that was removed. */
export class ToldAgentGone extends matterFailure<ToldAgentGone>()("AGENT_GONE", {
  message: "That agent isn't there any more.",
  guidance: "Stop telling it: it, or the quark that ran it, was removed.",
}) {}
/** A note told to Matter's agent before the person has chosen an engine for it. */
export class MatterAgentNotChosen extends matterFailure<MatterAgentNotChosen>()("AGENT_NO_ENGINE", {
  message: "No agent is chosen in Matter yet.",
  guidance: "Choose an agent in Matter, then try again.",
}) {}
/** A note told to Matter's agent when it isn't there to take it. */
export class MatterAgentNotThere extends matterFailure<MatterAgentNotThere>()("AGENT_UNAVAILABLE", {
  message: "Matter's agent isn't there to take a note.",
  guidance: "Show the person what waits, so they can hand it over themselves.",
}) {}
