import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { AgentControlResult } from "../../sdk/agent-controls.ts";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import type { CutOffHoldReason } from "../../sdk/cut-off.ts";
import { type Problem, problemLine, problemOf } from "../../sdk/errors.ts";
import type { ScheduleView } from "../../sdk/schedules.ts";
import { ActionMenu, useActionMenu } from "../action-menu.tsx";
import { useHand } from "../hand.ts";
import { Icon, type IconName } from "../icons.tsx";
import { resetTime, useClockStyle, useNow } from "../relative-time.ts";
import { Tooltip } from "../Tooltip.tsx";
import type { TurnEnd } from "./flow-types.ts";
import { ConversationHostContext } from "./host.ts";
import { turnLine } from "./turn-lines.ts";

export type { TurnEnd } from "./flow-types.ts";

// A usage-limit row's words that the clock doesn't change.
const LIMIT_REACHED = "Limit reached";
/** With no reset time from the engine, while the turn is the latest. */
const LIMIT_NO_RESET = "no reset time given";
const LIMIT_NEXT = "Choose another agent or model below, or try again later.";
/** A helper runs what its agent started it on: that agent can start another. */
const LIMIT_NEXT_HELPER =
  "The agent that started it can start another on another model, or try again later.";
/** Under the first message the limit holds, beside Send now. */
const LIMIT_HOLDS = "Waits for the limit";

/** One thing an answer's menu offers. */
interface MenuItem {
  id: string;
  name: string;
  icon: IconName;
  cost?: string | undefined;
  act(): Promise<AgentControlResult> | undefined;
}

/** New chat from here at a turn's end that offers a fork: the plain fork, and
 * past the engine's cache, where a fork reads it all again, what that costs
 * with the cheaper summary first. */
function forkItems(end: TurnEnd | undefined, actions: TranscriptActions): MenuItem[] {
  const { fork } = actions;
  if (end?.outcome !== "completed" || !fork || !end.fork) return [];
  const cold =
    end.fork.rereads !== undefined &&
    (actions.forkCachedUntil === undefined || Date.now() >= actions.forkCachedUntil);
  const plain: MenuItem = {
    id: "fork",
    name: "New chat from here",
    icon: "conversation",
    cost: cold && end.fork.rereads ? "Uses more of your limit" : undefined,
    act: () => fork(end.id, false),
  };
  return cold
    ? [
        {
          id: "summary",
          name: "New chat from a summary",
          icon: "read",
          act: () => fork(end.id, true),
        },
        plain,
      ]
    : [plain];
}

/**
 * What the person can do from a conversation's transcript beyond answering:
 * each is there only where the conversation offers it.
 */
export interface TranscriptActions {
  /** The person's messages steered into the running turn that its agent
   * hasn't gone on from (`AgentState.sendNow`): they show waiting. */
  waiting?: ReadonlySet<string>;
  /** The person's messages a usage limit holds while no turn runs
   * (`AgentState.sendNow` then), and Send now, which sends them as they are. */
  held?: { readonly ids: ReadonlySet<string>; send(): Promise<AgentControlResult> };
  /** Opens this conversation's model picker from a provider failure. */
  chooseModel?(): void;
  /** New chat from here (a fork), at a finished turn whose end offers it. */
  fork?(turn: string, summary: boolean): Promise<AgentControlResult>;
  /** Until when a fork reads from the engine's cache (`AgentState.forkCachedUntil`). */
  forkCachedUntil?: number;
  /** A side question, beside the conversation. */
  side?(): Promise<AgentControlResult>;
  /** Continue at the reset, on a turn its plan's usage limit failed. */
  continueAt?(turn: string): Promise<AgentControlResult>;
  /** Carry on a cut-off turn held for the person. */
  continueCutOff?(turn: string): Promise<AgentControlResult>;
  /** A turn's ID whose cut-off holds queued messages until Continue is pressed. */
  cutOffHeld?: string;
  /** Takes a schedule away, as Cancel on a scheduled continue does. */
  cancelSchedule?(id: string): Promise<AgentControlResult>;
  /** Puts an answer's words into the person's next message, in the
   * conversation a side question was asked from. */
  quoteInChat?(text: string): void;
  /** Opens a subagent's work in place of the conversation, by its call's record. */
  openSubagent?(call: string): void;
  /** The subagent whose work occupies the conversation column. */
  openedSubagent?: string;
}

export const TranscriptActionsContext = createContext<TranscriptActions>({});

/** A pressed control's run: busy until it settles, and why it failed after,
 * until pressed again. A press while it runs does nothing. Busy, a control
 * says so with `aria-disabled` rather than `disabled`, which would lose the
 * focus to the page at the next frame. */
