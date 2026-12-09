import type { Entry } from "../home/transcript.ts";
import { capitalized, quarkWords } from "../sdk/agent-stamp.ts";
import { FIRST_OPEN_GREETING_ID } from "../sdk/first-open-greeting.ts";
import { contextText } from "./context-text.ts";
import type { InputPart } from "./drivers/engine.ts";
import { answererWords, engineSpec, writerWords } from "./engines.ts";

/** A catch-up holds the latest of what was missed, at most this long (~16K
 * tokens); when the target engine's context window is known, the budget narrows
 * further so the handoff leaves room for the incoming prompt and reply. */
export const CATCH_UP_CHARS = 64_000;
const COMMAND_OUTPUT_TAIL_CHARS = 2_000;
const PROPOSAL_MAX_CHARS = 12_000;
const CHARS_PER_TOKEN = 4;
const WORK_RESERVE_TOKENS = 16_000;

interface CatchUpBudget {
  /** Target engine's context window in tokens, when known. */
  readonly contextSize?: number;
  /** Tokens already used in the target session (0 when joining fresh). */
  readonly contextUsed?: number;
  /** Characters in the incoming prompt, instructions, and attachments. */
  readonly promptChars?: number;
  /** Hard cap in characters; defaults to `CATCH_UP_CHARS`. */
  readonly maxChars?: number;
}

export interface UnreadCatchUp {
  readonly entries: readonly Entry[];
  readonly joining: boolean;
}

/** Maximum characters available for a catch-up block under `budget`. */
export function catchUpCharLimit(budget?: CatchUpBudget): number {
  const maxChars = Math.max(0, budget?.maxChars ?? CATCH_UP_CHARS);
  if (budget?.contextSize === undefined || budget.contextSize <= 0) return maxChars;
  const usedTokens = Math.max(0, budget.contextUsed ?? 0);
  const promptTokens = Math.ceil(Math.max(0, budget.promptChars ?? 0) / CHARS_PER_TOKEN);
  const reserveTokens = Math.min(WORK_RESERVE_TOKENS, Math.floor(budget.contextSize * 0.2));
  const remainingTokens = Math.max(
    0,
    budget.contextSize - usedTokens - promptTokens - reserveTokens,
  );
  return Math.min(maxChars, remainingTokens * CHARS_PER_TOKEN);
}

