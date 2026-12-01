/** A search's words, each to be found in an entry, in any case. */
export function searchWords(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** Whether every word is in the fields, taken together. */
export function matchesAll(words: readonly string[], ...fields: (string | undefined)[]): boolean {
  const text = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}
