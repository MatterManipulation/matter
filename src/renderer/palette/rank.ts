import { fold, matchWord, queryWords } from "../../text-match.ts";
import type { PaletteEntry } from "./entries.ts";

/** The most rows the list shows: what a person reads before typing more. */
const MATCH_ROWS = 60;

/** How the person used an entry before: how often, and when last. */
export interface Use {
  count: number;
  last: number;
}

/** How an entry matched: whether every word typed is in its title, how
 * well, and the characters to light in each part the row shows. */
export interface PaletteMatch {
  onTitle: boolean;
  score: number;
  lit: { title: readonly number[]; detail: readonly number[]; owner: readonly number[] };
}

/** What a row shows that matched nothing typed. */
export const UNMATCHED: PaletteMatch = {
  onTitle: false,
  score: 0,
  lit: { title: [], detail: [], owner: [] },
};

/** Matches best first: any match in the title before every other, then the higher score. */
const byMatch = (a: PaletteMatch, b: PaletteMatch) =>
  Number(b.onTitle) - Number(a.onTitle) || b.score - a.score;

/** One row as the palette draws it: its entry and how it matched, which a
 * new query starts on. */
export interface PaletteRow {
  entry: PaletteEntry;
  /** The row's own ID: the entry's, as each entry shows once. */
  id: string;
  match: PaletteMatch;
}

export interface RankedSection {
  /** `matches`: everything a typed word found, in one list. `actions`: a
   * row's actions. `ask`: the bar's last line, which asks Matter what is typed. */
  id: "matches" | "actions" | "ask";
  label: string;
  rows: PaletteRow[];
}

const DAY = 86_400_000;

/** How much an entry's use lifts it: often and lately, fading over a week. */
function frecency(use: Use | undefined, now: number): number {
  if (!use) return 0;
  const age = Math.max(0, now - use.last) / DAY;
  return Math.log2(1 + use.count) * (age < 1 ? 4 : age < 7 ? 2 : 1);
}

/** How `entry` matches `query`: each word typed in its title, or else in
 * its detail or owner, lit there, or starting a word of its kind or
 * keywords, which the row doesn't show; undefined when a word is in none. */
function matchOf(entry: PaletteEntry, query: string): PaletteMatch | undefined {
  const title = fold(entry.title);
  const shown = { detail: fold(entry.detail ?? ""), owner: fold(entry.owner ?? "") };
  const unshown = [entry.kind, ...(entry.keywords ?? [])].map(fold);
  const lit = { title: new Set<number>(), detail: new Set<number>(), owner: new Set<number>() };
  let score = 0;
  let onTitle = true;
  for (const word of queryWords(query)) {
    const inTitle = matchWord(word, title);
    if (inTitle) {
      score += inTitle.score;
      for (const at of inTitle.positions) lit.title.add(at);
      continue;
    }
    onTitle = false;
    const [part, inPart] = (["detail", "owner"] as const)
      .map((name) => [name, matchWord(word, shown[name])] as const)
      .find(([, match]) => match) ?? ["", undefined];
    if (part && inPart) {
      score += inPart.score;
      for (const at of inPart.positions) lit[part].add(at);
      continue;
    }
    const unseen = unshown.map((text) => matchWord(word, text, true)).find(Boolean);
    if (!unseen) return undefined;
    score += unseen.score;
  }
  const sorted = (positions: Set<number>) => [...positions].sort((x, y) => x - y);
  return {
    onTitle,
    score,
    lit: { title: sorted(lit.title), detail: sorted(lit.detail), owner: sorted(lit.owner) },
  };
}

/** An entry the query matched: where it came in the index, how well it
 * matched, and how much it was used. */
export interface Scored {
  entry: PaletteEntry;
  order: number;
  match: PaletteMatch;
  used: number;
}

/**
 * The entries of kind `filter` (every kind without one) that match `query`,
 * scored; none while nothing is typed, which lists nothing. Typing on
 * narrows: given what an earlier query matched (`from`), a query that only
 * adds to it is matched against those alone, as adding a letter or a word
 * never matches more.
 */
export function scoreEntries(
  entries: readonly PaletteEntry[],
  query: string,
  { filter, uses, now }: { filter?: string; uses: ReadonlyMap<string, Use>; now: number },
  from?: readonly Scored[],
): Scored[] {
  if (query.trim() === "") return [];
  const pool: readonly { entry: PaletteEntry; order: number }[] =
    from ?? entries.map((entry, order) => ({ entry, order }));
  const scored: Scored[] = [];
  for (const { entry, order } of pool) {
    if (filter !== undefined && entry.kind !== filter) continue;
    const match = matchOf(entry, query);
    if (match) scored.push({ entry, order, match, used: frecency(uses.get(entry.id), now) });
  }
  return scored;
}

/** Whether `query` only adds to `before`: a letter at its end, or a word. */
export const narrows = (before: string, query: string) =>
  before.trim() !== "" && query.trimStart().startsWith(before.trimStart());

/**
 * What a typed word found, as one list: the best match first, then the more
 * used, then the order they came in, so what the person meant is under their
 * hand. What a keystroke costs on a full index is in the tranche 3 spec,
 * Measured.
 */
export function sectionsOf(scored: readonly Scored[]): RankedSection[] {
  const rows = [...scored]
    .sort((a, b) => byMatch(a.match, b.match) || b.used - a.used || a.order - b.order)
    .slice(0, MATCH_ROWS)
    .map(({ entry, match }): PaletteRow => ({ entry, id: entry.id, match }));
  return rows.length ? [{ id: "matches", label: "Matches", rows }] : [];
}

/** The rows of the sections, top to bottom, as the arrows move through them. */
export const rowsOf = (sections: readonly RankedSection[]): PaletteRow[] =>
  sections.flatMap((section) => section.rows);

/**
 * The row selected after the rows changed: the one selected before while
 * it is still there, whatever moved around it; else the one now where it
 * was, or the last; none when there are no rows. A new query starts on its
 * best match, the first of those that match as well: the top row, once a
 * word is typed.
 */
export function keptSelection(
  rows: readonly PaletteRow[],
  before: { id: string; index: number } | undefined,
): string | undefined {
  if (rows.length === 0) return undefined;
  if (!before)
    return rows.reduce(
      (best, row) => (byMatch(row.match, best.match) < 0 ? row : best),
      rows[0] as PaletteRow,
    ).id;
  if (rows.some((row) => row.id === before.id)) return before.id;
  return rows[Math.min(before.index, rows.length - 1)]?.id;
}

/** The kinds entries have, in the order they first come, for the filter. */
export function kindsOf(entries: readonly PaletteEntry[]): string[] {
  return [...new Set(entries.map((entry) => entry.kind))];
}
