import { useContext } from "react";
import type { AgentJournal } from "../../sdk/agent-entries.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { QuarkScopeContext } from "../scope.tsx";
import { useConversation } from "./conversation-store.ts";

/** What a window reads of one of its quark's own agents' conversations, by
 * the agent's key: the address of the life Matter has it at (what a
 * `CommandBlock` runs in) and its journal's latest part, with the earlier
 * ones the person read, once read; neither before. Its backend's `Agents.read`
 * reads the whole. */
export interface AgentConversationRead {
  readonly address?: ConversationAddress;
  readonly journal?: AgentJournal;
}

/** One of the quark's own agents' conversations, read while it is drawn. */
export function useAgentConversation(key: string): AgentConversationRead {
  const installation = useContext(QuarkScopeContext)?.installation ?? "";
  const { view } = useConversation({ kind: "quark", installation, key });
  return view.status === "ready" ? { address: view.owner, journal: view.journal } : {};
}
