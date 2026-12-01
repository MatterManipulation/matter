import type { AgentEntry as Entry } from "../../sdk/agent-entries.ts";

/** The person's sent messages, newest first, as Up brings them back: each
 * once in a row, and none that went without words. */
export function sentMessages(entries: readonly Entry[]): string[] {
  const sent: string[] = [];
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.kind !== "message" || entry.from.kind !== "person" || entry.text.trim() === "")
      continue;
    if (sent.at(-1) !== entry.text) sent.push(entry.text);
  }
  return sent;
}

/** Where Up and Down have the composer among the sent messages: showing the
 * one `at` (0 the newest), with what was being typed kept to come back to. */
export type Browsing = { at: number; draft: string } | null;

/**
 * Up or Down in the composer, as a terminal's history: the text it shows
 * next and where that leaves it, or nothing when the key moves the caret as
 * usual. Up brings back an older message only from the very start of the
 * text, Down a newer one only from its very end, so the arrows first move
 * through every line, wrapped ones too; Down past the newest gives back what
 * was being typed. A selection is the person's, and keeps the keys.
 */
export function browse(
  key: "ArrowUp" | "ArrowDown",
  {
    text,
    caret,
    browsing,
    sent,
  }: {
    text: string;
    caret: { start: number; end: number };
    browsing: Browsing;
    sent: readonly string[];
  },
): { text: string; browsing: Browsing } | undefined {
  if (caret.start !== caret.end) return undefined;
  if (key === "ArrowUp") {
    if (caret.start !== 0) return undefined;
    const at = browsing ? browsing.at + 1 : 0;
    const older = sent[at];
    if (older === undefined) return undefined;
    return { text: older, browsing: { at, draft: browsing?.draft ?? text } };
  }
  if (!browsing || caret.end !== text.length) return undefined;
  const at = browsing.at - 1;
  const newer = sent[at];
  if (newer === undefined) return { text: browsing.draft, browsing: null };
  return { text: newer, browsing: { at, draft: browsing.draft } };
}
