// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/V2LifecycleRow.tsx

import { type HTMLAttributes, type ReactElement, useContext, useState } from "react";
import { clockText } from "../../sdk/clock.ts";
import { AgentIcon } from "../AgentIcon.tsx";
import { ComputerGlyph, ComputerMark } from "../ComputerMark.tsx";
import { HoverBubble } from "../hover-bubble.tsx";
import { Icon } from "../icons.tsx";
import { useClockStyle } from "../relative-time.ts";
import { Tooltip, tooltipPlace } from "../Tooltip.tsx";
import { useCompact } from "../use-compact.ts";
import { usePersonAct } from "./controls.ts";
import type { ToolPart } from "./flow-types.ts";
import { AnswerOwner, ConversationHostContext } from "./host.ts";
import { Chevron, Elapsed } from "./marks.tsx";
import type { PersonWait } from "./requests.ts";
import { useRunsLine } from "./runs-line.ts";
import {
  cardWords,
  ENDED_WORDS,
  isSubagentAtWork,
  opensItsWork,
  rowLine,
  type SubagentEnd,
  subagentSays,
  subagentState,
  subagentWordsKey,
} from "./subagent-reading.ts";
import { outcomeOf, stepOf } from "./tool-steps.ts";
import { Finding, SubagentsWaiting } from "./transcript-context.tsx";
import { TranscriptActionsContext } from "./turn-actions.tsx";
import { shortTookTime, tookTime } from "./turn-lines.ts";
import type { ConversationTool as ToolEntry } from "./types.ts";

/** The engine's mark with a dot for its state, as in the chat, the list and
 * its own view: at work, waiting for the person, done, failed or stopped;
 * on an ended row, the state it was told in (`ended`). */
export function SubagentIcon({ call, ended }: { call: ToolEntry; ended?: SubagentEnd["state"] }) {
  const waits = useContext(SubagentsWaiting).get(call.id);
  const label = ended ? ENDED_WORDS[ended] : subagentSays(call, waits);
  return (
    <span
      className="conversation-subagent-icon"
      data-state={
        ended
          ? ended === "asks"
            ? "asking"
            : ended
          : waits
            ? "asking"
            : subagentState(call).toLowerCase()
      }
      role="img"
      aria-label={label}
    >
      {call.subagent?.runs ? (
        <AgentIcon engine={call.subagent.runs.engine} size="md" />
      ) : (
        <Icon name="subagent" className="matter-conversation conversation-step-icon" />
      )}
      <span className="conversation-subagent-dot" aria-hidden="true" />
    </span>
  );
}

/** How long a subagent's current work has run, counting on, seconds too, while
 * it does, or how long its last took once it ended (`short`: no seconds past a
 * minute): a helper's latest turn.
 * One on another computer that isn't heard counts nothing: whether it works
 * isn't known. */
export function SubagentTook({ call, short }: { call: ToolEntry; short?: boolean | undefined }) {
  const since = call.subagent?.startedAt ?? call.at;
  if (isSubagentAtWork(call))
    return call.subagent?.unheard ? null : <Elapsed since={since} words />;
  if (call.subagent?.endedAt === undefined) return null;
  return (short ? shortTookTime : tookTime)(call.subagent.endedAt - since);
}

/** How long a subagent ran, with the state a person acts on first: none
 * while it runs or once it is done, "Stopping", "Failed" or "Stopped". Its
 * computer, when another, is its row's glyph (`SubagentMachine`). */
function SubagentTime({
  call,
  state,
  short,
}: {
  call: ToolEntry;
  state: ReturnType<typeof subagentState> | "Stopping";
  short?: boolean | undefined;
}) {
  const said = state === "Running" || state === "Done" ? "" : state;
  const ended = !isSubagentAtWork(call) && call.subagent?.endedAt === undefined;
  return (
    <>
      {said && (ended ? said : `${said} · `)}
      <SubagentTook call={call} short={short} />
    </>
  );
}

/** The computer a row's helper works on, when that is another, as its
 * kind's glyph before its time: under the pointer its tooltip names it, as
 * its accessible name does. A compact page has no pointer to rest, so a tap
 * shows its name in the row's words (`shown`) and another hides it. */
