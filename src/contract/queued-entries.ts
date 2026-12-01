import type { Entry, QueuedEntry } from "../home/transcript-schema.ts";

/** A message waiting to start a turn: the conversation's queue is these, in order. */
export const isQueued = (entry: Entry): entry is QueuedEntry =>
  (entry.kind === "user" || entry.kind === "matter") && entry.delivery.state === "queued";

/** Keeps `entry` under its id: where the record before it was, but at the
 * end when it enters or leaves the queue, so a message reads where it went.
 * The conversation's record and the window's copy of it both keep this way. */
export function keepEntry(entries: Map<string, Entry>, entry: Entry) {
  const before = entries.get(entry.id);
  if (before && isQueued(before) !== isQueued(entry)) entries.delete(entry.id);
  entries.set(entry.id, entry);
}
