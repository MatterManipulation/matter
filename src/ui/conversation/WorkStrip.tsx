// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ThreadRelationshipsControl.tsx
import {
  createContext,
  type Dispatch,
  type ReactNode,
  type Ref,
  type SetStateAction,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Icon } from "../icons.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { useCompact } from "../use-compact.ts";
import {
  type BackgroundCommand,
  CommandRow,
  CommandStop,
  commandLine,
  useCommandStop,
} from "./CommandRow.tsx";
import { usePersonAct } from "./controls.ts";
import { EarlierContext } from "./earlier.ts";
import type { ToolPart } from "./flow-types.ts";
import { AnswerOwner, ConversationHostContext } from "./host.ts";
import { Chevron, useStep } from "./marks.tsx";
import {
  endedAs,
  endedWords,
  isSubagentAtWork,
  type SubagentCount,
  type SubagentFilter,
} from "./subagent-reading.ts";
import { SubagentRow } from "./Transcript.tsx";
import { stepOf } from "./tool-steps.ts";
import { SubagentsWaiting } from "./transcript-context.tsx";
import { useJustFinished, useUnseenFailures, WorkLine } from "./WorkLine.tsx";

/** The strip's state, kept by the conversation's view while it is drawn, so
 * opening a helper and coming Back keeps it. `open`: the person's own fold;
 * `null` until they choose, folded. */
export interface SubagentListState {
  open: boolean | null;
  finishedOpen: boolean;
  visible: number;
  /** The count of the ended the person pressed, whose subagents alone are
   * listed: `null` lists all, and so does a count no longer said. */
  filter: SubagentFilter | null;
}
export const INITIAL_SUBAGENT_LIST: SubagentListState = {
  open: null,
  finishedOpen: false,
  visible: 6,
  filter: null,
};
export interface SubagentList {
  state: SubagentListState;
  setState: Dispatch<SetStateAction<SubagentListState>>;
}

/** The agent that started this subagent: drawn as the first row of its
 * Subagents bar, which returns to it as the old head's back link did. */
export interface SubagentStarter {
  /** "Lead" when the conversation's own agent started it, or the starting subagent's name. */
  readonly role: string;
  /** What this subagent runs on, shown at the row's end when the view has no message box bar. */
  readonly runs?: ReactNode;
  readonly ref?: Ref<HTMLButtonElement>;
  open(): void;
}

/** Provides a helper conversation's starter to its `AgentConversationView`
 * without altering `ConversationAt`'s public declarations. */
export const SubagentStarterContext = createContext<SubagentStarter | undefined>(undefined);
const PAGE_COUNT = 12;
const NO_COMMANDS: readonly BackgroundCommand[] = [];
/** A turn of the ring round each at work, in steps of Matter's clock. */
const RING_TICKS = 12;

/** How far a finger goes down the open list to fold it. */
const FOLD_SWIPE = 48;

/**
 * The helpers of this conversation above its box, and the commands its agent
 * left running in the background, which count with them, are listed under
 * them, and leave once they end. While one works it is one
 * line (`WorkLine`): their engines' marks, how many work and the longest
 * current work's time, or who asks the person, failed unseen or just
 * finished. Pressed, its list opens, one piece with the box: the line as its
 * head, a row each, the one that waits for the person first, and a foot with
 * the ended counts, which opens them newest first in pages, and Stop all.
 * The head or a swipe down folds it again. Once none works it stays as its
 * one line ("Subagents · 12 finished · 4 stopped · 1 failed"), which opens
 * the ended; a failure unseen keeps the line that names it until then. Each
 * count is a filter of the ended: pressed, they show in that state alone, in
 * the same order, under those at work, which always show; pressed again, all.
 * One no longer said turns itself off, and one that starts lets it go. Open
 * with one alone at work, its own row is the head, with the fold's chevron:
 * a count over it would say it twice. A conversation that never had a helper
 * shows nothing. What one asks is the panel's over the box, which names it.
 */
