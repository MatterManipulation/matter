import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { draftOf, type QuestionDraft, type QuestionField } from "../../sdk/agent-questions.ts";
import type { ShownAsk } from "../frame.tsx";
import { askKey } from "./ask-in-front.ts";

/** What the person has chosen or typed on each question that waits, by
 * computer and ask: Matter's waiting card and the conversation's panel both
 * answer it, and draw the same, whichever of them it was typed in and however
 * often they close. A secret stays only while a form of its question shows. */
const drafts = new Map<string, QuestionDraft>();
/** How many forms show each question. */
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
 * answer goes, the form shows what was in it until it goes too. */
export function useQuestionDraft(
  computer: string,
  ask: ShownAsk | undefined,
  fields: readonly QuestionField[],
): readonly [QuestionDraft, (field: string, value: QuestionDraft[string]) => void] {
  const key = ask && keyOf(computer, ask);
  const shared = useSyncExternalStore(subscribe, () => (key ? drafts.get(key) : undefined));
  const [own, setOwn] = useState<QuestionDraft>(() => ({ ...draftOf(fields), ...shared }));
  const forgetSecrets = useEffectEvent((question: string) => {
    const draft = drafts.get(question);
    if (draft) drafts.set(question, withoutSecrets(draft, fields));
  });
  useEffect(() => {
    if (!key) return;
    shown.set(key, (shown.get(key) ?? 0) + 1);
    return () => {
      const left = (shown.get(key) ?? 1) - 1;
      if (left) return void shown.set(key, left);
      shown.delete(key);
      forgetSecrets(key);
    };
  }, [key]);
  const change = (field: string, value: QuestionDraft[string]) => {
    const next = { ...own, ...(key && drafts.get(key)), [field]: value };
    setOwn(next);
    if (!key) return;
    drafts.set(key, next);
    changed();
  };
  return [shared ? { ...own, ...shared } : own, change];
}

/** Drops those of every computer `keep` doesn't name, or of all. */
export function forgetQuestionDrafts(keep: (computer: string) => boolean = () => false): void {
  for (const key of drafts.keys()) {
    const [computer] = JSON.parse(key) as [string, string];
    if (!keep(computer)) drafts.delete(key);
  }
  changed();
}
