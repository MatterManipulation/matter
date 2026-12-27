import { diffArrays } from "diff";

type DiffLine = { sign: "+" | "-" | " "; text: string };
/** A preview row, keyed by where it is in the whole diff: a line, or how many
 * lines were left out from there. */
type DiffPreviewLine = (DiffLine | { sign: "…"; omitted: number }) & { at: number };

/** An edit preview stays this long, keeping every change before context. */
const DIFF_PREVIEW_LINES = 120;
const CONTEXT_LINES = 3;
/** A line diff stops looking past this many added and removed lines: its cost
 * grows with their square (about 15 ms at this bound, seconds for a rewritten
 * 32 KB file), and past it a preview shows only a sample of the changes anyway. */
const DIFF_EDITS_MAX = 500;

/** An absent or empty side has no lines: splitting "" would make one blank line
 * and show a change that isn't there. `ended`, its last line break ends its last
 * line and starts none. */
function lines(text: string | null, ended: boolean): string[] {
  if (text === null || text === "") return [];
  const split = text.split("\n");
  return ended ? split.slice(0, -1) : split;
}

/** The lines of an edit, unchanged and changed, in order. Unchanged edges are
 * peeled first, so a small edit in a large file diffs only its middle; the
 * middle is a line diff (Myers), or, with more than `DIFF_EDITS_MAX` changes,
 * all its old lines removed and all its new ones added. */
export function diffLines(before: string | null, after: string): DiffLine[] {
  // Where one side alone ends in a line break, that is a change, and it shows.
  const ended = [before, after].every((text) => !text || text.endsWith("\n"));
  const old = lines(before, ended);
  const next = lines(after, ended);
  const shared = Math.min(old.length, next.length);
  let head = 0;
  while (head < shared && old[head] === next[head]) head += 1;
  let tail = 0;
  while (tail < shared - head && old[old.length - 1 - tail] === next[next.length - 1 - tail])
    tail += 1;
  const removed = old.slice(head, old.length - tail);
  const added = next.slice(head, next.length - tail);
  const middle = diffArrays(removed, added, { maxEditLength: DIFF_EDITS_MAX }) ?? [
    { value: removed, removed: true, added: false },
    { value: added, removed: false, added: true },
  ];
  return [
    ...old.slice(0, head).map((text): DiffLine => ({ sign: " ", text })),
    ...middle.flatMap((part) =>
      part.value.map(
        (text): DiffLine => ({ sign: part.added ? "+" : part.removed ? "-" : " ", text }),
      ),
    ),
    ...old.slice(old.length - tail).map((text): DiffLine => ({ sign: " ", text })),
  ];
}

/** What a preview shows of an edit: every change first, then the context
 * around changes, within `max` lines; what is left out shows where it was,
 * so a deep edit can't hide behind an unchanged start. */
export function previewLines(all: DiffLine[], max = DIFF_PREVIEW_LINES): DiffPreviewLine[] {
  if (all.length <= max) return all.map((line, at) => ({ ...line, at }));
  const changed = all.flatMap((line, index) => (line.sign === " " ? [] : [index]));
  const kept = new Set<number>();
  if (changed.length <= max) for (const index of changed) kept.add(index);
  // Too many changes for the preview: an even sample across all of them.
  else
    for (let slot = 0; slot < max; slot += 1) {
      const index = changed[Math.round((slot * (changed.length - 1)) / (max - 1))];
      if (index !== undefined) kept.add(index);
    }
  for (let distance = 1; distance <= CONTEXT_LINES && kept.size < max; distance += 1)
    for (const index of changed)
      for (const near of [index - distance, index + distance])
        if (near >= 0 && near < all.length && kept.size < max) kept.add(near);
  const rows: DiffPreviewLine[] = [];
  let previous = -1;
  for (const index of [...kept].sort((a, b) => a - b)) {
    if (index - previous > 1)
      rows.push({ sign: "…", omitted: index - previous - 1, at: previous + 1 });
    const line = all[index];
    if (line) rows.push({ ...line, at: index });
    previous = index;
  }
  if (all.length - previous > 1)
    rows.push({ sign: "…", omitted: all.length - previous - 1, at: previous + 1 });
  return rows;
}

/** An edit as its call carries it. */
type Edit = { before: string | null; after: string };
// Edits are immutable, as their records are: each is diffed once, for its
// row and for Find on every keystroke, and its preview leaves with it.
const previews = new WeakMap<Edit, DiffPreviewLine[]>();
/** What an edit's preview shows (`previewLines`), read once per edit. */
export function editPreview(edit: Edit): DiffPreviewLine[] {
  const known = previews.get(edit);
  if (known) return known;
  const rows = previewLines(diffLines(edit.before, edit.after));
  previews.set(edit, rows);
  return rows;
}