export function WorkStrip({
  parts,
  commands = NO_COMMANDS,
  list,
  starter,
  said = Number.POSITIVE_INFINITY,
}: {
  /** This agent's own subagents (`subagentParts`, `subagentsIn`): never its parent's. */
  parts: readonly ToolPart[];
  /** The commands its agent left running in the background (`AgentState.backgroundCommands`). */
  commands?: readonly BackgroundCommand[] | undefined;
  list: SubagentList;
  /** In a subagent's conversation, its starter: the bar's first row, which returns to it. */
  starter?: SubagentStarter;
  /** When the person's last message in the conversation was sent: with none held, no failure is news. */
  said?: number | undefined;
}) {
  const quarkTools = useContext(ConversationHostContext)?.quarks?.tool;
  const compact = useCompact();
  const earlier = useContext(EarlierContext);
  const waitingSet = useContext(SubagentsWaiting);
  const { setState } = list;
  const open = list.state.open === true;
  // One that waits for the person comes first, and is counted apart: never
  // as finished, though its turn ended (a question that outlives it).
  const { waiting, atWork, running, ended } = useMemo(() => {
    const waits = parts.filter(({ call }) => waitingSet.has(call.id));
    const works = parts.filter(({ call }) => isSubagentAtWork(call) && !waitingSet.has(call.id));
    return {
      waiting: waits,
      atWork: works,
      running: [...waits, ...works],
      ended: parts
        .filter(({ call }) => !isSubagentAtWork(call) && !waitingSet.has(call.id))
        .toSorted(
          (a, b) =>
            (b.call.subagent?.endedAt ?? b.call.at) - (a.call.subagent?.endedAt ?? a.call.at),
        ),
    };
  }, [parts, waitingSet]);
  const working = running.length + commands.length > 0;
  /** Open with one alone at work, a subagent or a command, its row is the head. */
  const alone = aloneOf(running, commands);
  const failed = useUnseenFailures(ended, open, said);
  const finished = useJustFinished(running, ended);
  const line = working || failed.length > 0;
  const bar = useRef<HTMLDivElement>(null);
  useStep(bar, working ? RING_TICKS : undefined);
  const rows = useRef<HTMLElement>(null);
  const swipe = useRef<{ x: number; y: number }>(undefined);
  /** The line pressed gave way to the head that counts, which takes its focus. */
  const headTakesFocus = useRef(false);
  const counts = endedWords(ended.map(({ call }) => endedAs(call)));
  const filter = counts.some((each) => each.filter === list.state.filter)
    ? list.state.filter
    : null;
  // A filter whose count left the bar is turned off, so it can't come back.
  const dropped = filter === null ? list.state.filter : null;
  useEffect(() => {
    if (dropped !== null)
      setState((state) => (state.filter === dropped ? { ...state, filter: null } : state));
  }, [dropped, setState]);
  useStartsUnfilter(running, commands, setState);
  const showEarlier = (words: string) =>
    earlier?.subagents && (
      <button
        type="button"
        className="conversation-subagents-more"
        aria-disabled={earlier.loading}
        onClick={() => void earlier.load()}
      >
        {earlier.loading ? "Loading earlier…" : words}
      </button>
    );
  if (parts.length === 0 && commands.length === 0 && !starter)
    return earlier?.subagents ? (
      <section className="conversation-now" aria-label={HOLDS.subagents.strip}>
        {showEarlier("Show earlier subagents")}
      </section>
    ) : null;
  // With none at work, the ended ones are what the list holds.
  const endedOpen = list.state.finishedOpen || !working;
  const endedShown = ended.filter(({ call }) => filter === null || endedAs(call) === filter);
  const { visible } = list.state;
  const toggle = () => {
    // The head pressed gives way to another, which takes its focus.
    headTakesFocus.current = line && (!working || alone !== undefined);
    // A failure the line names is among the ended.
    const showsFailed = failed.length > 0;
    // A failure the line names is listed whatever count was pressed before.
    setState((state) => ({
      ...state,
      open: !open,
      finishedOpen: state.finishedOpen || showsFailed,
      filter: showsFailed ? null : state.filter,
    }));
  };
  // A count opens the ended ones too, wherever it was pressed.
  const choose = (chosen: SubagentFilter) =>
    setState((state) => ({
      ...state,
      open: true,
      finishedOpen: true,
      filter: state.filter === chosen ? null : chosen,
    }));
  const hasChildren = parts.length > 0 || commands.length > 0;
  const card = compact && open;
  const takesFocus = (button: HTMLButtonElement | null) => {
    if (!button || !headTakesFocus.current) return;
    headTakesFocus.current = false;
    button.focus();
  };
  const fold = (
    <button
      ref={takesFocus}
      type="button"
      className="conversation-now-toggle"
      data-toggle=""
      aria-expanded={open}
      onClick={toggle}
    >
      Subagents
    </button>
  );
  const opened = hasChildren && open;
  const head = opened ? alone : undefined;
  // Folded, one alone at work is named, unless the line says something sooner of it.
  const named =
    !open && waiting.length === 0 && failed.length === 0 && !finished ? alone : undefined;
  const holds =
    commands.length === 0 ? HOLDS.subagents : parts.length === 0 ? HOLDS.commands : HOLDS.both;
  return (
    <section
      className="conversation-now"
      aria-label={holds.strip}
      data-joins={opened && working ? "" : undefined}
    >
      <div
        ref={bar}
        className="conversation-now-subagents"
        data-open={opened ? "" : undefined}
        // A finger down the open list folds it, unless the list scrolls that way.
        onTouchStart={({ target, touches }) => {
          const touch = touches[0];
          const scrolls =
            rows.current !== null &&
            rows.current.scrollTop > 0 &&
            target instanceof Node &&
            rows.current.contains(target);
          swipe.current =
            opened && working && touch && !scrolls
              ? { x: touch.clientX, y: touch.clientY }
              : undefined;
        }}
        onTouchMove={({ touches }) => {
          const touch = touches[0];
          const from = swipe.current;
          if (!from || !touch) return;
          const down = touch.clientY - from.y;
          if (down < FOLD_SWIPE || down < Math.abs(touch.clientX - from.x)) return;
          swipe.current = undefined;
          toggle();
        }}
      >
        {starter && <StarterRow starter={starter} />}
        {hasChildren &&
          (line && head ? (
            <div className="conversation-now-alone">
              {compact && <span className="conversation-now-handle" aria-hidden="true" />}
              {"part" in head ? (
                <SubagentRow part={head.part} dense />
              ) : (
                <CommandRow command={head.command} />
              )}
              <button
                ref={takesFocus}
                type="button"
                className="conversation-now-fold"
                aria-label="Fold list"
                aria-expanded="true"
                onClick={toggle}
              >
                <Chevron direction="down" />
              </button>
            </div>
          ) : line ? (
            <NamedCommand command={named && "command" in named ? named.command : undefined}>
              <WorkLine
                ref={takesFocus}
                waiting={waiting}
                atWork={atWork}
                commands={commands}
                failed={failed}
                finished={open || !working ? undefined : finished}
                nameOf={({ call }) => stepOf(call, quarkTools).label}
                named={
                  named &&
                  ("part" in named
                    ? { name: stepOf(named.part.call, quarkTools).label, command: false }
                    : { name: commandLine(named.command), command: true })
                }
                open={open}
                onToggle={toggle}
              />
            </NamedCommand>
          ) : (
            // The fold's button covers the line; each count is a button over it.
            <div className="conversation-now-row" data-filters="">
              <Icon name="subagent" className="matter-conversation conversation-step-icon" />
              <span className="conversation-now-name">
                {compact ? (
                  // One part, its dot too, which gives way whole.
                  <span className="conversation-now-title">
                    {fold}
                    {!card && counts.length > 0 && " · "}
                  </span>
                ) : (
                  fold
                )}
                <FilterCounts
                  counts={counts}
                  filter={filter}
                  onChoose={choose}
                  leading={!compact}
                />
              </span>
              <Chevron direction="down" />
            </div>
          ))}
        {opened &&
          (head === undefined || (endedOpen && endedShown.length > 0) || earlier?.subagents) && (
            <section ref={rows} className="conversation-now-list" aria-label={holds.list}>
              {head === undefined && (
                <>
                  {running.map((part) => (
                    <SubagentRow key={part.key} part={part} dense />
                  ))}
                  {commands.map((command) => (
                    <CommandRow key={command.call} command={command} />
                  ))}
                </>
              )}
              {endedOpen && (
                <>
                  {endedShown.slice(0, visible).map((part) => (
                    <SubagentRow key={part.key} part={part} dense />
                  ))}
                  {endedShown.length > visible && (
                    <button
                      type="button"
                      className="conversation-subagents-more"
                      onClick={() =>
                        setState((state) => ({ ...state, visible: state.visible + PAGE_COUNT }))
                      }
                    >
                      Show {Math.min(PAGE_COUNT, endedShown.length - visible)} more
                    </button>
                  )}
                </>
              )}
              {(endedOpen || ended.length === 0) &&
                endedShown.length <= visible &&
                showEarlier("Show earlier")}
            </section>
          )}
        {opened && working && (
          <ListFoot
            working={running.filter(({ call }) => isSubagentAtWork(call))}
            commands={commands}
            counts={counts}
            filter={filter}
            onChoose={choose}
            endedOpen={endedOpen}
            // Folded, the ended ones' filter would list nothing: it goes with them.
            onToggleEnded={() =>
              setState((state) => ({
                ...state,
                finishedOpen: !state.finishedOpen,
                filter: state.finishedOpen ? null : state.filter,
              }))
            }
          />
        )}
      </div>
    </section>
  );
}

