import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { agentKeySchema } from "../sdk/agents.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { ParentConversation } from "../sdk/conversations.ts";
import { agentRecordIdSchema } from "../sdk/conversations-schema.ts";
import { AgentUnavailable } from "../sdk/failures.ts";
import { installationSchema } from "../sdk/quark-id.ts";
import type { AgentAddress } from "../sdk/tool-caller.ts";
import {
  addressOf as formatAddress,
  MATTER_AGENT,
  OUTSIDE_AGENT,
  QUARK_AGENT,
} from "./agent-address-format.ts";

class AddressInvalid extends matterFailure<AddressInvalid>()("INVALID_INPUT", {
  message: "That isn't an agent's address.",
  guidance: "Ask your agent to check which conversation it is using.",
  agentGuidance: `Pass the address Matter gave with the agent's tool call, as it came.`,
}) {}

/** A conversation Matter can tell things to: its agent's main one, or one
 * life of a quark's agent. A side question takes no messages, and a helper
 * is reached through its parent, as whom quarks hear it. */
export type Reachable = ParentConversation;

/** The address main gives an agent it can reach. */
export function addressOf(agent: Reachable): AgentAddress {
  return formatAddress(agent);
}

/** The agent an address main gave names (a `CallAgent`'s `id`); an agent
 * outside Matter is refused as one nothing can be told, and anything else as
 * no address, never guessed at. */
export function reachableAt(address: string): Reachable {
  if (address === MATTER_AGENT) return { kind: "matter" };
  if (address.startsWith(OUTSIDE_AGENT)) {
    const description = "An agent outside Matter reads only what its tools answer.";
    throw new AgentUnavailable({ agent: address, reason: "AGENT_OUTSIDE", description });
  }
  if (address.startsWith(QUARK_AGENT)) {
    const parts = address.slice(QUARK_AGENT.length).split("/");
    const [installation, key, record] = parts;
    if (
      parts.length === 3 &&
      installation !== undefined &&
      key !== undefined &&
      record !== undefined &&
      Result.isSuccess(
        Schema.decodeUnknownResult(installationSchema, { onExcessProperty: "error" })(installation),
      ) &&
      Result.isSuccess(
        Schema.decodeUnknownResult(agentKeySchema, { onExcessProperty: "error" })(key),
      ) &&
      Schema.is(agentRecordIdSchema)(record)
    )
      return { kind: "quark", installation, key, record };
  }
  throw new AddressInvalid();
}
