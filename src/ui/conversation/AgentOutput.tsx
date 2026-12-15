// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx

import { memo, useContext, useMemo } from "react";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { AGENT_STANDING_WORDS } from "../../sdk/agent-state.ts";
import { Icon } from "../icons.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { AgentFlow, Thought } from "./AgentFlow.tsx";
import { CopyButton } from "./CopyButton.tsx";
import type { Fold, Part } from "./flow-types.ts";
import { shownParts } from "./folding.ts";
import { ConversationHostContext } from "./host.ts";
import { authorStyle, opening, Time } from "./MessageRows.tsx";
import { ActionIcon, Sign, Working } from "./marks.tsx";
import { Plan, planDone } from "./PlanCard.tsx";
import { liveStep, sameParts } from "./parts.ts";
import type { LiveWait } from "./requests.ts";
import { endsOnSubagentAtWork } from "./subagent-reading.ts";
import { TurnFold } from "./TurnFold.tsx";
import { AskedUnder, LiveStep, Quoting } from "./transcript-context.tsx";
import { AnswerMenu, QuoteInChat, type TurnEnd } from "./turn-actions.tsx";
import type { ConversationPlan as PlanEntry } from "./types.ts";
import { shortPaths, zenLine } from "./work-status.ts";

export type AnswerProps = {
  /** Its row's key, which names its fold apart from every other. */
  id: string;
  name: string;
  color?: string | undefined;
  parts: Part[];
  plan?: PlanEntry;
  /** Whether its agent is read-only, which its plans' Implement says first. */
  readOnly?: boolean;
  /** The finished turn's steps, folded under the line that says how long it worked. */
  fold?: Fold;
  /** How long the finished turn took, which that line says. */
  took?: number;
  /** Its turn ran in its engine's Fast mode, which costs the account extra. */
  fast?: boolean;
  at?: number;
  live: boolean;
  /** How its turn ended, on the last answer of a turn that ended: what its menu offers. */
  end?: TurnEnd | undefined;
  /** It is from the conversation this one was forked from, above the fork's first line. */
  inherited?: boolean;
  /** Its number among the conversation's answers, which names its controls apart. */
  ordinal?: number | undefined;
  /** What its running turn thinks now, in a line. */
  doing?: string | undefined;
  /** When its running turn started, for its time. */
  since?: number | undefined;
  /** The answer waits: for the person to decide on a card, and on what, or
   * on its own work while only a helper's card waits. */
  waiting: LiveWait | undefined;
  /** Its engine tries the turn's request again, as it reported (`AgentState.retrying`). */
  retrying?: "unreachable" | "problem" | undefined;
  /** No turn runs yet: its message is on its way, or its computer holds it
   * (`ConversationActivity.starting`). */
  starting?: "sending" | "starting" | undefined;
  /** What its engine readies before it can start, said in place of Starting. */
  readying?: string | undefined;
};

/** The live row's one word before its turn runs. */
const STARTING_WORDS = { sending: "Sending", starting: "Starting" } as const;

/** How much of the work the person chose to see (`ConversationHost.toolCalls`). */
const useShown = () => useContext(ConversationHostContext)?.toolCalls ?? "showAll";

/**
 * The agent's output between two of the person's messages. A turn at work
 * says for how long right under the message, its work in counted runs below
 * it, each opening to its steps and thoughts in order; once it ended, how long it
 * worked, its steps folded under that line, with only its answer in view.
 * Its time, Quote, Copy and menu show under a finished answer as the person
 * points at it or moves the focus into it. No name heads it: a conversation
 * has one agent, and whoever else speaks says who they are. Its parts are
 * built anew on every change, so it is drawn again only when what they hold
 * changed.
 */