/** What the strip is called for what it holds, and its open list. */
const HOLDS = {
  subagents: { strip: "Subagents", list: "Subagent list" },
  commands: { strip: "Background commands", list: "Background command list" },
  both: {
    strip: "Subagents and background commands",
    list: "Subagent and background command list",
  },
} as const;

/** The folded line naming one command alone at work, with its Stop beside, as
 * its open row has; a refusal is said under it. Any other line is as it is. */
function NamedCommand({
  command,
  children,
}: {
  command: BackgroundCommand | undefined;
  children: ReactNode;
}) {
  if (!command) return children;
  return <CommandLine command={command}>{children}</CommandLine>;
}

function CommandLine({ command, children }: { command: BackgroundCommand; children: ReactNode }) {
  const stopping = useCommandStop(command);
  return (
    <>
      <div className="conversation-now-named">
        {children}
        <CommandStop command={command} stopping={stopping} folded />
      </div>
      {stopping.problem && (
        <p className="conversation-subagent-problem" role="alert">
          {stopping.problem}
        </p>
      )}
    </>
  );
}

/** The one at work, a subagent or a command, when it is the only one. */
function aloneOf(
  running: readonly ToolPart[],
  commands: readonly BackgroundCommand[],
): { part: ToolPart } | { command: BackgroundCommand } | undefined {
  if (running.length + commands.length !== 1) return undefined;
  const [part] = running;
  const [command] = commands;
  return part ? { part } : command && { command };
}

