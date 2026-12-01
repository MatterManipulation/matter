import type { AgentKey } from "../sdk/agents.ts";
import type { CallAgent } from "../sdk/call-agent.ts";

/** The agent behind a call as main carries it from where the call began:
 * what every quark it reaches hears (`known`), and for a quark's agent whose
 * it is, which no quark hears and only `ownAgentOf` reads. */
export interface StampedAgent {
  readonly known: CallAgent;
  readonly owner?: { readonly installation: string; readonly key: AgentKey };
}

/** The agent's key for the installation whose own it is, and for no other:
 * ownership follows the original agent through relays, never the immediate
 * caller. */
export const ownAgentOf = (
  agent: StampedAgent | undefined,
  receivingInstallation: string,
): AgentKey | undefined =>
  agent?.owner?.installation === receivingInstallation ? agent.owner.key : undefined;
