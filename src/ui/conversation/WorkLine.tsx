import { type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCompact } from "../use-compact.ts";
import { type BackgroundCommand, CommandIcon } from "./CommandRow.tsx";
import type { ToolPart } from "./flow-types.ts";
import { Chevron, Elapsed } from "./marks.tsx";
import { SubagentIcon } from "./SubagentRows.tsx";
import { endedAs, isSubagentAtWork, workWords } from "./subagent-reading.ts";

/** The most failures unseen marked one by one. */
const MARKS_MOST = 5;
/** How long one that finished while others work stays on the line. */
const FINISHED_MS = 3_000;

const failureKey = ({ call }: ToolPart) => `${call.id}:${call.subagent?.endedAt ?? ""}`;

/** Those that failed after the person's last message (`said`) and that their
 * list, while it is drawn here, hasn't been open for (`open`, now), newest
 * first. */
export function useUnseenFailures(
  ended: readonly ToolPart[],
  open: boolean,
  said: number,
): readonly ToolPart[] {
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const unseen = ended.filter(
    (part) =>
      endedAs(part.call) === "failed" &&
      (part.call.subagent?.endedAt ?? part.call.at) > said &&
      !seen.has(failureKey(part)),
  );
  useEffect(() => {
    if (open && unseen.length > 0) setSeen(new Set([...seen, ...unseen.map(failureKey)]));
  }, [open, unseen, seen]);
  return open ? [] : unseen;
}

/** The one that finished last while it was drawn here, for a moment. */
export function useJustFinished(
  running: readonly ToolPart[],
  ended: readonly ToolPart[],
): ToolPart | undefined {
  const before = useRef<ReadonlySet<string>>(new Set());
  const [finished, setFinished] = useState<{ key: string }>();
  useLayoutEffect(() => {
    const now = ended.find(
      ({ key, call }) => before.current.has(key) && endedAs(call) === "finished",
    );
    before.current = new Set(running.map(({ key }) => key));
    if (now) setFinished({ key: now.key });
  }, [running, ended]);
  useEffect(() => {
    if (!finished) return;
    const timer = setTimeout(() => setFinished(undefined), FINISHED_MS);
    return () => clearTimeout(timer);
  }, [finished]);
  return finished && ended.find(({ key }) => key === finished.key);
}

const engineOf = ({ call }: ToolPart) => call.subagent?.runs?.engine;

/** The first at work of each engine among them, in their order. */
const firstOfEachEngine = (atWork: readonly ToolPart[]): readonly ToolPart[] =>
  atWork.filter(
    (part, index) => atWork.findIndex((each) => engineOf(each) === engineOf(part)) === index,
  );

/** The subagents of now on one line, with the background commands, all of it
 * the press that opens or folds their list: folded, a mark each for the ones
 * that wait for the person, first, then what failed unseen and what just
 * finished, then one mark for each engine at work and one for the commands,
 * so an engine's helpers at work never mark it twice; what the person acts
 * on first, or how many work, or the one alone at work by name (`named`);
 * and the longest current work's time, counting on. Open, it is the list's head, its words
 * and chevron alone: each row under it has its own mark. */
export function WorkLine({
  ref,
  waiting,
  atWork,
  commands,
  failed,
  finished,
  nameOf,
  named,
  open,
  onToggle,
}: {
  ref?: Ref<HTMLButtonElement>;
  waiting: readonly ToolPart[];
  atWork: readonly ToolPart[];
  commands: readonly BackgroundCommand[];
  failed: readonly ToolPart[];
  finished: ToolPart | undefined;
  nameOf(part: ToolPart): string;
  /** The one alone at work, named in place of the count: a command's in the code face. */
  named?: { name: string; command: boolean } | undefined;
  open: boolean;
  onToggle(): void;
}) {
  const compact = useCompact();
  const working = waiting.length + atWork.length + commands.length;
  const words = workWords(
    waiting.map(nameOf),
    failed.map(nameOf),
    finished && nameOf(finished),
    working,
  );
  const each = [...waiting, ...failed.slice(0, MARKS_MOST), ...(finished ? [finished] : [])];
  const since = [
    ...[...waiting, ...atWork].flatMap(({ call }) =>
      isSubagentAtWork(call) && !call.subagent?.unheard
        ? [call.subagent?.startedAt ?? call.at]
        : [],
    ),
    ...commands.map((command) => command.since),
  ];
  return (
    <button
      ref={ref}
      type="button"
      className="conversation-now-line"
      aria-expanded={open}
      onClick={onToggle}
    >
      {open && compact && <span className="conversation-now-handle" aria-hidden="true" />}
      {!open && (
        <span className="conversation-now-marks" aria-hidden="true">
          {[...each, ...firstOfEachEngine(atWork)].map((part) => (
            <SubagentIcon key={part.key} call={part.call} />
          ))}
          {commands.length > 0 && <CommandIcon />}
        </span>
      )}
      <span className="conversation-now-words">
        {named ? (
          <>
            <span>Running · </span>
            <span
              className={`conversation-now-who${named.command ? " conversation-command-text" : ""}`}
            >
              {named.name}
            </span>
          </>
        ) : (
          <>
            {words.who !== undefined && <span className="conversation-now-who">{words.who}</span>}
            <span>{words.who === undefined ? words.says : ` ${words.says}`}</span>
          </>
        )}
      </span>
      {!open && since.length > 0 && (
        <span className="conversation-now-time">
          <Elapsed since={Math.min(...since)} words />
        </span>
      )}
      <Chevron direction="down" />
    </button>
  );
}