export const AgentOutput = memo(function AgentOutput({
  id,
  name,
  color,
  parts,
  plan,
  readOnly = false,
  fold,
  took,
  fast = false,
  at,
  live,
  doing,
  since,
  waiting,
  retrying,
  starting,
  readying,
  end,
  inherited = false,
  ordinal,
}: AnswerProps) {
  const shown = useShown();
  const asked = useContext(AskedUnder);
  const needed = new Set(Object.keys(asked));
  const visible = shownParts(parts, shown, needed);
  const steps = fold ? shownParts(fold.steps, shown, needed) : [];
  const visibleFold = fold && steps.length ? { ...fold, steps } : undefined;
  const zen = shown === "zen";
  // What its engine reported as it tries again, in place of Thinking.
  const retried =
    retrying === "unreachable"
      ? `Can't reach ${name}. Trying again…`
      : retrying === "problem"
        ? `${name} hit a problem. Trying again…`
        : starting && readying
          ? `${readying}…`
          : starting && STARTING_WORDS[starting];
  const quote = useContext(Quoting);
  const text = parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n\n");
  // The record a quote of the whole answer goes back to: where it ends.
  const source = parts.findLast((part) => part.kind === "text")?.key;
  const lastPart = visible.at(-1);
  // The words still arriving: the last part, while it is the answer's text.
  const streaming = live && !waiting && lastPart?.kind === "text" ? lastPart.key : undefined;
  // The step it is on, drawn where it comes; one waiting on the person stays
  // as it is, its card under it, and the live row says it waits.
  const step = live && !waiting ? liveStep(visible) : undefined;
  const stepId = step?.id;
  const thought = parts
    .flatMap((part) => (part.kind === "tools" ? part.parts : [part]))
    .findLast((part) => part.kind === "thought");
  const thoughtRecord = thought?.key ?? id;
  const thoughtText = thought?.kind === "thought" ? thought.text : doing;
  const onStep = useMemo(
    () =>
      stepId === undefined
        ? undefined
        : {
            id: stepId,
          },
    [stepId],
  );
  // In Zen, a turn at work shows one line of what it does, and its words once it ends.
  const drawn = zen && live ? visible.filter((part) => part.kind !== "text") : visible;
  // Where the turn's closing text starts: a finished turn's done plan sits
  // with the work above those words instead of after them, and opens there.
  let answerAt = drawn.length;
  while (answerAt > 0 && drawn[answerAt - 1]?.kind === "text") answerAt -= 1;
  const hasPlan = plan !== undefined && plan.steps.length > 0;
  const planBeforeAnswer = !live && hasPlan && planDone(plan) && answerAt < drawn.length;
  return (
    <section
      className="conversation-agent"
      aria-label={name}
      data-row={id}
      style={authorStyle(color)}
    >
      <div className="conversation-agent-flow">
        {/* A finished turn's line opens to its steps: with none shown to fold, there is none. */}
        {(live || visibleFold) && !zen && (
          <TurnFold
            id={id}
            fold={visibleFold}
            took={took}
            live={live}
            waiting={waiting !== undefined}
            since={since}
            unsaid={starting !== undefined}
          />
        )}
        <LiveStep.Provider value={onStep}>
          {/* The work keeps its place in the tree when the turn ends, so its
              rows and held items are never drawn anew: only the closing
              words move under the plan's line. */}
          <AgentFlow
            parts={planBeforeAnswer ? drawn.slice(0, answerAt) : drawn}
            opened
            live={live && !waiting}
            streaming={streaming}
            thinking={live && !waiting && lastPart?.kind === "thought" ? lastPart.key : undefined}
            readOnly={readOnly}
          />
          {planBeforeAnswer && <Plan plan={plan} live={false} />}
          {planBeforeAnswer && (
            <AgentFlow parts={drawn.slice(answerAt)} opened readOnly={readOnly} />
          )}
        </LiveStep.Provider>
        {live &&
          !step &&
          (zen ? (
            <LiveRow
              record={thoughtRecord}
              waiting={waiting}
              said={retried ?? zenLine(parts, doing)}
            />
          ) : (
            (waiting ||
              retried ||
              (lastPart?.kind !== "thought" &&
                lastPart?.kind !== "tools" &&
                (doing || !endsOnSubagentAtWork(visible)))) && (
              <LiveRow
                record={thoughtRecord}
                doing={thought ? undefined : thoughtText}
                waiting={waiting}
                said={retried}
              />
            )
          ))}
        {hasPlan && !planBeforeAnswer && <Plan plan={plan} live={live} />}
      </div>
      {!live && (text || end) && (
        <footer className="conversation-answer-meta">
          {fast && (
            // Fast mode costs extra: each answer it made says so, so it's never left on unawares.
            <span className="conversation-fast" role="img" aria-label="Answered in Fast mode">
              <Icon name="fast" />
            </span>
          )}
          <span className="conversation-answer-quiet">
            <Time at={end?.at ?? at} />
            {text && <CopyButton text={text} label={`Copy ${name}'s answer`} />}
            {/* Named by its number and first words: two answers may start alike. */}
            {text && quote && source && !inherited && (
              <Tooltip label="Quote">
                <button
                  type="button"
                  className="conversation-icon-button"
                  aria-label={`Quote ${name}'s answer${ordinal ? ` ${ordinal}` : ""} “${opening(text)}”`}
                  onClick={() => quote(text, name, source)}
                >
                  <ActionIcon kind="quote" />
                </button>
              </Tooltip>
            )}
            {text && !inherited && (
              <QuoteInChat
                text={text}
                label={`${ordinal ? `answer ${ordinal} ` : ""}“${opening(text)}”`}
              />
            )}
            <AnswerMenu
              end={end}
              text={text}
              label={`${name}'s answer${ordinal ? ` ${ordinal}` : ""}${text ? ` “${opening(text)}”` : ""}`}
            />
          </span>
        </footer>
      )}
    </section>
  );
}, sameAnswer);

