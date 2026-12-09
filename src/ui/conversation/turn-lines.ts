// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import type { AgentAuthor, AgentEntry as Entry } from "../../sdk/agent-entries.ts";
import { shortTookTime, tookTime } from "../../sdk/took-time.ts";
import { answersByTurn, answerWords, firstLine } from "../../sdk/turn-answer.ts";
import { turnOf, went } from "./entry-facts.ts";
import type { Row } from "./flow-types.ts";

export { shortTookTime, tookTime };

/** How a turn's end reads, when it says anything: a clean end says nothing. */
export function turnLine(entry: Extract<Entry, { kind: "turn" }>): string | undefined {
  switch (entry.outcome) {
    case "failed":
      return `Didn't finish: ${entry.reason ?? "the engine stopped"}`;
    case "interrupted":
      // What closed its engine; a crash leaves nothing to say it but Matter's end.
      return `${entry.reason ?? "Matter stopped unexpectedly"} while this was running`;
    case "cancelled":
      return "Stopped";
    case "completed":
      return entry.reason;
  }
}

export function answerer(author: AgentAuthor | undefined, fallback = "Matter's agent"): string {
  return author?.name ?? fallback;
}

/** What a screen reader hears once a turn ends: what the agent said in it,
 * then why it failed, if it did. Nothing while it runs, so no one hears the
 * answer word by word as it streams. */
export function turnAnnouncement(
  rows: readonly Row[],
  ended: Extract<Entry, { kind: "turn" }>,
  name?: string,
): string {
  const heard: string[] = [];
  for (const row of rows) {
    if (
      row.kind === "user" ||
      row.kind === "matter" ||
      row.kind === "subagent-ended" ||
      row.kind === "compaction" ||
      row.kind === "fork"
    )
      continue;
    const ours = row.turn === ended.id;
    if (!ours || (ended.agent && row.author?.id !== ended.agent.id)) continue;
    if (row.kind === "line" && row.tone === "problem") heard.push(row.text);
    // What is in view of this turn's: the answer, once its steps have folded.
    if (row.kind === "agent") {
      const text = row.parts.flatMap((part) =>
        part.kind === "text" && part.turn === ended.id ? [part.text] : [],
      );
      if (text.length) heard.push(`${answerer(row.author, name)}: ${text.join("\n\n")}`);
    }
  }
  return heard.join("\n\n");
}

/** A running turn's time as a clock: `0:47`, `2:13`, `1:02:05`. */
export function clockTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** A wait on the person: from when a card was shown to when it was answered. */
export interface Wait {
  from: number;
  to: number;
}

/** The waits on the person each turn's answers record, by turn: each answer
 * that carries `askedAt` subtracts the time the turn waited on the person. */
export function waitsByTurn(entries: readonly Entry[]): Map<string, Wait[]> {
  const waits = new Map<string, Wait[]>();
  for (const entry of entries)
    if ((entry.kind === "answer" || entry.kind === "asked") && entry.turn && entry.askedAt)
      waits.set(entry.turn, [
        ...(waits.get(entry.turn) ?? []),
        { from: entry.askedAt, to: entry.at },
      ]);
  return waits;
}

/** How long a turn worked from `start` to `end`: the time between, less the
 * time it waited on the person within it. Two cards that waited at once count
 * their shared time once. The fold's "Worked for" and the live line read it
 * alike, so they agree at the turn's end. */
export function workedTime(start: number, end: number, waits: readonly Wait[]): number {
  let waited = 0;
  let until = start;
  for (const wait of waits.toSorted((a, b) => a.from - b.from)) {
    const from = Math.max(wait.from, until);
    const to = Math.min(wait.to, end);
    if (to <= from) continue;
    waited += to - from;
    until = to;
  }
  return Math.max(0, end - start - waited);
}

/** The person's turns as the rail marks them, in order: each message that
 * started a turn, the start of what it asked, and the first words of that
 * turn's answer (`answerOf`), by the turn's own ID, once there is one. A
 * message steered into a running turn is part of that turn, not one of its
 * own. A message that names no turn, as one on its way: the answers that
 * follow it are its own. `entries` are the ones `rows` were read from. */
type TurnMark = { key: string; question: string; answer: string | undefined };

const lastMarks = new WeakMap<Entry, { rows: readonly Row[]; marks: TurnMark[] }>();

export function turnMarks(
  rows: readonly Row[],
  entries: readonly Entry[],
): { key: string; question: string; answer: string | undefined }[] {
  const first = entries[0];
  const before = first && lastMarks.get(first);
  const live = rows.at(-1);
  if (
    before &&
    live?.kind === "agent" &&
    !live.end &&
    rows.length === before.rows.length &&
    rows.slice(0, -1).every((row, index) => row === before.rows[index])
  ) {
    const question = rows.findLast((row) => row.kind === "user" && turnOf(row.entry) === live.turn);
    const start = entries.findLastIndex(
      (entry) => entry.kind === "start" && entry.turn === live.turn,
    );
    if (question && start >= 0) {
      const answer = answerWords(answersByTurn(entries.slice(start)).get(live.turn ?? "") ?? []);
      const marks = before.marks.map((mark) =>
        mark.key === question.key ? { ...mark, answer: answer || undefined } : mark,
      );
      if (first) lastMarks.set(first, { rows, marks });
      return marks;
    }
  }
  const answers = answersByTurn(entries);
  const marks: { key: string; question: string; answer: string | undefined }[] = [];
  const byTurn = new Map<string, (typeof marks)[number]>();
  /** The latest message that names no turn, which the answers after it are to. */
  let unnamed: (typeof marks)[number] | undefined;
  /** The question the latest answer was to. */
  let answering: (typeof marks)[number] | undefined;
  for (const row of rows) {
    if (row.kind === "user") {
      const { delivery } = row.entry;
      if ("steered" in delivery && delivery.steered) continue;
      const words = firstLine(row.entry.text);
      const named = (row.entry.attachments ?? []).map((attachment) => attachment.name).join(", ");
      const mark = { key: row.key, question: words || named, answer: undefined };
      marks.push(mark);
      const turn = turnOf(row.entry);
      if (turn) byTurn.set(turn, mark);
      // One that never went is answered by nothing after it.
      unnamed = turn || !went(delivery) ? undefined : mark;
      answering = mark;
      continue;
    }
    if (row.kind !== "agent" || row.turn === null) continue;
    // A turn the agent started by itself answers the question before it.
    const mark = byTurn.get(row.turn) || unnamed || answering;
    answering = mark;
    const answer = answerWords(answers.get(row.turn) ?? []);
    if (mark && answer) mark.answer = answer;
  }
  if (first) lastMarks.set(first, { rows, marks });
  return marks;
}