/** One that starts lets a pressed count go, so what works shows. */
function useStartsUnfilter(
  running: readonly ToolPart[],
  commands: readonly BackgroundCommand[],
  setState: Dispatch<SetStateAction<SubagentListState>>,
) {
  /** Those at work as last drawn; none before the first drawing, whose are no start. */
  const before = useRef<ReadonlySet<string>>(undefined);
  useLayoutEffect(() => {
    const now = new Set([...running.map(({ key }) => key), ...commands.map(({ call }) => call)]);
    const starts =
      before.current !== undefined && [...now].some((key) => !before.current?.has(key));
    before.current = now;
    if (starts) setState((state) => (state.filter === null ? state : { ...state, filter: null }));
  }, [running, commands, setState]);
}

/** The starter of this subagent, as the first row of its Subagents bar: an
 * up-and-back arrow and "Back to" Lead or the starting subagent's name.
 * Pressing it returns to the starter. */
function StarterRow({ starter }: { starter: SubagentStarter }) {
  const back = `Back to ${starter.role}`;
  return (
    <Tooltip label="Open parent agent" side="top">
      <button
        ref={starter.ref}
        type="button"
        className="conversation-starter-row"
        aria-label={back}
        onClick={starter.open}
      >
        <Icon name="cornerLeftUp" className="conversation-starter-icon" />
        <span className="conversation-starter-role" title={back}>
          {back}
        </span>
        {starter.runs && <span className="conversation-starter-runs">{starter.runs}</span>}
      </button>
    </Tooltip>
  );
}

