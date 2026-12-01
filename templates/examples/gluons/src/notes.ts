import { GLUON_LIMITS, type GluonDescription } from "@matter/sdk";
import type { Note } from "./service.js";

/** Whether a note's title holds `query`, whatever its case: Matter's picker
 * and the window's search find notes alike. */
export const matches = (note: Note, query: string) =>
  note.title.toLowerCase().includes(query.trim().toLowerCase());

/** The notes `query` matches, newest first: at most `limit`, and whether
 * there are more. Without a query, the newest. */
export function found(notes: readonly Note[], query: string | undefined, limit: number) {
  const matching = notes.filter((note) => !query || matches(note, query));
  return {
    items: matching.slice(0, limit).map(({ id, title }) => ({ id, title })),
    more: matching.length > limit,
  };
}

/** A note as its gluon shows it: its title, and its text's first line as its
 * status, one line with its tabs and other control characters as spaces, left
 * out when the note has no text. */
export function described(note: Note): GluonDescription {
  const status = note.text
    .trim()
    .split(/\r?\n/, 1)[0]
    ?.replace(/\p{Cc}/gu, " ");
  const clipped = Array.from(status ?? "")
    .slice(0, GLUON_LIMITS.status)
    .join("")
    .trim();
  return { title: note.title, ...(clipped ? { status: clipped } : {}) };
}
