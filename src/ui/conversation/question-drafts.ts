import { useContext, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { draftOf, type QuestionDraft, type QuestionField } from "../../sdk/agent-questions.ts";
import { type ShownAsk, WindowFrameContext } from "../frame.tsx";
import { useSheets } from "../sheet.tsx";
import { askKey } from "./ask-in-front.ts";

/** What the person has chosen or typed on each question that waits, by
 * computer and ask: Matter's waiting card and the conversation's panel both
 * answer it, and draw the same, whichever of them it was typed in and however
 * often they close; in the hand, why they decline or their note on a request
 * too. A secret stays only while a form of its question shows. */
const drafts = new Map<string, QuestionDraft>();
/** How many forms show each question where the person can reach them. */
const shown = new Map<string, number>();
const listeners = new Set<() => void>();
const keyOf = (computer: string, ask: ShownAsk) => JSON.stringify([computer, askKey(ask)]);
const isSecret = (field: QuestionField) => "secret" in field && field.secret === true;
const changed = () => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The draft of question `ask` on `computer`, once the person entered anything. */
export const questionDraft = (computer: string, ask: ShownAsk): QuestionDraft | undefined =>
  drafts.get(keyOf(computer, ask));

const withoutSecrets = (draft: QuestionDraft, fields: readonly QuestionField[]): QuestionDraft => {
  const secrets = new Set(fields.filter(isSecret).map(({ key }) => key));
  return Object.fromEntries(Object.entries(draft).filter(([key]) => !secrets.has(key)));
};

/** Its question answered, or done with: the draft goes. */
export function dropQuestionDraft(computer: string, ask: ShownAsk): void {
  if (drafts.delete(keyOf(computer, ask))) changed();
}

/** A form's draft of `fields`, as it changes, and how the person changes it:
 * the one kept of question `ask`, where the form is of one. Dropped as its
 * answer goes, the form shows what was in it until it goes too. In the hand a
 * page the person left, for the list or for home, stays drawn: its form shows
 * the question no more. In another app they left nothing. */
export function useQuestionDraft(
  computer: string,
  ask: ShownAsk | undefined,
  fields: readonly QuestionField[],
): readonly [QuestionDraft, (field: string, value: QuestionDraft[string]) => void] {
  const key = ask && keyOf(computer, ask);
  const shared = useSyncExternalStore(subscribe, () => (key ? drafts.get(key) : undefined));
  const [own, setOwn] = useState<QuestionDraft>(() => ({ ...draftOf(fields), ...shared }));
  const frame = useContext(WindowFrameContext);
  const reached = !frame?.hand || frame.inSight || document.hidden;
  const forgetSecrets = useEffectEvent((question: string) => {
    const draft = drafts.get(question);
    if (!draft) return;
    drafts.set(question, withoutSecrets(draft, fields));
    changed();
  });
  const forgetOwnSecrets = useEffectEvent(() => setOwn((was) => withoutSecrets(was, fields)));
  useEffect(() => {
    if (!reached) forgetOwnSecrets();
  }, [reached]);
  useEffect(() => {
    if (!key || !reached) return;
    shown.set(key, (shown.get(key) ?? 0) + 1);
    return () => {
      const left = (shown.get(key) ?? 1) - 1;
      if (left) return void shown.set(key, left);
      shown.delete(key);
      forgetSecrets(key);
    };
  }, [key, reached]);
  const change = (field: string, value: QuestionDraft[string]) => {
    const next = { ...own, ...(key && drafts.get(key)), [field]: value };
    setOwn(next);
    if (!key) return;
    drafts.set(key, next);
    changed();
  };
  return [shared ? { ...own, ...shared } : own, change];
}

/** What the person types to say why as they answer `ask` on `computer`, how it
 * changes, and what its answer, once taken, does with it. In the hand, where a
 * look at home takes the card away, it is kept as a question's draft is. */
export function useAnswerNote(
  computer: string,
  ask: ShownAsk | undefined,
): readonly [note: string, change: (note: string) => void, answered: () => void] {
  const kept = useSheets() ? ask : undefined;
  const [{ note }, change] = useQuestionDraft(computer, kept, []);
  return [
    typeof note === "string" ? note : "",
    (next) => change("note", next),
    () => {
      if (kept) dropQuestionDraft(computer, kept);
    },
  ];
}

/** Drops those of every computer `keep` doesn't name, or of all. */
export function forgetQuestionDrafts(keep: (computer: string) => boolean = () => false): void {
  for (const key of drafts.keys()) {
    const [computer] = JSON.parse(key) as [string, string];
    if (!keep(computer)) drafts.delete(key);
  }
  changed();
}
