import { questionTitle } from "../../sdk/agent-questions.ts";

/** The longest question a card's title says whole. */
const CARD_TITLE_MAX = 120;

/** A question's title on a card of its own, and whether that says it whole,
 * so the form under it needn't: the form's words, or what a lone field asks,
 * where they are one short line. */
export function questionCardTitle(question: Parameters<typeof questionTitle>[0]): {
  title: string;
  whole: boolean;
} {
  const several = question.message === undefined && question.fields.length > 1;
  const words = questionTitle(question).trim();
  if (!several && words.length <= CARD_TITLE_MAX && !words.includes("\n"))
    return { title: words, whole: true };
  return { title: several ? `${question.fields.length} questions` : "A question", whole: false };
}
