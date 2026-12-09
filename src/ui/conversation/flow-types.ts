// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import type { AgentAuthor, AgentEntry as Entry } from "../../sdk/agent-entries.ts";
import type { CutOffHoldReason } from "../../sdk/cut-off.ts";
import type { SubagentEnd } from "./subagent-reading.ts";
import type {
  JournalMessage,
  ConversationPlan as PlanEntry,
  ConversationTool as ToolEntry,
} from "./types.ts";

type UserEntry = JournalMessage;

type MatterEntry = JournalMessage;

type ProposalEntry = Extract<Entry, { kind: "proposal" }>;

type CompactionEntry = Extract<Entry, { kind: "compaction" }>;

type PageEntry = Extract<Entry, { kind: "page" }>;

export type CardRowEntry = Extract<Entry, { kind: "card" }>;

export type AnswerEntry = Extract<Entry, { kind: "answer" }>;

export type AskedEntry = Extract<Entry, { kind: "asked" }>;

/** One part of the agent's output, in the order it arrived. */
export type Part =
  | { kind: "text"; key: string; text: string; turn: string | null }
  | { kind: "thought"; key: string; text: string; ids?: readonly string[] }
  /** A call, with the work of the subagent it started under it, as it came,
   * and, for one that started a subagent, its row's line (`subagentPreview`). */
  | { kind: "tool"; key: string; call: ToolEntry; work: Part[]; preview?: string }
  /** Calls that follow one another, as one line that names the one running. */
  | { kind: "tools"; key: string; parts: WorkPart[] }
  /** Subagents started together, a row each, which stay in view once the turn folds. */
  | { kind: "subagents"; key: string; calls: ToolPart[] }
  | { kind: "page"; key: string; page: PageEntry }
  /** What a call showed where its engine names no call for it to sit under. */
  | { kind: "card"; key: string; row: CardRowEntry }
  /** A plan it proposed, where it proposed it: a later one replaces those before. */
  | { kind: "proposal"; key: string; proposal: ProposalEntry }
  /** How the person answered an approval that names no step, where they answered. */
  | { kind: "answer"; key: string; answer: AnswerEntry }
  /** What the agent asked the person and how they answered, in place of the call that asked. */
  | { kind: "asked"; key: string; asked: AskedEntry };

/** A counted run owns the steps and thoughts in their journal order. */
export type WorkPart = Extract<Part, { kind: "tool" | "thought" }>;

export type ToolPart = Extract<Part, { kind: "tool" }>;

/** Steps alike, said in a few words, how many they are, and how many failed
 * and how many the person declined. */
export interface StepGroup {
  text: string;
  count: number;
  failed: number;
  declined: number;
}

/** A finished turn's steps, folded under the line that says how long it worked. */
export interface Fold {
  steps: Part[];
  /** What was done: its calls as they came, then its thinking. */
  summary: StepGroup[];
}

/** One row of the conversation as it reads. */
export type Row =
  | { kind: "user"; key: string; entry: UserEntry }
  /** Matter's own message to its agent, which goes as the person's do. */
  | { kind: "matter"; key: string; entry: MatterEntry }
  /** What the agent said and did in one turn, and its checklist, which reads
   * last, near where the answer grows. Each turn is a row of its own, one it
   * started by itself too, as when a subagent's return wakes it; a message
   * steered into a turn parts it in two. Once the turn has ended with an
   * answer and none of its subagents runs, its steps fold above that answer;
   * its subagents stay where they started. */
  | {
      kind: "agent";
      key: string;
      at: number;
      parts: Part[];
      plan?: PlanEntry;
      author: AgentAuthor | undefined;
      /** Its turn, which says how it ended; none for output outside a turn. */
      turn: string | null;
      fold?: Fold;
      /** How long its turn took, in milliseconds, once it ended with an
       * answer or the person's stop, when its start is known: its fold's line
       * says it, and a turn with nothing to fold says nothing. */
      took?: number;
      /** Its turn ran in its engine's Fast mode. */
      fast?: true;
      /** Its number among the answers, which names its controls apart. */
      ordinal: number;
      /** How its turn ended, on the last answer of a turn that ended: what its menu offers. */
      end?: TurnEnd;
      /** It is the conversation's a fork came from, carried above the fork's
       * first line up to the turn it was cut at. */
      inherited?: true;
    }
  /** Where Matter told its agent how a subagent's work ended, or that it
   * asks: that subagent's row, as it was then (`SubagentRow`'s `ended`). */
  | {
      kind: "subagent-ended";
      key: string;
      part: ToolPart;
      end: SubagentEnd;
      to: AgentAuthor | undefined;
    }
  | { kind: "compaction"; key: string; entry: CompactionEntry }
  /** Where a fork starts: what it was forked from. */
  | { kind: "fork"; key: string; entry: Extract<Entry, { kind: "fork" }> }
  | {
      kind: "line";
      key: string;
      tone: "info" | "problem" | "divider";
      text: string;
      author: AgentAuthor | undefined;
      turn: string | null;
      /** A note that came while its turn ran, read after it. */
      held?: true;
      /** A cut-off turn's line that shows the Settings link. */
      cutOff?: true;
      /** The turn end it says, for a turn that failed, and whether it is the
       * conversation's latest: what Continue at reset offers under it. */
      end?: TurnEnd;
      latest?: true;
    };

/** A turn's end, as its entry records it. */
export type TurnEnd = Extract<Entry, { kind: "turn" }> & { heldCutOff?: CutOffHoldReason };
