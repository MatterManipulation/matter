import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type { SubagentCall } from "../../agent/protocol.ts";
import { SubagentNoConversation } from "../../agent/subagent-failures.ts";
import {
  ANSWER_SUBAGENT_DESCRIPTION,
  answerSubagentInput,
  READ_SUBAGENT_DESCRIPTION,
  readSubagentInput,
  SEND_SUBAGENT_DESCRIPTION,
  STOP_SUBAGENT_DESCRIPTION,
  SUBAGENT_DESCRIPTION,
  SUBAGENT_WAIT_MAX_S,
  sendSubagentInput,
  stopSubagentInput,
  subagentInput,
  WAIT_SUBAGENT_DESCRIPTION,
  waitSubagentInput,
} from "../../agent/subagents.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import type { Caller } from "../callers.ts";
import { MainRequests, type PortFailure } from "../ports.ts";
import { type McpRequest, matterTool } from "./table.ts";

/** The conversation a subagent call is about: its caller's own, a
 * helper's included, whose agent acts only on the helpers it started. */
const conversationOf = (
  caller: Caller,
): Effect.Effect<ConversationAddress, SubagentNoConversation> =>
  caller.kind === "agent"
    ? Effect.succeed(caller.conversation)
    : Effect.fail(new SubagentNoConversation());

/** The call, answered by the helpers of its caller's conversation; a
 * start `on` another computer carries that computer, as `on` names it. */
const answered = (tool: SubagentCall["tool"], input: unknown, request: McpRequest, on?: string) =>
  Effect.gen(function* () {
    const main = yield* MainRequests;
    const { caller } = request;
    // Another computer's agent: the tree it starts or acts in here. Its
    // `on` never reaches here: one hop refuses it first.
    if (caller.kind === "computer") {
      const { text, failed } = yield* main.linked(caller, { tool, input });
      return { content: [{ type: "text" as const, text }], ...(failed ? { isError: true } : {}) };
    }
    const conversation = yield* conversationOf(caller);
    const computer = on === undefined ? undefined : yield* main.computerOn(on);
    const { text, failed } = yield* main.subagent(conversation, {
      tool,
      input,
      ...(request.engineCall ? { call: request.engineCall } : {}),
      ...(computer ? { on: computer } : {}),
    });
    return { content: [{ type: "text" as const, text }], ...(failed ? { isError: true } : {}) };
  });

type Failure = SubagentNoConversation | PortFailure | Schema.SchemaError;
// Each changes nothing itself, as an engine's own subagent tool doesn't:
// what a helper does asks for itself. So each runs unasked in every mode.
const reads = { readOnlyHint: true, openWorldHint: false };

/** Matter's subagent tools: start one on any engine, send it a message,
 * stop it, answer its question, read it, wait for them. Only the start is
 * always loaded (`ALWAYS_LOADED_TOOLS`); its answer names the rest. */
export const subagentTools = {
  [MATTER_TOOLS.subagentStart]: matterTool<Failure>()({
    description: SUBAGENT_DESCRIPTION,
    input: subagentInput,
    annotations: reads,
    // Its `on` is resolved here, where the computers are: the agent's
    // process is given the computer, and the input without it.
    run: ({ on, ...input }, request) => answered("start", input, request, on),
  }),
  [MATTER_TOOLS.subagentSend]: matterTool<Failure>()({
    description: SEND_SUBAGENT_DESCRIPTION,
    input: sendSubagentInput,
    annotations: reads,
    run: (input, request) => answered("send", input, request),
  }),
  [MATTER_TOOLS.subagentStop]: matterTool<Failure>()({
    description: STOP_SUBAGENT_DESCRIPTION,
    input: stopSubagentInput,
    annotations: reads,
    run: (input, request) => answered("stop", input, request),
  }),
  [MATTER_TOOLS.subagentAnswer]: matterTool<Failure>()({
    description: ANSWER_SUBAGENT_DESCRIPTION,
    input: answerSubagentInput,
    annotations: reads,
    run: (input, request) => answered("answer", input, request),
  }),
  [MATTER_TOOLS.subagentRead]: matterTool<Failure>()({
    description: READ_SUBAGENT_DESCRIPTION,
    input: readSubagentInput,
    annotations: reads,
    run: (input, request) => answered("read", input, request),
  }),
  [MATTER_TOOLS.subagentWait]: matterTool<Failure>()({
    description: WAIT_SUBAGENT_DESCRIPTION,
    input: waitSubagentInput,
    annotations: reads,
    // It answers by its longest stay; the call outlasts that a little.
    deadlineMs: (SUBAGENT_WAIT_MAX_S + 30) * 1_000,
    run: (input, request) => answered("wait", input, request),
  }),
};
