// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import type { EntryDetailsPart } from "./conversation-store.ts";
import type { Part, Row } from "./flow-types.ts";
import type { answersByCall, SubagentWaits, waitingCalls } from "./requests.ts";
import type { ConversationPlace } from "./Transcript.tsx";
import type { ConversationRequest } from "./types.ts";

/** The journal the transcript draws, for what reads beside its rows: who
 * asked a question. A subagent's row reads its line from its part (`rowsOf`). */
export const SubagentJournal = createContext<readonly AgentEntry[]>([]);

/** The request the panel over the box shows now (`useAskInFrontOf`): its
 * card is the ask, so neither its step nor the live line says it again. None
 * where no panel shows, as a transcript drawn alone. */
export const AskedNow = createContext<ConversationRequest | undefined>(undefined);

/** The subagents waiting for the person, by their calls' records, and on
 * what (`waitingSubagents`): every row of one, in the chat, the list over the box
 * and its own view, reads it here. */
export const SubagentsWaiting = createContext<SubagentWaits>(new Map());

/** What waits for the person on a step, by the record of the call it is for. */
export const AskedUnder = createContext<ReturnType<typeof waitingCalls>>({});

/** A request as React and its place know it, whoever's it is. */
export const requestKey = (request: ConversationRequest) =>
  request.kind === "confirmation"
    ? `confirmation:${request.request.id}`
    : `${request.owner.kind === "quark" ? `${request.owner.installation}/${request.owner.key}` : "matter"}:${request.kind}:${request.kind === "approval" ? request.approval.id : request.question.id}`;

/** How the person answered each step's approval, by the step's record. */
export const AnsweredUnder = createContext<ReturnType<typeof answersByCall>>({});

/** Whether an answer is the conversation's latest: the gluons its calls
 * showed start open there, and folded in every answer before it. */
export const LatestAnswer = createContext(false);

/** The call the latest jump asked for and those it sits under, and when it
 * was asked: a fold or a call holding one opens for it. */
export const NO_JUMP: { calls: ReadonlySet<string>; at?: number } = { calls: new Set() };

export const Reveal = createContext(NO_JUMP);

/** The ID of the step a turn at work is on, which its row draws where the step
 * comes, as running: from running to
 * done the call stays one row in one place, its open details and focus kept. */
export const LiveStep = createContext<string | undefined>(undefined);

/** Quotes an answer whole into the person's next message, where the
 * conversation takes quotes: its words, who wrote them, and the record they end in. */
export const Quoting = createContext<
  ((text: string, from: string, source: string) => void) | undefined
>(undefined);

/** On-demand detail hydration for entries whose heavy payload was trimmed on
 * initial window transfer (`conversation.entry`). */
export interface EntryDetailsRead extends EntryDetailsPart {
  load(ids: readonly string[]): Promise<boolean>;
}
export const EntryDetailsContext = createContext<EntryDetailsRead | undefined>(undefined);

/** What the person opened and closed in a conversation, by each fold's or
 * step's key, kept with it (`ConversationPlace`) so it reads as they left it
 * when it is drawn again. */
export const Folds = createContext<ConversationPlace | undefined>(undefined);

export const Finding = createContext<{ keys: ReadonlySet<string>; at: number }>({
  keys: new Set(),
  at: 0,
});

/** Closed folds mount only when opened, including by the current Find match. */
export function FindFold({
  foldKey,
  open,
  children,
  className,
}: {
  foldKey: string;
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  const finding = useContext(Finding);
  return open || finding.keys.has(foldKey) ? (
    <div hidden={!open} data-find-fold={foldKey} className={className}>
      {children}
    </div>
  ) : null;
}

/** Whether a fold or a call is open, by `key`: the person opens and closes
 * it, as they left it last, and a jump to a call it holds opens it once,
 * leaving it theirs to close again. Until then it is `opens` as it was when
 * drawn, or, with `follows`, as it is now, so a live transcript draws what a
 * fresh one would (the newest task's card alone). */
export function useOpen(
  key: string,
  holds: (calls: ReadonlySet<string>) => boolean,
  opens = false,
  follows = false,
) {
  const folds = useContext(Folds);
  const jump = useContext(Reveal);
  const finding = useContext(Finding);
  // Undefined, while it follows `opens`, until the person, a jump or Find sets it.
  const [set, setShown] = useState(() => folds?.folds.get(key) ?? (follows ? undefined : opens));
  const open = set ?? opens;
  const [answered, setAnswered] = useState<number>();
  const [found, setFound] = useState(0);
  if (finding.at !== found && finding.keys.has(key)) {
    setFound(finding.at);
    setShown(true);
  }
  if (jump.at !== undefined && jump.at !== answered && holds(jump.calls)) {
    setAnswered(jump.at);
    setShown(true);
  }
  useEffect(() => {
    if (
      (finding.keys.has(key) || (jump.at !== undefined && answered === jump.at)) &&
      open &&
      folds?.folds.get(key) !== true
    ) {
      folds?.folds.set(key, true);
      folds?.changed?.();
    }
  }, [finding, folds, key, open, jump.at, answered]);
  const setOpen = useCallback(
    (now: boolean) => {
      folds?.folds.set(key, now);
      folds?.changed?.();
      setShown(now);
    },
    [folds, key],
  );
  return [open, setOpen] as const;
}

/** Whether a row draws any of the calls a jump opened. */
export function holds(row: Row, reveal: ReadonlySet<string>): boolean {
  if (reveal.size === 0 || row.kind !== "agent") return false;
  return (
    row.parts.some((part) => partHolds(part, reveal)) ||
    (row.fold?.steps.some((part) => partHolds(part, reveal)) ?? false)
  );
}

export function partHolds(part: Part, reveal: ReadonlySet<string>): boolean {
  if (reveal.has(part.key)) return true;
  if (part.kind === "tool") return part.work.some((each) => partHolds(each, reveal));
  if (part.kind === "tools") return part.parts.some((part) => partHolds(part, reveal));
  if (part.kind === "subagents") return part.calls.some((each) => partHolds(each, reveal));
  return false;
}