function SubagentMachine({
  name,
  computer,
  shown,
  onToggle,
}: {
  name: string;
  computer: string;
  shown: boolean;
  onToggle(): void;
}) {
  const compact = useCompact();
  const icon = useContext(ConversationHostContext)?.computerIcon?.(computer) ?? "desktop";
  if (!compact) return <ComputerMark computer={{ name, icon }} />;
  return (
    <button
      type="button"
      className="conversation-subagent-machine"
      aria-label={name}
      aria-pressed={shown}
      onClick={onToggle}
    >
      <ComputerGlyph icon={icon} />
    </button>
  );
}

/** A subagent's card under the pointer in the list over the box: its name
 * whole, what it runs on, its state and its time. */
function SubagentCard({
  call,
  label,
  waiting,
}: {
  call: ToolEntry;
  label: string;
  waiting: PersonWait | undefined;
}) {
  const runs = call.subagent?.runs;
  const { runsLine, says } = cardWords(call, waiting, useRunsLine(runs));
  const status = outcomeOf(call);
  return (
    <>
      <span className="conversation-subagent-card-name">{label}</span>
      {runs && runsLine && (
        <span className="conversation-subagent-card-runs">
          <AgentIcon engine={runs.engine} size="sm" />
          <span>{runsLine}</span>
        </span>
      )}
      <span className="conversation-subagent-card-state">
        <span
          data-tone={
            status === "failed"
              ? "problem"
              : waiting
                ? "wait"
                : isSubagentAtWork(call)
                  ? "work"
                  : undefined
          }
        >
          {says}
        </span>
        <span className="conversation-subagent-card-time">
          <SubagentTook call={call} />
        </span>
      </span>
    </>
  );
}

/** One subagent where it was started: its engine's mark and state, its title,
 * one quiet line (what it does now, the first line of its report, or its
 * failure's sentence, as its part carries it from `rowsOf`) and how long it
 * ran. The row opens its conversation; its separate × stops exactly this call,
 * and a refusal stays on the row. `dense`, in the list over the box: one line,
 * its card under the pointer or the keyboard (`SubagentCard`), and its Stop
 * in a room the row keeps, seen there too, so nothing moves. Wherever it is,
 * another computer is its glyph before its time (`SubagentMachine`). `end`, where its
 * starter was told how its work ended: that state, line and clock time, as
 * they were then, with no Stop. */