/**
 * What a turn at work draws under its work between steps, where the person
 * follows: its sign with "Thinking", opening the latest thought, or that it
 * waits for the person. What it says in place of Thinking (`said`): in Zen,
 * the last line of what it says or thinks; and that its engine tries again. A
 * step it is on draws in its own place (`LiveStep`).
 */
function LiveRow({
  record,
  doing,
  waiting,
  said,
}: {
  record: string;
  doing?: string | undefined;
  waiting: LiveWait | undefined;
  said?: string | undefined;
}) {
  // Its card is over the box, the ask: the line doesn't say it again.
  const says = waiting === "asked" ? undefined : waiting;
  return (
    <>
      {doing && <LiveThought record={record} doing={doing} working={!waiting} />}
      {(said || (waiting !== "asked" && (!doing || says))) && (
        <div className="conversation-live" title={said}>
          <Sign working={!waiting} />
          <span
            className="conversation-live-say"
            data-tone={says && says !== "waiting" ? "wait" : undefined}
          >
            {says ? AGENT_STANDING_WORDS[says] : said ? shortPaths(said) : "Thinking"}
          </span>
        </div>
      )}
    </>
  );
}

/** A turn's latest thought, over what it does now. */
function LiveThought({
  record,
  doing,
  working = true,
}: {
  record: string;
  doing: string;
  working?: boolean;
}) {
  return <Thought key={record} text={doing} record={record} title="Thinking" working={working} />;
}

function sameAnswer(a: AnswerProps, b: AnswerProps): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.color === b.color &&
    a.plan === b.plan &&
    a.readOnly === b.readOnly &&
    a.at === b.at &&
    a.took === b.took &&
    a.live === b.live &&
    a.doing === b.doing &&
    a.since === b.since &&
    a.starting === b.starting &&
    a.readying === b.readying &&
    a.waiting === b.waiting &&
    a.retrying === b.retrying &&
    a.fast === b.fast &&
    a.end === b.end &&
    a.inherited === b.inherited &&
    a.ordinal === b.ordinal &&
    sameParts(a.parts, b.parts) &&
    sameFold(a.fold, b.fold)
  );
}

function sameFold(a: Fold | undefined, b: Fold | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    sameParts(a.steps, b.steps) &&
    // Its words change as the quarks' tools become known, with nothing in the turn changed.
    a.summary.length === b.summary.length &&
    a.summary.every((group, index) => {
      const other = b.summary[index];
      return (
        other !== undefined &&
        group.text === other.text &&
        group.failed === other.failed &&
        group.declined === other.declined
      );
    })
  );
}

/** Where the context was compacted: while it runs, then how much it held
 * before and after, when the engine said. Automatic and idle compactions
 * include a quiet Settings link to adjust or turn them off. */
export function CompactionLine({ entry }: { entry: Extract<AgentEntry, { kind: "compaction" }> }) {
  const openSettings = useContext(ConversationHostContext)?.openCompactionSettings;
  const sizes =
    entry.before !== undefined && entry.after !== undefined
      ? ` · ${tokens(entry.before)} → ${tokens(entry.after)} tokens`
      : entry.before !== undefined
        ? ` · ${tokens(entry.before)} tokens before`
        : "";
  const label =
    entry.trigger === "idle"
      ? `Context compacted while idle${sizes}`
      : entry.trigger === "auto"
        ? `Context compacted automatically${sizes}`
        : `Context compacted${sizes}${entry.trigger === "manual" ? " (asked)" : ""}`;
  const settingTarget =
    entry.trigger === "idle"
      ? "idleCompaction"
      : entry.trigger === "auto"
        ? "autoCompactTargets"
        : undefined;
  return (
    <p
      className="conversation-line"
      data-row={entry.id}
      data-tone={entry.state === "failed" ? "problem" : "divider"}
    >
      {entry.state === "running" ? (
        <>
          Compacting the context <Working label="Compacting the context" />
        </>
      ) : entry.state === "failed" ? (
        "The context wasn't compacted"
      ) : (
        <span className="conversation-line-text">
          {label}
          {settingTarget && openSettings && (
            <>
              {" · "}
              <button
                type="button"
                className="conversation-line-link"
                onClick={() => openSettings(settingTarget)}
              >
                Settings
              </button>
            </>
          )}
        </span>
      )}
    </p>
  );
}

/** A token count in thousands, as the context's sizes read: `182k`. */
function tokens(count: number): string {
  return count >= 1000 ? `${Math.round(count / 1000)}k` : String(count);
}
