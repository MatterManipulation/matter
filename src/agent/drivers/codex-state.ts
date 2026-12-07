import type * as codex from "./codex-schemas.ts";
import type { EngineEvent, ToolReport } from "./engine.ts";
import { UnderCallJoin } from "./under-call-join.ts";

type SubagentState = Extract<EngineEvent, { kind: "subagent" }>["state"];
export interface Turn {
  thread: string;
  /** Matter's ID for it: one Matter started, or one the engine began itself
   * once it does work Matter shows (Codex's own ID). `null` for any other the
   * engine began, as a compaction, and for a subagent's. */
  matter: string | null;
  ended: boolean;
  /** Whether its requests are counted: only when the thread's total before
   * it is known, so a reading that repeats an older request isn't counted. */
  counted: boolean;
  /** What its requests cost so far, summed. */
  spent?: codex.Tokens;
  /** The words of each question it asked without waiting, as `askedWords`
   * reads them: its card says them, so a message saying the same is held. */
  questions?: string[];
}
export type Item =
  | {
      kind: "text";
      final: boolean;
      said: string;
      ended: boolean;
      /** Begun after a question asked without waiting: the question's words,
       * while what it said so far is no more than them (`echoes`). */
      held?: readonly string[];
    }
  | {
      /** A question asked without waiting: its card's, never a reply. */
      kind: "question";
      ended: boolean;
    }
  | {
      kind: "thought";
      said: string;
      part: number;
      ended: boolean;
    }
  | {
      kind: "tool";
      report: ToolReport;
      ended: boolean;
    }
  | {
      kind: "seen";
    };
/** What a thread runs on, as Codex's settings for it say. */
export interface ThreadSettings {
  model?: string | null;
  reasoningEffort?: string | null;
}
export interface Child {
  call: string;
  turn: string | null;
  /** The parent turn that last started or interacted with this subagent. */
  parentTurn?: string;
  state?: SubagentState;
  /** Codex's ID for the turn its thread runs now. */
  running?: string;
}
interface Compaction {
  item: string;
  turn: string;
  trigger: "auto" | "manual";
  before?: number;
  after?: number;
}

export function codexState() {
  return {
    turns: new Map<string, Turn>(),

    /** Cards main made, each waiting for the call whose result names it, or the other way round. */
    join: new UnderCallJoin(),

    /** Codex's ID for each of Matter's turns still running. */
    byMatter: new Map<string, string>(),

    /** Matter's turn sent, until Codex says which of its turns it is. */
    pending: undefined as string | undefined,

    /** Main-thread turns that began while Matter's was on its way, with their
     * notifications so far. Whose each is waits for Codex's answer to Matter's
     * `turn/start`, or for its message under Matter's client ID: a turn of the
     * engine's own, as a compaction's, never takes Matter's. */
    unclaimed: new Map<
      string,
      {
        method: string;
        params: unknown;
      }[]
    >(),

    /** The main thread's turn now running. */
    current: undefined as string | undefined,

    /** Each item of a running turn, and the turn it is in: a turn's items
     * leave with it, since nothing names them after. */
    items: new Map<string, Item>(),

    itemTurns: new Map<string, string>(),

    /** Each subagent's thread: the call that spawned it, whose turn its work
     * is, as Claude's is, however long it runs on after, and its life so far. */
    children: new Map<string, Child>(),

    /** The client IDs Matter sent its messages under: a user message with
     * another came from another client of the session. */
    sent: new Set<string>(),

    /** Matter's turns whose prompt Codex writes itself, as its review's: their
     * user messages are Codex's, not another client's. */
    codexPrompts: new Set<string>(),

    compaction: undefined as Compaction | undefined,

    /** The compaction Matter asked for, until its turn ends: Codex runs it in
     * a turn of its own, the next it begins, and `done` once it compacted. */
    asked: undefined as
      | {
          turn?: string;
          done: boolean;
        }
      | undefined,

    /** The main thread's tokens: in all (a resumed one's, from its first
     * reading on), and in context at the latest reading. */
    total: undefined as codex.Tokens | undefined,

    inContext: undefined as number | undefined,

    /** Each plan limit as last read, merged with the sparse updates since. */
    limits: new Map<string | null, codex.RateLimit>(),

    quota: undefined as string | undefined,
  };
}