/** What someone said, with no line of it reading as another speaker's. */
const own = (text: string) => text.replace(/^\[/gm, "\\[");

/** Keeps the tail of command or failure output within `limit` characters. */
function tailOutput(text: string | undefined, limit: number): string {
  const trimmed = text?.trim() ?? "";
  if (!trimmed) return "";
  return trimmed.length <= limit ? own(trimmed) : `…\n${own(trimmed.slice(-limit))}`;
}

/** High-signal work summary for a missed tool call: edited files, command
 * output tails, and failures. Ordinary read/search calls stay out. */
function toolWork(entry: Extract<Entry, { kind: "tool" }>): string[] {
  const speaker = engineSpec(entry.engine).title;
  if (entry.status === "failed") {
    const out = tailOutput(entry.output, COMMAND_OUTPUT_TAIL_CHARS);
    return [`[${speaker}]: Failed "${own(entry.title)}"${out ? `:\n${out}` : ""}`];
  }
  if (entry.status !== "completed") return [];
  const rawPaths =
    entry.diffs && entry.diffs.length > 0
      ? entry.diffs.map((diff) => diff.path)
      : entry.toolKind === "edit" || entry.toolKind === "delete"
        ? (entry.locations?.map((location) => location.path) ?? [])
        : [];
  const paths = [...new Set(rawPaths.filter(Boolean))];
  if (paths.length > 0) return [`[${speaker}]: File change: ${own(paths.join(", "))}`];
  if (entry.toolKind === "execute") {
    const out = tailOutput(entry.output, COMMAND_OUTPUT_TAIL_CHARS);
    if (out) return [`[${speaker}]: Command "${own(entry.title)}" output:\n${out}`];
  }
  return [];
}

/** Who a message from Matter's side speaks as, in Matter's words, every
 * title and name quoted: a quark passing on what a stamped agent wrote, the
 * quark itself, a helper's parent agent, or Matter. */
function matterSpeaker({ quark, writer }: Extract<Entry, { kind: "matter" }>): string {
  // A helper's parent agent, which gave it its work.
  if (!quark) return writer ? capitalized(writerWords(writer)) : "Matter";
  return writer
    ? `${capitalized(writerWords(writer))}, through ${quarkWords(quark.title)}`
    : capitalized(quarkWords(quark.title));
}

type Asked = Extract<Entry, { kind: "asked" }>;

/** What was answered on a question's card, which nothing else said holds:
 * each thing asked, under its form's own words when it has them, with what
 * was picked and said, or that no answer was given; that a form asking for
 * nothing more was accepted; or that it was declined. A secret's answer was
 * never kept, so it says nothing. */
function answers({ message, reply }: Asked): { asked: string; answer: string }[] {
  const asked = (question: string) =>
    message === undefined ? `"${question}"` : `"${message}" (${question})`;
  const whole = (answer: string) =>
    message === undefined ? [] : [{ asked: `"${message}"`, answer }];
  if (reply.kind === "declined")
    return reply.questions.length > 0
      ? reply.questions.map((question) => ({
          asked: asked(question),
          answer: "declined to answer",
        }))
      : whole("declined to answer");
  if (reply.answers.length === 0) return whole("accepted");
  return reply.answers.flatMap((answer) => {
    if ("secret" in answer) return [];
    const gave = [...answer.chose, ...(answer.said === undefined ? [] : [answer.said])];
    return [
      {
        asked: asked(answer.question),
        answer: gave.length > 0 ? `answered: ${gave.join(", ")}` : "gave no answer",
      },
    ];
  });
}

/** What the person answered on a question's card, among what they said. */
function replied(entry: Asked): string[] {
  const who = entry.answeredBy ? capitalized(answererWords(entry.answeredBy)) : "The person";
  return answers(entry).map(({ asked, answer }) => `[${who}]: ${own(`Asked ${asked}, ${answer}`)}`);
}

/** What the person answered of a helper's questions in its turn `turn`, a
 * line each, for its starter: asked in that turn, or asked before it and
 * answered by the message that started it (a question asked without
 * waiting). Its starter reads them as Matter's, so a later engine reading
 * the starter's conversation knows the question as answered, and by whom. */
export function personAnswered(entries: readonly Entry[], turn: string): string[] {
  const answering = new Set(
    entries.flatMap((entry) =>
      entry.kind === "matter" &&
      entry.answering !== undefined &&
      "turn" in entry.delivery &&
      entry.delivery.turn === turn
        ? [entry.answering]
        : [],
    ),
  );
  return entries.flatMap((entry) =>
    entry.kind === "asked" &&
    entry.answeredBy === undefined &&
    (entry.turn === turn || answering.has(entry.id))
      ? answers(entry).map(({ asked, answer }) => `The person, asked ${asked} by it, ${answer}.`)
      : [],
  );
}

/** What Matter tells an engine before a turn's message (changed instructions,
 * what it missed), framed and closed before the message, which follows as
 * any turn's does: nothing in the frame reads as the message, and the
 * message never reads as the frame's last line. */
export function toldBefore(told: string | undefined, input: readonly InputPart[]): InputPart[] {
  if (!told) return [...input];
  // What is told can't close its frame: it stays what Matter told.
  const text = `<context>\n${told.replaceAll("</context>", "<\\/context>")}\n</context>`;
  return [{ kind: "text", text }, ...input];
}

/**
 * What an engine missed of the conversation, as one text it reads before the
 * next message: what the person, Matter, quarks and the other engine said,
 * oldest first, the person's answers to an agent's questions, and compact work
 * records (file edits, open/implemented plans, errors, and tailed command
 * outputs). Ordinary read/search calls and notes stay out, and so does a
 * message no engine had (`queued`, `rejected`, `dropped`, `carried`,
 * `returning`, `unknown`). Nothing missed, or zero remaining budget, is no
 * text. It opens as a continued conversation does, saying why it is there
 * (`joining`: the session has none of the conversation yet), so the engine
 * reads it as its host's context, not as words that might be injected.
 */
function failedGreetingTurn(missed: readonly Entry[]): string | undefined {
  const greeting = missed.find(
    (entry) => entry.kind === "matter" && entry.id === FIRST_OPEN_GREETING_ID,
  );
  const greetingTurn =
    greeting?.kind === "matter" && "turn" in greeting.delivery ? greeting.delivery.turn : undefined;
  if (
    greetingTurn &&
    missed.some(
      (entry) =>
        entry.kind === "turn" && entry.id === greetingTurn && entry.outcome !== "completed",
    )
  )
    return greetingTurn;
  return undefined;
}

function isSkippedEntry(entry: Entry, failedGreeting: string | undefined): boolean {
  if (
    (entry.kind === "matter" &&
      // An answer's message: its question's `asked` record says it.
      (entry.id === FIRST_OPEN_GREETING_ID || entry.answering !== undefined)) ||
    (failedGreeting !== undefined &&
      (("turn" in entry && entry.turn === failedGreeting) ||
        (entry.kind === "turn" && entry.id === failedGreeting)))
  )
    return true;
  if (
    (entry.kind === "user" || entry.kind === "matter") &&
    (entry.delivery.state === "queued" ||
      entry.delivery.state === "rejected" ||
      entry.delivery.state === "dropped" ||
      entry.delivery.state === "carried" ||
      entry.delivery.state === "returning" ||
      entry.delivery.state === "unknown")
  )
    return true;
  return false;
}

function hasToolWork(entry: Extract<Entry, { kind: "tool" }>): boolean {
  if (entry.status === "failed") return true;
  if (entry.status !== "completed") return false;
  if (entry.diffs && entry.diffs.length > 0) return entry.diffs.some((diff) => Boolean(diff.path));
  if (entry.toolKind === "edit" || entry.toolKind === "delete")
    return entry.locations?.some((location) => Boolean(location.path)) ?? false;
  if (entry.toolKind === "execute") return Boolean(entry.output?.trim());
  return false;
}

/** Whether `missed` contains any entry that `catchUp` would include, without
 * formatting or slicing up to `CATCH_UP_CHARS` of text. */
export function hasCatchUp(missed: readonly Entry[]): boolean {
  const failedGreeting = failedGreetingTurn(missed);
  return missed.some((entry) => {
    if (isSkippedEntry(entry, failedGreeting)) return false;
    if (entry.kind === "user" || entry.kind === "matter") return true;
    if (entry.kind === "agent") return entry.text.trim().length > 0;
    if (entry.kind === "asked") return answers(entry).length > 0;
    if (entry.kind === "tool") return hasToolWork(entry);
    if (entry.kind === "proposal")
      return (
        (entry.state === "open" || entry.state === "implemented") && entry.text.trim().length > 0
      );
    if (entry.kind === "turn") return entry.outcome === "failed" && Boolean(entry.reason?.trim());
    return false;
  });
}

export function catchUp(
  missed: readonly Entry[],
  joining: boolean,
  budget?: CatchUpBudget,
): string | undefined {
  const limit = catchUpCharLimit(budget);
  if (limit <= 0) return undefined;
  const failedGreeting = failedGreetingTurn(missed);
  const lines = missed.flatMap((entry): string[] => {
    if (isSkippedEntry(entry, failedGreeting)) return [];
    if (entry.kind === "user") {
      const names = entry.attachments?.map((attachment) => attachment.name) ?? [];
      const attached = names.length ? ` (attached: ${names.join(", ")})` : "";
      const carried = contextText(entry);
      const shared = carried ? `\n${carried}` : "";
      return [`[The person]: ${own(entry.text)}${attached}${shared}`];
    }
    if (entry.kind === "matter") {
      // What it carries reads after its words, as it did folded into them.
      const carried = contextText(entry);
      return [
        `[${matterSpeaker(entry)}]: ${own(entry.text)}${carried ? `\n\n${own(carried)}` : ""}`,
      ];
    }
    if (entry.kind === "agent" && entry.text.trim())
      return [`[${engineSpec(entry.engine).title}]: ${own(entry.text)}`];
    if (entry.kind === "asked") return replied(entry);
    if (entry.kind === "tool") return toolWork(entry);
    if (entry.kind === "proposal" && (entry.state === "open" || entry.state === "implemented")) {
      const text = entry.text.trim();
      if (!text) return [];
      const body =
        text.length > PROPOSAL_MAX_CHARS
          ? `${own(text.slice(0, PROPOSAL_MAX_CHARS))}… (plan truncated)`
          : own(text);
      return [`[${engineSpec(entry.engine).title}]: Proposed plan (${entry.state}):\n${body}`];
    }
    if (entry.kind === "turn" && entry.outcome === "failed" && entry.reason?.trim())
      return [`[${engineSpec(entry.engine).title}]: Turn failed: ${own(entry.reason.trim())}`];
    return [];
  });
  if (!lines.length) return undefined;
  let size = 0;
  const kept: string[] = [];
  for (const line of [...lines].reverse()) {
    if (size + line.length > limit && kept.length) break;
    // The newest always goes, as much of it as fits.
    kept.unshift(line.length > limit ? `${line.slice(0, limit)}… (the rest left out)` : line);
    size += line.length;
  }
  const left = lines.length - kept.length;
  const lead = joining
    ? "Matter: earlier conversation, oldest first:"
    : "Matter: messages since you last took part, oldest first:";
  return [lead, ...(left ? [`(${left} earlier messages left out)`] : []), ...kept].join("\n\n");
}
