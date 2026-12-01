/**
 * How the palette and Settings' search find what a person types: each word
 * typed is a run of a text's letters as they stand, or the first letters of
 * its words one after another ("tf" for "Time format"), with case and
 * accents set aside. In words the person can't see beside what came up
 * (keywords, help) the run must start a word. Nothing looser: letters
 * picked from across a text are no match, as the person can't see why it
 * came up. Pure, so every list ranks alike.
 */

/** A match: its score, higher is better, and the indices of the matched
 * characters in the text, in order, for drawing them highlighted. */
export interface TextMatch {
  score: number;
  positions: readonly number[];
}

/** A run that starts a word, per letter; one inside a word scores less, the
 * first letters of words between the two. */
const WORD_RUN = 10;
const INITIALS = 6;
const INNER_RUN = 3;
/** For a match that starts the text, and less per character before it, up to LEAD_MAX. */
const FIRST = 4;
const LEAD = 0.2;
const LEAD_MAX = 3;

const SEPARATOR = /[\s/\\._\-:@#()[\]]/;
const WORDLY = /[\p{L}\p{N}]/u;
const PLAIN = /^[\x20-\x7e]*$/;
const MARKS = /\p{M}/gu;

/** Whether `text[at]` starts a word: a letter or digit after a separator, or
 * a capital after a small letter. */
function startsWord(text: string, at: number): boolean {
  const here = text[at] ?? "";
  if (!WORDLY.test(here)) return false;
  if (at === 0) return true;
  const before = text[at - 1] ?? "";
  if (SEPARATOR.test(before)) return true;
  return before === before.toLowerCase() && here !== here.toLowerCase();
}

/** A text with its case and accents set aside, and where each of its
 * characters came from in the text (none where they are the same). */
interface Folded {
  text: string;
  folded: string;
  from: readonly number[] | undefined;
}

/** `text` with case and accents set aside. */
export function fold(text: string): Folded {
  if (PLAIN.test(text)) return { text, folded: text.toLowerCase(), from: undefined };
  let folded = "";
  const from: number[] = [];
  for (let at = 0; at < text.length; at += 1) {
    const each = (text[at] as string).normalize("NFD").replace(MARKS, "").toLowerCase();
    folded += each;
    for (let unit = 0; unit < each.length; unit += 1) from.push(at);
  }
  return { text, folded, from };
}

const origin = (text: Folded, at: number) => (text.from ? (text.from[at] as number) : at);
const lead = (at: number) => (at === 0 ? FIRST : -Math.min(LEAD_MAX, LEAD * at));

/** Where `word`, folded, runs in `text`: the first place it starts a word,
 * else, unless `starts`, the first place at all. */
function runOf(word: string, text: Folded, starts: boolean): TextMatch | undefined {
  let found = text.folded.indexOf(word);
  const first = starts ? -1 : found;
  while (found >= 0 && !startsWord(text.text, origin(text, found)))
    found = text.folded.indexOf(word, found + 1);
  const at = found >= 0 ? found : first;
  if (at < 0) return undefined;
  const positions = new Set<number>();
  for (let index = at; index < at + word.length; index += 1) positions.add(origin(text, index));
  const start = origin(text, at);
  return {
    score: word.length * (found >= 0 ? WORD_RUN : INNER_RUN) + lead(start),
    positions: [...positions],
  };
}

/** Where `word`, folded, is the first letters of words of `text` one after another. */
function initialsOf(word: string, text: Folded): TextMatch | undefined {
  if (word.length < 2) return undefined;
  const starts: number[] = [];
  for (let at = 0; at < text.text.length; at += 1) if (startsWord(text.text, at)) starts.push(at);
  const letter = (at: number) => fold(text.text[at] as string).folded;
  for (let first = 0; first + word.length <= starts.length; first += 1) {
    const taken = starts.slice(first, first + word.length);
    if (taken.every((at, index) => letter(at) === word[index]))
      return { score: word.length * INITIALS + lead(taken[0] as number), positions: taken };
  }
  return undefined;
}

/** How one word typed is found in `text`, the better of a run and initials;
 * undefined when it isn't. `unseen` text, which the person doesn't see
 * beside what came up, takes only a run that starts a word. */
export function matchWord(word: string, text: Folded, unseen = false): TextMatch | undefined {
  const q = fold(word).folded;
  if (!q) return undefined;
  const run = runOf(q, text, unseen);
  const initials = unseen ? undefined : initialsOf(q, text);
  return (run?.score ?? -1) >= (initials?.score ?? -1) ? run : initials;
}

/** The words of a query, each matched on its own. */
export const queryWords = (query: string): string[] => query.trim().split(/\s+/).filter(Boolean);

/** How well `query` matches across the texts the person sees with what came
 * up and those they don't, each word typed found in the first that holds
 * it; undefined when a word is in none. */
export function scoreAcross(
  query: string,
  shown: readonly string[],
  unseen: readonly string[] = [],
): number | undefined {
  const texts = [
    ...shown.map((text) => ({ text: fold(text), unseen: false })),
    ...unseen.map((text) => ({ text: fold(text), unseen: true })),
  ];
  let score = 0;
  for (const word of queryWords(query)) {
    const match = texts.map((each) => matchWord(word, each.text, each.unseen)).find(Boolean);
    if (!match) return undefined;
    score += match.score;
  }
  return score;
}

/** `text` cut into runs, each matched or not, for drawing the matched ones highlighted. */
export function highlighted(
  text: string,
  positions: readonly number[],
): { text: string; matched: boolean }[] {
  const at = new Set(positions);
  const runs: { text: string; matched: boolean }[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const matched = at.has(index);
    const last = runs.at(-1);
    if (last && last.matched === matched) last.text += text[index];
    else runs.push({ text: text[index] as string, matched });
  }
  return runs;
}
