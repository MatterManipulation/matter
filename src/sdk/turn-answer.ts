import type { AgentEntry } from "./agent-entries.ts";

type Reply = Extract<AgentEntry, { kind: "reply" }>;
type Call = Extract<AgentEntry, { kind: "tool" }>;

/**
 * A turn's answer, from its records in order: the replies its engine marked
 * final, else every reply after its last call, since an engine streams one
 * answer as several blocks. A subagent's records are never part of it, and a
 * turn that ended on a call has none. The fold keeps it in view; the done
 * notice and the rail say how it starts.
 */
export function answerOf(records: readonly AgentEntry[]): Reply[] {
  const own = records.filter(
    (record): record is Reply | Call =>
      (record.kind === "reply" || record.kind === "tool") && record.parent === undefined,
  );
  const marked = own.filter((record): record is Reply => record.kind === "reply" && !!record.final);
  if (marked.length) return marked;
  const lastCall = own.findLastIndex((record) => record.kind === "tool");
  return own.slice(lastCall + 1).filter((record): record is Reply => record.kind === "reply");
}

/** Each turn's answer by the turn's ID, from a journal's records. */
export function answersByTurn(entries: readonly AgentEntry[]): Map<string, Reply[]> {
  const turns = new Map<string, AgentEntry[]>();
  for (const entry of entries) {
    if ((entry.kind !== "reply" && entry.kind !== "tool") || entry.turn === null) continue;
    const records = turns.get(entry.turn);
    if (records) records.push(entry);
    else turns.set(entry.turn, [entry]);
  }
  return new Map([...turns].map(([turn, records]) => [turn, answerOf(records)]));
}

/** How an answer starts: its first line, in plain words. */
export const answerStart = (answer: readonly Reply[]): string =>
  firstLine(answer.map((reply) => reply.text).join("\n\n"));

/** How an answer reads in a few lines: its first 400 characters as plain
 * words on one line, Markdown's marks and code fences left out. */
export function answerWords(answer: readonly Reply[]): string {
  const text = answer
    .map((reply) => reply.text)
    .join("\n\n")
    .slice(0, 1500);
  return text
    .split("\n")
    .filter((line) => !/^\s*(?:```|~~~)/.test(line))
    .map(plainLine)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

/** A message's first line as plain words: Markdown's marks left out. */
export const firstLine = (text: string): string => plainLine(firstOf(text));

/** `firstLine`, its code spans' marks kept. */
export const firstLineWithCode = (text: string): string => wordsWithCode(firstOf(text));

const firstOf = (text: string): string => text.split("\n").find((each) => each.trim()) ?? "";

const wordsWithCode = (line: string): string =>
  line
    .replace(/^\s*(?:#+|[-*>]|\d+\.)\s+/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)/g, "")
    .trim();

const plainLine = (line: string): string => wordsWithCode(line).replace(/`/g, "").trim();

/** Whether a message is a command its engine runs: words that start with `/`, nothing attached. */
export const isCommandText = (message: {
  readonly text: string;
  readonly attachments?: readonly unknown[];
}): boolean => !message.attachments && message.text.trimStart().startsWith("/");

/** What of a turn's can be its answer to the person: what its agent said or
 * did in it (a compaction it finished among it), or what the person
 * answered on its cards. Thinking alone is none. */
const ANSWERS: ReadonlySet<AgentEntry["kind"]> = new Set([
  "reply",
  "tool",
  "card",
  "plan",
  "proposal",
  "page",
  "answer",
  "asked",
]);

/** The turns a message of the person's started that have given them nothing:
 * no words or step of the agent's, no card they answered, and that message
 * no command its engine handled. A turn the engine began (a message of
 * theirs steered into it included), or one another sender's message started,
 * is never one. Read from the records alone, in one pass: nothing is stored
 * for it, so a journal from before reads the same way. */
export function silentTurns(entries: readonly AgentEntry[]): ReadonlySet<string> {
  const started = new Set<string>();
  const answered = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "message") {
      const { delivery } = entry;
      if (
        entry.from.kind === "person" &&
        delivery.state === "accepted" &&
        delivery.turn !== undefined &&
        delivery.steered !== true &&
        !isCommandText(entry)
      )
        started.add(delivery.turn);
    } else if (
      (ANSWERS.has(entry.kind) || (entry.kind === "compaction" && entry.state === "done")) &&
      "turn" in entry &&
      typeof entry.turn === "string" &&
      (entry.kind !== "reply" || entry.text.trim() !== "")
    )
      answered.add(entry.turn);
  }
  return new Set([...started].filter((turn) => !answered.has(turn)));
}
