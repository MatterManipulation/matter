import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import type { AgentControlResult } from "../../sdk/agent-controls.ts";
import type { QuestionDraft } from "../../sdk/agent-questions.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import type { ConversationControls } from "./controls.ts";

type Side = Extract<ConversationAddress, { kind: "side" }>;

const NOT_SHOWN: AgentControlResult = {
  ok: false,
  problem: { message: "This conversation isn't open." },
};

/** A conversation's side question, one at a time, asked over the controls
 * its conversation last gave it (`over`): each asked opens after the one
 * before has, and ends it first; once the lane is ended, one that opens is
 * closed as it arrives. */
function sideLane(changed: () => void) {
  let open: Side | undefined;
  let ended = false;
  let turn: Promise<unknown> = Promise.resolve();
  let sideQuestions: ConversationControls["side"] | undefined;
  const show = (side: Side | undefined) => {
    open = side;
    changed();
  };
  return {
    shown: () => open,
    /** The controls of its computer as its conversation reaches it now. */
    over: (controls: ConversationControls["side"]) => {
      sideQuestions = controls;
    },
    ask: (
      owner: Extract<ConversationAddress, { kind: "matter" | "quark" }>,
    ): Promise<AgentControlResult> => {
      const asked = turn.then(async (): Promise<AgentControlResult> => {
        const through = sideQuestions;
        if (!through) return NOT_SHOWN;
        if (open) {
          const closed = await through.close(open);
          if (!closed.ok) return closed;
          show(undefined);
        }
        const opened = await through.open(owner);
        if (!opened.ok) return opened;
        if (ended) {
          void through.close(opened.conversation);
          return NOT_SHOWN;
        }
        show(opened.conversation);
        return { ok: true };
      });
      turn = asked;
      return asked;
    },
    /** Its own panel closed it. */
    closed: () => show(undefined),
    end: () => {
      ended = true;
      if (open) void sideQuestions?.close(open);
    },
  };
}
type SideLane = ReturnType<typeof sideLane>;

/**
 * What is kept of each computer's conversations while they aren't drawn: the
 * side question open beside each, and what the person had chosen or typed on
 * the questions waiting in them, by question. Ended, each side question is
 * closed; a lane or drafts asked for after are new.
 */
export class ConversationKeeps {
  private readonly sides = new Map<string, SideLane>();
  private readonly drafts = new Map<string, Map<string, QuestionDraft>>();
  private readonly listeners = new Set<() => void>();
  private readonly changed = () => {
    for (const listener of [...this.listeners]) listener();
  };

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** The side question lane of conversation `conversation` (its `targetKey`) on `computer`. */
  side(computer: string, conversation: string): SideLane {
    const key = JSON.stringify([computer, conversation]);
    const known = this.sides.get(key);
    if (known) return known;
    const made = sideLane(this.changed);
    this.sides.set(key, made);
    return made;
  }

  /** The side question open beside `conversation` on `computer`, if any. */
  shown(computer: string, conversation: string): Side | undefined {
    return this.sides.get(JSON.stringify([computer, conversation]))?.shown();
  }

  /** The drafts of the questions waiting on `computer`, by question. */
  questionDrafts(computer: string): Map<string, QuestionDraft> {
    const known = this.drafts.get(computer);
    if (known) return known;
    const made = new Map<string, QuestionDraft>();
    this.drafts.set(computer, made);
    return made;
  }

  /** Ends what is kept of every computer `keep` doesn't name, or of all. */
  end(keep: (computer: string) => boolean = () => false) {
    let ended = false;
    for (const [key, lane] of this.sides) {
      const [computer] = JSON.parse(key) as [string, string];
      if (keep(computer)) continue;
      lane.end();
      this.sides.delete(key);
      ended = true;
    }
    for (const computer of this.drafts.keys()) if (!keep(computer)) this.drafts.delete(computer);
    if (ended) this.changed();
  }
}

const KeepsContext = createContext<ConversationKeeps | undefined>(undefined);

/** What the window drawn under keeps across a switch of computer, if it keeps any. */
export const useWindowKeeps = () => useContext(KeepsContext);

/**
 * Keeps, for the conversation window drawn inside it, each computer's side
 * questions and question drafts while another computer's conversation is
 * shown: what is in its keyed pane goes with a switch, what is here doesn't.
 * Each ends with this, as the window closes, or once its computer is no
 * longer among `computers` (those it can show; null while not known).
 */
export function KeptPerComputer({
  computers,
  children,
}: {
  computers: ReadonlySet<string> | null;
  children: ReactNode;
}) {
  const [keeps] = useState(() => new ConversationKeeps());
  useEffect(() => () => keeps.end(), [keeps]);
  useEffect(() => {
    if (computers) keeps.end((computer) => computers.has(computer));
  }, [keeps, computers]);
  return <KeepsContext value={keeps}>{children}</KeepsContext>;
}
