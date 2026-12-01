import type { AgentAccess } from "./agents.ts";

export type { CallAgent } from "./call-agent-schema.ts";

/** What changed about an agent that called this quark: how it may work, or
 * that it is gone for good (its client left, its conversation ended). */
export type CallAgentChange =
  | { agent: string; access: AgentAccess }
  | { agent: string; gone: true };