function useRun() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const run = async (action: () => Promise<AgentControlResult>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(undefined);
    // One that throws at once settles as one that fails.
    const result = await Promise.resolve()
      .then(action)
      .catch(
        (error: unknown): AgentControlResult => ({
          ok: false,
          problem: { message: error instanceof Error ? error.message : String(error) },
        }),
      );
    running.current = false;
    if (!mounted.current) return;
    if (!result.ok) setProblem(result.problem);
    setBusy(false);
  };
  return { busy, problem, run };
}

/** A share sheet's answer as a menu's act says it: one that didn't open is said. */
const shared = (opened: Promise<boolean>): Promise<AgentControlResult> =>
  opened.then(
    (open) => (open ? { ok: true } : { ok: false, problem: { message: "Sharing didn't open." } }),
    (cause: unknown) => ({ ok: false, problem: problemOf(cause) }),
  );

/**
 * What a finished answer offers in its menu: Share where the device has a
 * share sheet, New chat from here and, where
 * the cache is cold, New chat from a summary first, the plain one saying it
 * uses more of the person's limit as the engine reads it all again; and a
 * side question. Nothing shows where none is offered.
 */
export function AnswerMenu({
  end,
  label,
  text,
}: {
  end: TurnEnd | undefined;
  label: string;
  /** Its words, which Share gives the device's share sheet where it has one. */
  text?: string | undefined;
}) {
  const actions = useContext(TranscriptActionsContext);
  const { sharing } = useHand();
  const { busy, problem, run } = useRun();
  const menu = useActionMenu({ disabled: busy });
  const share: MenuItem[] =
    sharing.kind === "sheet" && text
      ? [
          {
            id: "share",
            name: "Share",
            icon: "share",
            act: () => shared(sharing.share({ kind: "text", text })),
          },
        ]
      : [];
  const side: MenuItem[] =
    actions.side && end
      ? [
          {
            id: "side",
            name: "Side question",
            icon: "question",
            cost: "Ask about this without adding to the chat",
            act: () => actions.side?.(),
          },
        ]
      : [];
  const groups = [share, forkItems(end, actions), side].map((group) =>
    group.map((item) => ({
      label: item.name,
      icon: item.icon,
      detail: item.cost,
      onSelect: () => void run(async () => (await item.act()) ?? { ok: true }),
    })),
  );
  if (groups.every((group) => group.length === 0)) return null;
  return (
    <span className="conversation-answer-menu">
      <Tooltip label="More">
        <button
          {...menu.button}
          type="button"
          className="conversation-more"
          aria-label={`More for ${label}`}
          // Busy, it keeps the focus its menu gave back as it closed.
          aria-disabled={busy || undefined}
        >
          <Icon name="more" />
        </button>
      </Tooltip>
      <ActionMenu menu={menu} label={`More for ${label}`} groups={groups} />
      {problem && (
        <span className="conversation-answer-problem" role="alert">
          {problemLine(problem)}
        </span>
      )}
    </span>
  );
}

/**
 * A turn its plan's usage limit stopped: "Limit reached", with when it
 * resets in the person's own time where the engine said, and what follows.
 * Matter set it to continue by itself then (`ResetRule`), unless the
 * person's fallback took it over: Cancel takes that back, after which
 * Continue then sets it again while the reset is still to come and the turn
 * is the conversation's latest. A run skipped says why; one sent shows as
 * its message; once the conversation moved on, the limit alone shows. An
 * engine that gave no reset time continues nothing by itself: while it is the
 * latest turn, the row says so and what the person can do now.
 */
export function UsageLimit({
  row,
  end,
  latest,
  schedules,
  helper,
}: {
  /** Its row's key, which find and the kept place read it by. */
  row: string;
  end: TurnEnd;
  /** Whether it is the conversation's latest turn. */
  latest: boolean;
  schedules: readonly ScheduleView[] | undefined;
  /** A helper's own: its box has no agent or model to choose. */
  helper?: boolean;
}) {
  const actions = useContext(TranscriptActionsContext);
  const now = useNow();
  const clock = useClockStyle();
  const { busy, problem, run } = useRun();
  const scheduled = schedules?.find(
    ({ repeat }) => repeat.kind === "reset" && repeat.turn === end.id,
  );
  const resetsAt =
    end.outcome === "failed" && end.cause?.kind === "usageLimit" ? end.cause.resetsAt : undefined;
  const when = resetsAt === undefined ? undefined : resetTime(resetsAt, now, clock);
  const unknown = latest && resetsAt === undefined;
  // Moved on since, it won't continue: its run is skipped as it comes due.
  const waiting = latest && scheduled?.on === true && scheduled.next !== undefined;
  const after =
    scheduled && !waiting ? (
      scheduled.last?.outcome === "skipped" && (
        <span data-tone="warn">Didn't continue: {scheduled.last.reason}</span>
      )
    ) : scheduled ? (
      <>
        <span>Continues then</span>
        {actions.cancelSchedule && (
          <button
            type="button"
            className="conversation-continue-cancel"
            aria-label={`Cancel continuing at ${when}`}
            aria-disabled={busy || undefined}
            onClick={() =>
              void run(
                () => actions.cancelSchedule?.(scheduled.id) ?? Promise.resolve({ ok: true }),
              )
            }
          >
            Cancel
          </button>
        )}
      </>
    ) : (
      latest &&
      resetsAt !== undefined &&
      resetsAt > now &&
      actions.continueAt && (
        <button
          type="button"
          className="conversation-continue-at"
          aria-disabled={busy || undefined}
          onClick={() =>
            void run(() => actions.continueAt?.(end.id) ?? Promise.resolve({ ok: true }))
          }
        >
          Continue then
        </button>
      )
    );
  return (
    <div className="conversation-continue" data-row={row} data-scheduled={waiting ? "" : undefined}>
      <span className="conversation-continue-limit">
        {LIMIT_REACHED}
        {when ? ` · resets ${when}` : unknown ? ` · ${LIMIT_NO_RESET}` : ""}
      </span>
      {unknown ? <span>{helper ? LIMIT_NEXT_HELPER : LIMIT_NEXT}</span> : after}
      {problem && <span role="alert">{problemLine(problem)}</span>}
    </div>
  );
}

