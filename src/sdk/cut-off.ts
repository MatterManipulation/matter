/** What Matter tells an agent whose turn its end cut off, as Matter's own message. */
export const CONTINUE_TEXT =
  "Your last turn was cut off when Matter stopped (it quit, crashed or restarted), and anything you were running stopped with it. Matter is running again: carry on where you left off.";

/** The message that carries `turn` on: one per cut-off turn, by its ID. */
export const continueId = (turn: string) => `continue:${turn}`;

/** The turn a carry-on message carries on, by its ID; none for another message. */
export const continuedTurn = (id: string): string | undefined =>
  id.startsWith(continueId("")) ? id.slice(continueId("").length) : undefined;

/** Work cut off longer ago than this waits for the person. */
export const CUT_OFF_MAX_AGE = 24 * 60 * 60 * 1_000;

/** What the rule reads of a journal's entries, stored or public alike. */
interface Journaled {
  kind: string;
  id: string;
  at: number;
  outcome?: string;
  cutOff?: boolean;
}

/** The conversation's last turn, cut off by Matter's end: carried on now,
 * or held for the person with why. */
export type CutOff =
  | { kind: "now"; turn: string }
  | { kind: "held"; turn: string; reason: "again" | "old" };

/**
 * The last turn, when Matter's end cut it off (`cutOff`), nothing waits after
 * it and it wasn't carried on yet. Each is carried on once, by its own
 * message. One that the previous turn's carry-on message started and that
 * was cut off too waits for the person ("again"), so work that crashes
 * Matter doesn't carry on at every start; so does one cut off more than a day
 * before `now` ("old").
 */
export function cutOffTurn(
  entries: readonly Journaled[],
  waiting: number,
  now: number,
): CutOff | undefined {
  if (waiting > 0) return undefined;
  const turns = entries.filter((entry) => entry.kind === "turn");
  const last = turns.at(-1);
  if (last?.outcome !== "interrupted" || !last.cutOff) return undefined;
  const ids = new Set(entries.map((entry) => entry.id));
  if (ids.has(continueId(last.id))) return undefined;
  // The previous turn's carry-on message is written after it ends and starts
  // the next turn: this one, as no turn came between.
  const previous = turns.at(-2);
  if (previous && ids.has(continueId(previous.id)))
    return { kind: "held", turn: last.id, reason: "again" };
  if (now - last.at > CUT_OFF_MAX_AGE) return { kind: "held", turn: last.id, reason: "old" };
  return { kind: "now", turn: last.id };
}
