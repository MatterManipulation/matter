import type { AgentAddress } from "../sdk/tool-caller.ts";
import type { Reachable } from "./agent-address.ts";

export const MATTER_AGENT = "matter-agent";
export const QUARK_AGENT = "quark-agent:";
export const OUTSIDE_AGENT = "outside:";

/** What names an agent outside Matter for as long as its client's session
 * lasts (`CallAgent`'s `id`). Nothing reaches it there: its client reads
 * only what its tools answer. */
export const outsideAddressOf = (session: string): string => `${OUTSIDE_AGENT}${session}`;

/** The address main gives an agent it can reach. It names the agent's record,
 * so it holds across restarts and ends with the record; it isn't a secret, as
 * an installed quark is trusted code that could read Matter's home anyway. */
export function addressOf(agent: Reachable): AgentAddress {
  switch (agent.kind) {
    case "matter":
      return MATTER_AGENT;
    case "quark":
      return `${QUARK_AGENT}${agent.installation}/${agent.key}/${agent.record}`;
  }
}