export function SubagentRow({
  part,
  dense = false,
  end,
}: {
  part: ToolPart;
  dense?: boolean;
  end?: SubagentEnd;
}) {
  const { call } = part;
  const asks = useContext(SubagentsWaiting).get(call.id);
  const waiting = end ? undefined : asks;
  const preview = end ? end.line : rowLine(part, waiting);
  const quarkTools = useContext(ConversationHostContext)?.quarks?.tool;
  const label = stepOf(call, quarkTools).label;
  // Find's current match in its words shows them whole, past where the row cuts them.
  const whole = useContext(Finding).keys.has(subagentWordsKey(end?.key ?? call.id));
  const owner = useContext(AnswerOwner);
  const { openSubagent: open, openedSubagent } = useContext(TranscriptActionsContext);
  // A helper's row a fork copied reads as it ended: its conversation stays its parent's.
  const openSubagent = opensItsWork(call) ? open : undefined;
  const act = usePersonAct();
  const [going, setGoing] = useState(false);
  const [problem, setProblem] = useState<string>();
  // Another computer is its glyph, never its name in words: named on a tap on a compact page.
  const helper = call.subagent?.helper;
  const machine = !end && typeof helper === "object" ? helper.on : undefined;
  const [machineShown, setMachineShown] = useState(false);
  const status = outcomeOf(call);
  const running = !end && isSubagentAtWork(call);
  const tone = end
    ? end.state === "failed"
      ? "problem"
      : end.state === "asks"
        ? "wait"
        : undefined
    : status === "failed"
      ? "problem"
      : undefined;
  const clock = useClockStyle();
  // The list over the box has no room for a long time's seconds.
  const short = dense;
  const ended = end && `${ENDED_WORDS[end.state]} · `;
  const when = end && clockText(end.at, clock);
  // Its stop is done once it stops: given work again, it can be stopped again.
  if (going && !running) setGoing(false);
  // What it waits for is the panel's over the box to say: its dot says it waits.
  const state = going && running ? "Stopping" : subagentState(call);
  const stop = async () => {
    if (!owner || going) return;
    setProblem(undefined);
    setGoing(true);
    const result = await act(owner, { op: "stop-subagent", call: call.id });
    if (result.ok) return;
    setProblem(result.problem.message);
    setGoing(false);
  };
  const machineName = machine && machineShown && (
    <span className="conversation-subagent-machine-name">{machine.name}</span>
  );
  const time = (
    <span className="conversation-subagent-state" data-tone={tone}>
      {end ? (
        <>
          {ended}
          <time dateTime={new Date(end.at).toISOString()}>{when}</time>
        </>
      ) : (
        <SubagentTime call={call} state={state} short={short} />
      )}
    </span>
  );
  // Where it was started, the row's own name says its computer, which its
  // glyph says only to the pointer; the list's card says it there.
  const on = !dense && machine ? machine.name : undefined;
  const row: ReactElement<HTMLAttributes<HTMLElement> & { disabled?: boolean }> = (
    <button
      type="button"
      className="conversation-subagent-row"
      aria-label={
        end
          ? `Open ${label}, ${ENDED_WORDS[end.state]} at ${when}`
          : on
            ? `Open ${label}, on ${on}`
            : `Open ${label}`
      }
      aria-pressed={openedSubagent === call.id}
      disabled={!openSubagent}
      onClick={() => openSubagent?.(call.id)}
    >
      <SubagentIcon call={call} {...(end ? { ended: end.state } : {})} />
      <span className="conversation-subagent-words" data-whole={whole ? "" : undefined}>
        <span className="conversation-subagent-name">{label}</span>
        {(preview || machineName) && (
          <span
            className="conversation-subagent-say"
            data-tone={tone}
            title={dense ? undefined : preview}
          >
            {preview}
            {machineName}
          </span>
        )}
      </span>
    </button>
  );
  const stopButton = running && owner && (
    <Tooltip label="Stop">
      <button
        type="button"
        className="conversation-subagent-stop"
        aria-label={`Stop ${label}`}
        disabled={going}
        onClick={() => void stop()}
      >
        {dense ? <Icon name="stop" className="conversation-subagent-stop-mark" /> : "×"}
      </button>
    </Tooltip>
  );
  return (
    <div
      className="conversation-subagent"
      data-entry={end?.key ?? call.id}
      data-status={status}
      data-dense={dense ? "" : undefined}
      // At work, or waiting for the person whether or not its turn ended.
      data-now={dense && (running || waiting !== undefined) ? "" : undefined}
    >
      <div className="conversation-subagent-line">
        {/* The row's press reaches under its time and chevron, which stand
            beside it with its machine: that is its own, naming the computer. */}
        <div className="conversation-subagent-press">
          {dense ? (
            <HoverBubble
              side="top"
              delay={200}
              place={tooltipPlace}
              className="matter-tooltip conversation-subagent-card"
              measure={`${label}\n${state}`}
              describes
              content={<SubagentCard call={call} label={label} waiting={waiting} />}
            >
              {row}
            </HoverBubble>
          ) : (
            <Tooltip label={on ? `${label} · ${on}` : label}>{row}</Tooltip>
          )}
          <span className="conversation-subagent-at">
            {machine && (
              <SubagentMachine
                name={machine.name}
                computer={machine.id}
                shown={machineShown}
                onToggle={() => setMachineShown((shown) => !shown)}
              />
            )}
            {time}
            {!dense && openSubagent && <Chevron direction="right" />}
          </span>
        </div>
        {dense ? <span className="conversation-subagent-stop-room">{stopButton}</span> : stopButton}
      </div>
      {problem && (
        <p className="conversation-subagent-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

/** Subagents started together: a row each, stacked where they were started.
 * A turn starts a few at a time, so the stack reads without a header that
 * counts them; the list over the box counts those at work. */
export function SubagentRun({ calls }: { calls: readonly ToolPart[] }) {
  return (
    <div className="conversation-subagents">
      {calls.map((part) => (
        <SubagentRow key={part.key} part={part} />
      ))}
    </div>
  );
}
