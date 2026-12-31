import { useEffect, useRef, useState } from "react";
import {
  answerFrom,
  ownWords,
  picksOf,
  type QuestionAnswer,
  type QuestionDraft,
  type QuestionField,
} from "../../sdk/agent-questions.ts";
import { unfitFields } from "../../sdk/agent-questions-schema.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { useFingerAnswer } from "../hand.ts";
import { useConversationComputer } from "./host.ts";
import { answerWords, lostLine, useLostAnswer } from "./lost-answers.ts";
import { dropQuestionDraft, useQuestionDraft } from "./question-drafts.ts";
import type { ConversationQuestion as QuestionView } from "./types.ts";

export type QuestionReply = { action: "accept"; content: QuestionAnswer } | { action: "decline" };

type Value = QuestionDraft[string];

/** The beat between a press and its answer going, so the pick is seen. */
export const PRESS_BEAT_MS = 200;

/** The person's own words where the field takes them, typed or not. */
export const ownOf = (field: QuestionField, value: Value | undefined): string | undefined =>
  "own" in field && field.own ? (ownWords(value) ?? "") : undefined;

/** One reply at a time, held while the card arms (`armed`): what is on its
 * way to the agent, and whether the last one didn't reach it. */
function useReplies(reply: (reply: QuestionReply) => Promise<boolean>, armed: boolean) {
  const [sending, setSending] = useState<QuestionReply>();
  const [failed, setFailed] = useState(false);
  // A second press can land before `sending` holds the card.
  const replying = useRef(false);
  const touch = useFingerAnswer();
  const send = async (next: QuestionReply) => {
    if (replying.current || !armed) return;
    replying.current = true;
    const went = touch.press();
    setSending(next);
    setFailed(false);
    // One that went with its computer's socket says so, kept above the card (`sendAnswer`).
    if (await reply(next).catch(() => false)) return went();
    replying.current = false;
    setSending(undefined);
    setFailed(true);
  };
  return { sending, failed, send, capture: touch.capture };
}

/** What the person answers a question with, however it is drawn: their draft
 * (kept over the card, `useQuestionDraft`), whether it fits (`answerSchema`,
 * which the agent process checks again), and the one way it goes. */
export function useQuestionAnswer({
  question,
  conversation,
  reply,
  armed,
  settled = false,
}: {
  question: QuestionView;
  /** The conversation whose agent asks it, on the computer it is drawn for:
   * an answer lost on the way there says so (`sendAnswer`), and the question
   * drawn again has what the person had chosen or typed (`useQuestionDraft`). */
  conversation: ConversationAddress | undefined;
  reply(reply: QuestionReply): Promise<boolean>;
  armed: boolean;
  /** Answered elsewhere: nothing goes. */
  settled?: boolean;
}) {
  const { fields } = question;
  const computer = useConversationComputer();
  const ask = conversation && ({ owner: conversation, kind: "question", id: question.id } as const);
  const [draft, setDraft] = useQuestionDraft(computer, ask, fields);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const { sending, failed, send, capture } = useReplies(async (next) => {
    const taken = await reply(next);
    if (taken && ask) dropQuestionDraft(computer, ask);
    return taken;
  }, armed);
  const lost = useLostAnswer(computer, ask);
  const lostSent =
    lost?.sent.kind === "question"
      ? lost.sent.reply.action === "accept"
        ? answerWords(lost.sent.reply.content, fields) || undefined
        : "no answer"
      : undefined;
  const trouble =
    lost && sending === undefined
      ? { said: lostLine(lost, lostSent), role: "status" as const }
      : failed
        ? { said: "The answer didn't reach the agent.", role: "alert" as const }
        : undefined;
  const answer = answerFrom(fields, draft);
  const unfit = unfitFields(fields, answer);
  const held = sending !== undefined || !armed || settled;
  // A press waiting its beat goes only with the answer as it was pressed:
  // any change, or the card held or settled, lets it go.
  const beat = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(beat.current), []);
  useEffect(() => {
    if (held) clearTimeout(beat.current);
  }, [held]);
  const change = (key: string, value: Value) => {
    clearTimeout(beat.current);
    setDraft(key, value);
    setTouched((current) => new Set(current).add(key));
  };
  return {
    draft,
    change,
    /** A choice's own words typed: beside what is picked of several, else in its place. */
    writeOwn(field: QuestionField, text: string) {
      if (field.kind === "choices")
        change(field.key, { picked: picksOf(draft[field.key]), own: text });
      else change(field.key, text === "" ? "" : { own: text });
    },
    /** What is picked of several once `value` is pressed. */
    toggled(field: Extract<QuestionField, { kind: "choices" }>, value: string): Value {
      const picked = picksOf(draft[field.key]);
      const next = picked.includes(value)
        ? picked.filter((each) => each !== value)
        : [...picked, value];
      return field.own ? { picked: next, own: ownWords(draft[field.key]) ?? "" } : next;
    },
    answer,
    unfit,
    touched,
    /** Shows every field that doesn't fit as such. */
    touchAll: () => setTouched(new Set(unfit)),
    // An answer that fits, to at least one field where the card has any: an
    // engine may require none of what it asks, and an empty reply says nothing.
    ready: unfit.size === 0 && (fields.length === 0 || Object.keys(answer).length > 0),
    sending,
    send,
    held,
    /** Runs `then` a beat after a press, unless what was pressed changes first. */
    afterBeat(then: () => void) {
      clearTimeout(beat.current);
      beat.current = setTimeout(then, PRESS_BEAT_MS);
    },
    trouble,
    capture,
  };
}
