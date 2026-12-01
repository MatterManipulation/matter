import type { Entry } from "../home/transcript.ts";
import { capitalized, quarkWords } from "../sdk/agent-stamp.ts";
import { FIRST_OPEN_GREETING_ID } from "../sdk/first-open-greeting.ts";
import { contextText } from "./context-text.ts";
import type { InputPart } from "./drivers/engine.ts";
import { answererWords, engineSpec, writerWords } from "./engines.ts";

/** A catch-up holds the latest of what was missed, at most this long; the
 * engine's own context holds the rest of what it remembers. */
export const CATCH_UP_CHARS = 120_000;

/** What someone said, with no line of it reading as another speaker's. */
const own = (text: string) => text.replace(/^\[/gm, "\\[");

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
 * oldest first, the person's answers to an agent's questions among it. Tool
 * calls, plans and notes stay out, as they did for the
 * person reading along, and so does a message no engine had: waiting in the
 * queue, which goes as a turn of its own, or never delivered; and one that
 * may not have reached it (`unknown`), which the person reads as not sent
 * again and sends again only by their own press. Nothing missed
 * is no text. It opens as a continued conversation does, saying why it is
 * there (`joining`: the session has none of the conversation yet), so the
 * engine reads it as its host's context, not as words that might be injected.
 */
export function catchUp(missed: readonly Entry[], joining: boolean): string | undefined {
  const greeting = missed.find(
    (entry) => entry.kind === "matter" && entry.id === FIRST_OPEN_GREETING_ID,
  );
  const greetingTurn =
    greeting?.kind === "matter" && "turn" in greeting.delivery ? greeting.delivery.turn : undefined;
  const failedGreeting =
    greetingTurn &&
    missed.some(
      (entry) =>
        entry.kind === "turn" && entry.id === greetingTurn && entry.outcome !== "completed",
    );
  const lines = missed.flatMap((entry): string[] => {
    if (
      (entry.kind === "matter" &&
        // An answer's message: its question's `asked` record says it.
        (entry.id === FIRST_OPEN_GREETING_ID || entry.answering !== undefined)) ||
      (failedGreeting && "turn" in entry && entry.turn === greetingTurn)
    )
      return [];
    if (
      (entry.kind === "user" || entry.kind === "matter") &&
      (entry.delivery.state === "queued" ||
        entry.delivery.state === "rejected" ||
        entry.delivery.state === "dropped" ||
        entry.delivery.state === "carried" ||
        entry.delivery.state === "returning" ||
        entry.delivery.state === "unknown")
    )
      return [];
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
    return [];
  });
  if (!lines.length) return undefined;
  let size = 0;
  const kept: string[] = [];
  for (const line of [...lines].reverse()) {
    if (size + line.length > CATCH_UP_CHARS && kept.length) break;
    // The newest always goes, as much of it as fits.
    kept.unshift(
      line.length > CATCH_UP_CHARS ? `${line.slice(0, CATCH_UP_CHARS)}… (the rest left out)` : line,
    );
    size += line.length;
  }
  const left = lines.length - kept.length;
  const lead = joining
    ? "Matter: earlier conversation, oldest first:"
    : "Matter: messages since you last took part, oldest first:";
  return [lead, ...(left ? [`(${left} earlier messages left out)`] : []), ...kept].join("\n\n");
}
