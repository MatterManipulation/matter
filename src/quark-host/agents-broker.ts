import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { questionAnswerSchema } from "../sdk/agent-questions-schema.ts";
import { type AgentStamp, agentStampOf } from "../sdk/agent-stamp.ts";
import {
  type AgentForkPlace,
  agentDescriptorSchema,
  agentEngineSchema,
  agentKeySchema,
  agentMessageSchema,
} from "../sdk/agents.ts";
import type { CallAgent } from "../sdk/call-agent.ts";
import { matterFailure } from "../sdk/coded-error.ts";

class AgentRequestInvalid extends matterFailure<AgentRequestInvalid>()("INVALID_INPUT", {
  fields: { reason: Schema.String },
  unsent: ["reason"],
  message: "Matter couldn't read the request about this agent.",
  agentGuidance: ({ reason }) => `That agent request isn't one Matter takes: ${reason}`,
  guidance: "Ask your agent to check the request.",
}) {}

const key = agentKeySchema;
/** What a quark may ask of its own agents. It names agents by key alone:
 * the channel it comes on names the installation. */
export const agentsRequestSchema = Schema.Union([
  /** Opens the agent, making it from `descriptor` when new: answers its
   * state alone. */
  Schema.Struct({
    op: Schema.Literal("open"),
    key,
    descriptor: Schema.optional(
      Schema.Struct({
        ...agentDescriptorSchema.fields,
        engine: Schema.optional(agentDescriptorSchema.fields.engine),
      }),
    ),
  }),
  /** An open agent's whole journal, as a snapshot. */
  Schema.Struct({ op: Schema.Literal("get"), key }),
  Schema.Struct({ op: Schema.Literal("list") }),
  Schema.Struct({ op: Schema.Literal("engines") }),
  Schema.Struct({
    op: Schema.Literal("fork"),
    key,
    turn: Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(256)),
    into: Schema.Struct({
      key,
      name: Schema.optional(agentDescriptorSchema.fields.name),
      folder: Schema.optional(agentDescriptorSchema.fields.folder),
    }),
  }),
  Schema.Struct({ op: Schema.Literal("options"), engine: agentEngineSchema }),
  Schema.Struct({ op: Schema.Literal("send"), key, message: agentMessageSchema }),
  Schema.Struct({ op: Schema.Literal("stop"), key }),
  Schema.Struct({ op: Schema.Literal("retry"), key }),
  /** As the person's picker: an option, never the agent's mode. */
  Schema.Struct({
    op: Schema.Literal("set-option"),
    key,
    option: Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(256)),
    value: Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(512)),
  }),
  Schema.Struct({
    op: Schema.Literal("switch-engine"),
    key,
    engine: agentEngineSchema,
    model: Schema.optionalKey(
      Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(512)),
    ),
  }),
  /** Answers the agent's open question as the agent behind `call`, the
   * call the quark serves: main stamps who answered from that call. */
  Schema.Struct({
    op: Schema.Literal("answer-question"),
    key,
    question: Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(256)),
    answers: questionAnswerSchema,
    call: Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(256)),
  }),
  Schema.Struct({ op: Schema.Literal("delete"), key }),
]);
export type AgentsRequest = typeof agentsRequestSchema.Type;

/** What a quark asked of its agents, as Matter takes it: one that fits no
 * request is refused INVALID_INPUT. The host reads every request through
 * this, and so does the stand-in a test runs a quark against. */
export function agentsRequestOf(request: unknown): AgentsRequest {
  const parsed = Schema.decodeUnknownResult(agentsRequestSchema, {
    onExcessProperty: "error",
  })(request);
  if (Result.isSuccess(parsed)) return parsed.success;
  throw new AgentRequestInvalid({ reason: parsed.failure.message });
}

export class NoCallingAgent extends matterFailure<NoCallingAgent>()("NO_CALLING_AGENT", {
  // A quark that offers it to its window has a bug: nothing for the person to do.
  message: "Only an agent's call can do this.",
}) {}

type Answering = Extract<AgentsRequest, { op: "answer-question" }>;
/** A quark's request as main passes it on: an answer carries the agent
 * behind the call it was made in (`by`), in place of the call. */
export type StampedAgentsRequest =
  | Exclude<AgentsRequest, Answering>
  | (Omit<Answering, "call"> & { by: AgentStamp });

/** `request`, an answer stamped with the agent behind the call it names
 * (`behind`: undefined once that call has ended, `{}` for a call no agent
 * made, as the person's press in the quark's window), never with anything
 * the quark said. The host and the stand-in a test runs a quark against
 * both stamp through this. */
export function stampedRequest(
  request: AgentsRequest,
  behind: (call: string) => { agent?: CallAgent | undefined } | undefined,
): StampedAgentsRequest {
  if (request.op !== "answer-question") return request;
  const { call, ...answer } = request;
  const live = behind(call);
  if (!live) throw new AgentRequestInvalid({ reason: "the call it answers in has ended" });
  if (!live.agent) throw new NoCallingAgent({});
  return { ...answer, by: agentStampOf(live.agent) };
}

/** A fork place is checked in main before it is used. */
export const forkPlaceSchema = Schema.Struct({
  key,
  name: Schema.optional(agentDescriptorSchema.fields.name),
  place: agentDescriptorSchema.fields.place,
}) satisfies Schema.Codec<AgentForkPlace>;
