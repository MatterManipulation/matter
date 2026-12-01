import { useSyncExternalStore } from "react";
import type { QuestionAnswer, QuestionField } from "../../sdk/agent-questions-schema.ts";
import type { ConfirmationResolution } from "../../sdk/confirmations.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import type { ShownAsk } from "../frame.tsx";
import { askKey } from "./ask-in-front.ts";
import { COMPUTER_DIDNT_ANSWER } from "./unknown-outcome.ts";

/** What the person sent as an answer. */
export type SentAnswer =
  | { kind: "confirmation"; resolution: ConfirmationResolution }
  | { kind: "approval"; option: string }
  | {
      kind: "question";
      reply: { action: "accept"; content: QuestionAnswer } | { action: "decline" };
    };

/** An answer whose computer stopped answering as it went: it may have been
 * taken there. `name` is that computer's, as the person knows it. */
export interface LostAnswer {
  readonly sent: SentAnswer;
  readonly name: string | undefined;
}

/** The most kept: each is one answer sent as a computer went away, and a
 * request answered there meanwhile is never drawn again to read its own. */
const LOST_ANSWERS_KEPT = 64;

/** By computer and ask, above the waiting card and the conversation's panel
 * that both answer it, so the record outlives the card that sent it, which
 * goes with its computer's connection. */
const lost = new Map<string, LostAnswer>();
const listeners = new Set<() => void>();
const keyOf = (computer: string, ask: ShownAsk) => JSON.stringify([computer, askKey(ask)]);
const changed = () => {
  for (const listener of listeners) listener();
};

/**
 * Sends the person's answer to `ask` on its computer through `send`. When
 * that computer stops answering on the way, the outcome is unknown, and that
 * is kept: once the computer is back, an ask that still waits there says so
 * with what was sent (`useLostAnswer`), and is answered again only by the
 * person's own press, which comes through here and clears it. The page never
 * sends one again; one that no longer waits was done, and isn't drawn.
 */
export async function sendAnswer<Result extends { ok: boolean; problem?: Problem }>(
  to: { readonly computer: string; readonly name?: string | undefined },
  ask: ShownAsk,
  sent: SentAnswer,
  send: () => Promise<Result>,
): Promise<Result | { ok: false; problem: Problem }> {
  const key = keyOf(to.computer, ask);
  if (lost.delete(key)) changed();
  const result = await send().catch((cause: unknown) => ({
    ok: false as const,
    problem: problemOf(cause),
  }));
  if (!result.ok && result.problem?.code === COMPUTER_DIDNT_ANSWER) {
    lost.set(key, { sent, name: to.name });
    for (const old of lost.keys()) {
      if (lost.size <= LOST_ANSWERS_KEPT) break;
      lost.delete(old);
    }
    changed();
  }
  return result;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The answer to `ask` on `computer` whose outcome is unknown, if any. */
export const lostAnswer = (computer: string, ask: ShownAsk): LostAnswer | undefined =>
  lost.get(keyOf(computer, ask));

/** `lostAnswer`, as a card draws it while it changes. */
export function useLostAnswer(computer: string, ask: ShownAsk | undefined): LostAnswer | undefined {
  const key = ask && keyOf(computer, ask);
  return useSyncExternalStore(subscribe, () => (key ? lost.get(key) : undefined));
}

/** What a card says of one: what was sent, when it can name it, and that it
 * may not have got there. */
export const lostLine = (answer: LostAnswer, sent: string | undefined): string =>
  `${sent ? `You sent ${sent}. ` : ""}May not have reached ${answer.name ?? "that computer"}.`;

/** The words of a question's answer as sent, for the line that says it: an
 * option by its title, and nothing of a secret field's. */
export function answerWords(content: QuestionAnswer, fields: readonly QuestionField[]): string {
  return fields
    .flatMap((field): string[] => {
      const value = content[field.key];
      if (value === undefined || field.secret) return [];
      const titled = (picked: string) =>
        ("options" in field ? field.options.find((each) => each.value === picked)?.title : "") ||
        picked;
      if (typeof value === "string") return [titled(value)];
      if (typeof value === "number") return [String(value)];
      if (typeof value === "boolean") return [value ? "Yes" : "No"];
      if (Array.isArray(value)) return value.map(titled);
      return [...("picked" in value ? value.picked.map(titled) : []), value.own];
    })
    .filter(Boolean)
    .join(", ");
}

/** No answer lost anywhere, as a test that starts Matter's window again needs. */
export function forgetLostAnswers(): void {
  lost.clear();
}