/** Counts that filter the list, in the head or the open list's foot: each a button lying over its line's own, pressed while it is the
 * filter; `leading`, the first follows words before it. */
function FilterCounts({
  counts,
  filter,
  onChoose,
  leading = false,
}: {
  counts: readonly SubagentCount[];
  filter: SubagentFilter | null;
  onChoose(chosen: SubagentFilter): void;
  leading?: boolean;
}) {
  return (
    <span className="conversation-now-count">
      {counts.map((each, index) => (
        <span key={each.text} data-tone={each.tone}>
          {leading || index > 0 ? " · " : ""}
          <button
            type="button"
            className="conversation-now-filter"
            aria-pressed={each.filter === filter}
            onClick={() => onChoose(each.filter)}
          >
            {each.text}
          </button>
        </span>
      ))}
    </span>
  );
}

/** The open list's foot while one works: the ended counts, which open the
 * ended ones, and, with more than one at work, Stop all, which stops each
 * subagent and command as its own row's stop does. A stop refused says so
 * over it. */
function ListFoot({
  working,
  commands,
  counts,
  filter,
  onChoose,
  endedOpen,
  onToggleEnded,
}: {
  working: readonly ToolPart[];
  commands: readonly BackgroundCommand[];
  counts: readonly SubagentCount[];
  filter: SubagentFilter | null;
  onChoose(chosen: SubagentFilter): void;
  endedOpen: boolean;
  onToggleEnded(): void;
}) {
  const owner = useContext(AnswerOwner);
  const act = usePersonAct();
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState<string>();
  const stops = owner && working.length + commands.length > 1;
  if (counts.length === 0 && !stops) return null;
  const stopAll = async () => {
    if (!owner) return;
    setProblem(undefined);
    setStopping(true);
    const results = await Promise.all([
      ...working.map(({ call }) => act(owner, { op: "stop-subagent", call: call.id })),
      ...commands.map(({ call }) => act(owner, { op: "stop-command", call })),
    ]);
    const refused = results.find((result) => !result.ok);
    if (refused && !refused.ok) setProblem(refused.problem.message);
    setStopping(false);
  };
  return (
    <>
      {problem && (
        <p className="conversation-subagent-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="conversation-now-foot">
        {counts.length > 0 && (
          // Its counts say what it holds, so the fold's button is its chevron alone.
          <div className="conversation-now-ended" data-filters="">
            <FilterCounts counts={counts} filter={filter} onChoose={onChoose} />
            <button
              type="button"
              className="conversation-now-toggle"
              aria-label="Ended subagents"
              aria-expanded={endedOpen}
              onClick={onToggleEnded}
            >
              <Chevron direction={endedOpen ? "down" : "right"} />
            </button>
          </div>
        )}
        {stops && (
          <button
            type="button"
            className="conversation-now-stop"
            disabled={stopping}
            onClick={() => void stopAll()}
          >
            {stopping ? "Stopping" : "Stop all"}
          </button>
        )}
      </div>
    </>
  );
}
