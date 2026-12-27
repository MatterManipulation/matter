import { fold, matchWord, queryWords } from "../../text-match.ts";
import type { PaletteEntry, PaletteSection } from "./entries.ts";

/** The sections, in the one order they show in while nothing is typed. */
const SECTIONS: readonly { id: PaletteSection; label: string }[] = [
  { id: "recent", label: "Recent" },
  { id: "actions", label: "Actions" },
  { id: "items", label: "Items" },
  { id: "quarks", label: "Quarks" },
  { id: "settings", label: "Settings" },
];

/** The most rows a section shows: what a person reads before typing more. */
const SECTION_ROWS = 60;
/** With nothing typed or filtered, the items shown: the most used. */
export const RESTING_ITEMS = 8;
/** With nothing typed, the recent picks shown first. */
const RECENT_ROWS = 5;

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
  /** `matches`: everything a typed word found, in one list. */
  /** `ask`: the bar's last line, which asks Matter what is typed. */
  id: PaletteSection | "matches" | "ask";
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
 * scored. Typing on narrows: given what an earlier query matched (`from`), a
 * query that only adds to it is matched against those alone, as adding a
 * letter or a word never matches more.
 */
export function scoreEntries(
  entries: readonly PaletteEntry[],
  query: string,
  { filter, uses, now }: { filter?: string; uses: ReadonlyMap<string, Use>; now: number },
  from?: readonly Scored[],
): Scored[] {
  const typed = query.trim() !== "";
  const pool: readonly { entry: PaletteEntry; order: number }[] =
    from ?? entries.map((entry, order) => ({ entry, order }));
  const scored: Scored[] = [];
  for (const { entry, order } of pool) {
    if (filter !== undefined && entry.kind !== filter) continue;
    const match = typed ? matchOf(entry, query) : UNMATCHED;
    if (match) scored.push({ entry, order, match, used: frecency(uses.get(entry.id), now) });
  }
  return scored;
}

/** Whether `query` only adds to `before`: a letter at its end, or a word. */
export const narrows = (before: string, query: string) =>
  before.trim() !== "" && query.trimStart().startsWith(before.trimStart());

/**
 * The palette's sections `scored` reads as, for `query` and the kind `filter`
 * chosen (none for every kind). While a word is typed, everything it found
 * is one list, the best match first, then the more used, then the order they
 * came in, so what the person meant is under their hand. With nothing typed,
 * the sections show, each in that order: the recent picks lead in a section
 * of their own and leave theirs, and the items show only their most used.
 * What a keystroke costs on a full index is in the tranche 3 spec, Measured.
 */
export function sectionsOf(
  scored: readonly Scored[],
  query: string,
  { filter, uses }: { filter?: string; uses: ReadonlyMap<string, Use> },
): RankedSection[] {
  const typed = query.trim() !== "";
  const ranked = (a: Scored, b: Scored) =>
    byMatch(a.match, b.match) || b.used - a.used || a.order - b.order;
  const row = ({ entry, match }: Scored): PaletteRow => ({ entry, id: entry.id, match });
  if (typed) {
    const rows = [...scored].sort(ranked).slice(0, SECTION_ROWS).map(row);
    return rows.length ? [{ id: "matches", label: "Matches", rows }] : [];
  }
  const recent =
    filter !== undefined
      ? []
      : scored
          .filter(({ entry }) => uses.has(entry.id))
          .sort((a, b) => (uses.get(b.entry.id)?.last ?? 0) - (uses.get(a.entry.id)?.last ?? 0))
          .slice(0, RECENT_ROWS);
  const leading = new Set(recent.map(({ entry }) => entry.id));
  return SECTIONS.flatMap(({ id, label }) => {
    const rows =
      id === "recent"
        ? recent.map(row)
        : scored
            .filter(({ entry }) => entry.section === id && !leading.has(entry.id))
            .sort(ranked)
            .slice(0, id === "items" && filter === undefined ? RESTING_ITEMS : SECTION_ROWS)
            .map(row);
    return rows.length ? [{ id, label, rows }] : [];
  });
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
