// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/orchestration-v2/threadHistoryPaging.ts
import type { MatterSnapshot } from "../agent/conversation-news.ts";
import { publicSnapshot } from "../agent/public-agent.ts";
import type { ConversationSnapshot, HeardTo, JournalWindow } from "../sdk/agent-controls.ts";
import type { AgentEntry } from "../sdk/agent-entries.ts";
import { keptWhateverAge } from "../sdk/agent-journal.ts";

/** What a window of a journal holds at most: whole turns of the person's, or
 * the end of one that alone is longer. */
export const WINDOW = { turns: 10, bytes: 1_048_576 } as const;
type Policy = { readonly [Limit in keyof typeof WINDOW]: number };

const bytesOf = (entry: AgentEntry) => Buffer.byteLength(JSON.stringify(entry));
/** The person's message that starts a turn: one steered in or waiting doesn't. */
const startsTurn = (entry: AgentEntry) =>
  entry.kind === "message" &&
  entry.from.kind === "person" &&
  entry.delivery.state !== "queued" &&
  !("steered" in entry.delivery && entry.delivery.steered);
/** The records an entry reads under: its subagent's call, or the one it reports on. */
const namedBy = (entry: AgentEntry) => [
  ...("parent" in entry && entry.parent !== undefined ? [entry.parent] : []),
  ...(entry.kind === "message" && entry.report !== undefined ? [entry.report] : []),
];

/**
 * The part of a whole journal a page reads: its end, or the part before the
 * place `before`, one record at least. The end brings, of what came before
 * it, what still waits or runs (`keptWhateverAge`), the start of a turn that
 * hasn't ended, and either brings the records its own read under; they count
 * toward the bytes, newest first, and one that doesn't fit comes with its page.
 */
export function journalWindow(
  journal: readonly AgentEntry[],
  places: Readonly<Record<string, number>>,
  before?: number,
  policy: Policy = WINDOW,
): Omit<JournalWindow, "seq" | "feed"> {
  const placeOf = ({ id }: AgentEntry) => places[id] ?? Number.POSITIVE_INFINITY;
  const all = journal.filter((entry) => Number.isFinite(placeOf(entry)));
  const held = before === undefined ? all : all.filter((entry) => placeOf(entry) < before);
  // A record not written yet has no place: it is at the journal's end.
  const unwritten = before === undefined ? journal.slice(all.length) : [];
  let room = policy.bytes - unwritten.reduce((sum, entry) => sum + bytesOf(entry), 0);
  const kept = new Set<AgentEntry>();
  const keep = (entries: readonly AgentEntry[]) => {
    for (const entry of entries.toReversed()) {
      const size = kept.has(entry) ? Number.POSITIVE_INFINITY : bytesOf(entry);
      if (size > room) continue;
      kept.add(entry);
      room -= size;
    }
  };
  if (before === undefined) {
    const ended = new Set(held.flatMap((entry) => (entry.kind === "turn" ? [entry.id] : [])));
    keep(
      held.filter(
        (entry) => keptWhateverAge(entry) || (entry.kind === "start" && !ended.has(entry.turn)),
      ),
    );
  }
  let from = held.length;
  let turns = 0;
  for (let entry = held[from - 1]; entry; entry = held[from - 1]) {
    const size = kept.has(entry) ? 0 : bytesOf(entry);
    if ((turns >= policy.turns || size > room) && from < held.length) break;
    from -= 1;
    room -= size;
    if (startsTurn(entry)) turns += 1;
  }
  // Whole turns, unless one alone is longer than a window.
  if (turns > 0 && from > 0)
    for (let entry = held[from]; entry && !startsTurn(entry); entry = held[from]) {
      if (!kept.has(entry)) room += bytesOf(entry);
      from += 1;
    }
  const named = new Set(held.slice(from).flatMap(namedBy));
  const earlier = held.slice(0, from);
  keep(earlier.filter((entry) => named.has(entry.id)));
  const older = earlier.filter((entry) => kept.has(entry));
  const first = held[from];
  return {
    entries: [...older, ...held.slice(from), ...unwritten],
    ...(first && from > 0 ? { start: placeOf(first) } : {}),
    older: Object.fromEntries(older.map((entry) => [entry.id, placeOf(entry)])),
    ...(earlier.some((entry) => entry.kind === "tool" && entry.subagent && !kept.has(entry))
      ? { subagents: true as const }
      : {}),
  };
}

/** A conversation as a window reads it: its state, and its journal's end. */
export function windowOf(held: MatterSnapshot): ConversationSnapshot {
  const whole = publicSnapshot(held);
  const last = Object.values(held.places).reduce((most, place) => Math.max(most, place), -1);
  return { ...whole, feed: held.feed, last, ...journalWindow(whole.entries, held.places) };
}

/** The most bytes of records told as what a window missed. */
export const RESUME_BYTES = 1_048_576;

/** What of `journal` a window that heard `since` missed: one record for each
 * that changed, in order, so a message that moved comes before what came after
 * it. None where its numbers are another feed's, or it is too much: it reads
 * the conversation as anew. */
export function missedSince(
  journal: readonly AgentEntry[],
  held: Pick<MatterSnapshot, "feed" | "seq" | "places" | "told">,
  since: HeardTo,
) {
  if (since.feed !== held.feed || since.seq > held.seq) return undefined;
  const entries = journal.filter(
    ({ id }) => held.places[id] === undefined || (held.told[id] ?? 0) > since.seq,
  );
  const bytes = entries.reduce((sum, entry) => sum + bytesOf(entry), 0);
  if (bytes > RESUME_BYTES) return undefined;
  const places = Object.fromEntries(
    entries.flatMap(({ id }) => {
      const place = held.places[id];
      return place === undefined ? [] : [[id, place]];
    }),
  );
  return { seq: held.seq, feed: held.feed, entries, places };
}
