import type { AgentApproval, AgentQuestion } from "../../sdk/agent-controls.ts";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import type { AgentState } from "../../sdk/agent-state.ts";
import type { ConfirmationRequest } from "../../sdk/confirmations.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";

export type ConversationTool = Extract<AgentEntry, { kind: "tool" }>;
export type ConversationPlan = Extract<AgentEntry, { kind: "plan" }>;
export type JournalMessage = Extract<AgentEntry, { kind: "message" }>;
export type {
  AgentApproval as ConversationApproval,
  AgentQuestion as ConversationQuestion,
} from "../../sdk/agent-controls.ts";

/** A request keeps the owner it was displayed for, even if the selected agent
 * changes. `helper`: one of a helper's, shown over its parent's box, and its
 * row there. */
export type ConversationRequest = {
  owner: ConversationAddress;
  name?: string;
  helper?: { call: string; name: string };
} & (
  | { kind: "approval"; approval: AgentApproval }
  | { kind: "question"; question: AgentQuestion }
  // A request main holds that its agent's call raised, which the waiting card shows too.
  | { kind: "confirmation"; request: ConfirmationRequest }
);

export type ConversationOption = AgentState["options"][number];
