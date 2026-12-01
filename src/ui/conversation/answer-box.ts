/** The words a question over the message box takes in the person's own
 * words, as the card in view offers them to the box: what is typed for it,
 * and what Enter or Send in the box does (the next question, or the answer). */
export interface AnswerSlot {
  words: string;
  write(words: string): void;
  send(): void;
}

/**
 * The message box, lent to the question over it as T3 Code does: while the
 * person's own message is empty (`answers`), what they type there answers the
 * question in view; a message they had begun stays theirs, and is never sent
 * as an answer. The card offers its slot while its question takes own words.
 */
export interface AnswerBox {
  offer(slot: AnswerSlot | undefined): void;
  answers: boolean;
  /** The person's keys go to the box. */
  focus(): void;
}