/** Under the first message a usage limit holds: it waits, and Send now
 * sends what waits to the engine as it is, without waiting for the limit. */
export function HeldByLimit() {
  const { held } = useContext(TranscriptActionsContext);
  const { busy, problem, run } = useRun();
  if (!held) return null;
  return (
    <>
      <span>{LIMIT_HOLDS}</span>
      <button
        type="button"
        className="conversation-user-send"
        aria-disabled={busy || undefined}
        onClick={() => void run(held.send)}
      >
        Send now
      </button>
      {problem && <span data-tone="danger">{problemLine(problem)}</span>}
    </>
  );
}

/** Quote in chat, on an answer to a side question: its words go into the
 * person's next message in the conversation it was asked from, as a quote,
 * sent only when they send it. */
export function QuoteInChat({ text, label }: { text: string; label: string }) {
  const { quoteInChat } = useContext(TranscriptActionsContext);
  const [quoted, setQuoted] = useState(false);
  if (!quoteInChat || !text.trim()) return null;
  return (
    <button
      type="button"
      className="conversation-quote-in-chat"
      aria-label={`${quoted ? "Quoted" : "Quote in chat"} ${label}`}
      data-done={quoted ? "" : undefined}
      onClick={() => {
        quoteInChat(text);
        setQuoted(true);
      }}
    >
      {quoted ? "Quoted" : "Quote in chat"}
    </button>
  );
}

/** A fork's first line: the chat it started from, and whether from a summary of it. */
export function ForkedFrom({ entry }: { entry: Extract<AgentEntry, { kind: "fork" }> }) {
  return (
    <p className="conversation-line conversation-forked" data-row={entry.id} data-tone="info">
      {entry.summary ? "Started from a summary of " : "Started from "}
      <span>{entry.from.title}</span>
    </p>
  );
}

/** Why a cut-off turn waits for the person, with its one carry-on action. */
export function HeldCutOff({
  row,
  end,
  reason,
}: {
  row: string;
  end: TurnEnd;
  reason: CutOffHoldReason;
}) {
  const actions = useContext(TranscriptActionsContext);
  const openSettings = useContext(ConversationHostContext)?.openResumeSettings;
  const { busy, problem, run } = useRun();
  const label =
    reason === "again"
      ? "Stopped unexpectedly again after resuming."
      : reason === "old"
        ? "Interrupted over a day ago."
        : `${turnLine(end) ?? "Interrupted while this was running"}.`;
  return (
    <div className="conversation-continue" data-row={row}>
      <span data-tone="warn">{label}</span>
      {(actions.continueCutOff || openSettings) && (
        <span className="conversation-continue-actions">
          {actions.continueCutOff && (
            <button
              type="button"
              className="conversation-continue-at"
              aria-disabled={busy || undefined}
              onClick={() =>
                void run(() => actions.continueCutOff?.(end.id) ?? Promise.resolve({ ok: true }))
              }
            >
              {busy ? "Continuing…" : "Continue"}
            </button>
          )}
          {openSettings && (
            <button type="button" className="conversation-line-link" onClick={openSettings}>
              Settings
            </button>
          )}
        </span>
      )}
      {problem && <span role="alert">{problemLine(problem)}</span>}
    </div>
  );
}

/** A failed provider connection leads straight to this conversation's picker. */
export function ModelUnreachable({
  text,
  latest,
  row,
}: {
  text: string;
  latest: boolean;
  row: string;
}) {
  const { chooseModel } = useContext(TranscriptActionsContext);
  return (
    <div className="conversation-continue" data-row={row}>
      <span data-tone="warn">{text}</span>
      {latest && chooseModel && (
        <button type="button" className="conversation-continue-at" onClick={chooseModel}>
          Choose another model
        </button>
      )}
    </div>
  );
}
