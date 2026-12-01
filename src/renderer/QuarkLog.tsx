import { ListState, SearchField, Segmented } from "@matter/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type ClockStyle, clockText } from "../sdk/clock.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { problemOf } from "../sdk/errors.ts";
import { type LogLevel, logText, parseLogLine, QUARK_LOG_SHOWN } from "../sdk/log-entries.ts";

type Shown = "all" | LogLevel;
/** How often lines that keep coming reach the screen. */
const SHOW_EVERY_MS = 200;
const LEVELS: readonly { value: Shown; label: string }[] = [
  { value: "all", label: "All" },
  { value: "info", label: "Info" },
  { value: "warn", label: "Warnings" },
  { value: "error", label: "Errors" },
];

/** A line's level as its filter says it, one at a time. */
const LEVEL_NAMES: Record<LogLevel, string> = { info: "Info", warn: "Warning", error: "Error" };

/** A line as the tab shows it, read once: its number in this log, which it
 * keeps as older lines leave, and its parts. */
type Line = { number: number } & ReturnType<typeof parseLogLine>;

/** The last lines, newest last, at most as many as the tab shows, each read by `parse`. */
const kept = (
  lines: readonly Line[],
  more: readonly string[],
  parse: (line: string) => ReturnType<typeof parseLogLine> = parseLogLine,
): Line[] => {
  const next = (lines.at(-1)?.number ?? -1) + 1;
  const all = [...lines, ...more.map((line, index) => ({ number: next + index, ...parse(line) }))];
  return all.slice(-QUARK_LOG_SHOWN);
};

/** A line of Matter's own log (`matterLine`): its time and words, or, under
 * one, a stack's or a process's line, indented; it has no level. */
const matterLogLine = (line: string): ReturnType<typeof parseLogLine> => {
  const match = /^(\d{4}-\d\d-\d\dT\S+Z) (.*)$/.exec(line);
  return { at: match?.[1] ?? "", level: "info", text: match?.[2] ?? line };
};

/** The lines a search and a level leave, in order. */
function shownLines(lines: readonly Line[], query: string, level: Shown) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return lines.filter(
    (entry) =>
      (level === "all" || entry.level === level) &&
      words.every((word) => entry.text.toLowerCase().includes(word)),
  );
}

const timeOf = (at: string, clock: ClockStyle) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "" : clockText(date, clock, true);
};

/** A quark's own log, newest last, as it is written: what it said it did,
 * with a keyword search and a level filter. */
export function QuarkLog({
  quarkId,
  channel,
  clock,
}: {
  quarkId: string;
  channel: DesktopBridge["quarkLogs"];
  /** How its times are written, as the person chose. */
  clock: ClockStyle;
}) {
  const [log, setLog] = useState<Line[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    // Main answers the read with every line written by then, and tells each
    // line after it once written: a line told before the answer is in it.
    let read = false;
    // Lines that come quickly reach the screen together, a few times a second.
    let due: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = channel.subscribe((quark, line) => {
      if (quark !== quarkId || !active || !read) return;
      due.push(line);
      timer ??= setTimeout(() => {
        timer = undefined;
        const more = due;
        due = [];
        setLog((current) => kept(current ?? [], more));
      }, SHOW_EVERY_MS);
    });
    channel.read(quarkId).then(
      (initial) => {
        if (!active) return;
        read = true;
        setLog(kept([], initial));
      },
      (error: unknown) => {
        if (!active) return;
        unsubscribe();
        setFailed(problemOf(error).message);
      },
    );
    return () => {
      active = false;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [channel, quarkId]);
  return <LogLines log={log} failed={failed} clock={clock} levels />;
}

/** The end of Matter's own log on a computer, read once by `read`, newest
 * last, with a keyword search: what a failure nobody declared left there. */
export function MatterLogLines({
  read,
  clock,
}: {
  read: () => Promise<string[]>;
  clock: ClockStyle;
}) {
  const [log, setLog] = useState<Line[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    read().then(
      (lines) => active && setLog(kept([], lines, matterLogLine)),
      (error: unknown) => active && setFailed(problemOf(error).message),
    );
    return () => {
      active = false;
    };
  }, [read]);
  return <LogLines log={log} failed={failed} clock={clock} levels={false} />;
}

/** A log's lines as read, or why they couldn't be, with a keyword search and,
 * where its lines have levels, a level filter. */
function LogLines({
  log,
  failed,
  clock,
  levels,
}: {
  log: Line[] | null;
  failed: string | null;
  clock: ClockStyle;
  levels: boolean;
}) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<Shown>("all");
  const list = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  // Stays at the newest while the person is there; leaves them alone when they scrolled up.
  useLayoutEffect(() => {
    const element = list.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  });
  if (failed) return <ListState tone="danger">The log couldn't be read: {failed}</ListState>;
  if (log === null) return <ListState tone="loading">Reading the log…</ListState>;
  if (log.length === 0)
    return (
      <div className="settings-empty">
        <p className="settings-empty-line">Nothing logged yet.</p>
      </div>
    );
  const shown = shownLines(log, query, level);
  return (
    <div className="quark-log">
      <div className="quark-log-filters">
        <SearchField label="Search the log" value={query} onValue={setQuery} />
        {levels && (
          <Segmented<Shown> label="Level" value={level} options={LEVELS} onChange={setLevel} />
        )}
      </div>
      <div
        ref={list}
        className="quark-log-lines"
        role="log"
        aria-label="Log"
        onScroll={(event) => {
          const element = event.currentTarget;
          following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
        }}
      >
        {shown.length === 0 ? (
          <p className="quark-log-none">No line matches.</p>
        ) : (
          shown.map((entry) => (
            <div key={entry.number} className="quark-log-line" data-level={entry.level}>
              <time dateTime={entry.at}>{timeOf(entry.at, clock)}</time>
              {levels && <span className="quark-log-level">{LEVEL_NAMES[entry.level]}</span>}
              <span className="quark-log-text">{logText(entry.text)}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
