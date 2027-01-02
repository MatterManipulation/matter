import type { Entry, Sender } from "../home/transcript.ts";
import type { AgentChoice } from "../sdk/agent-state.ts";
import type { AgentDescriptor } from "../sdk/agents.ts";
import type { QuarkConversation } from "../sdk/conversations.ts";
import type { SessionView } from "./view.ts";
/** An agent's state and journal at one sequence number: a change numbered
 * after it is news, one before it is already in. */
export interface QuarkAgentSnapshot {
  seq: number;
  view: SessionView;
  settled: boolean;
  /** It answered: `settled` but for background work, which the person isn't kept waiting on. */
  answered: boolean;
  entries: Entry[];
  /** The place of each of them in the journal's order (`makePlaces`). */
  places: Record<string, number>;
  /** The feed that numbers it, and the news each record was last told with. */
  feed: string;
  told: Record<string, number>;
  /** A move to another engine on its way, or why it failed. */
  engineChoice?: AgentChoice;
  /** The agent's record ID: one made again under its key has another. */
  record: string;
}
export interface QuarkAgentChange {
  owner: QuarkConversation;
  seq: number;
  entries?: Entry[];
  places?: Record<string, number>;
  /** Where the text of each entry that only grew goes on (`FeedNews`). */
  grown?: Record<string, number>;
  feed: string;
  /** With `settled`, read from the journal as it is now, and who the agent
   * is, for the person's card. */
  view?: SessionView;
  settled?: boolean;
  answered?: boolean;
  engineChoice?: AgentChoice;
  about?: AgentAbout;
}
/** Matter's agent's conversation at one sequence number, as a quark agent's is;
 * it has no record, having one life. */
export type MatterSnapshot = Omit<QuarkAgentSnapshot, "record">;
/** News of Matter's agent's conversation, numbered after its snapshot. */
export type MatterChange = Omit<QuarkAgentChange, "owner" | "about">;
/** Who an agent is, as the person reads it on Matter's card. */
export interface AgentAbout {
  quark: Sender;
  name: string;
  place?: string;
  /** Where its quark's window shows it (`AgentDescriptor.opens`). */
  opens?: NonNullable<AgentDescriptor["opens"]>;
}
