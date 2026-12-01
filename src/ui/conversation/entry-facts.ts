// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import type { AgentDelivery as Delivery, AgentEntry as Entry } from "../../sdk/agent-entries.ts";
import type { JournalMessage } from "./types.ts";

/** Whether a message reached its agent, or is on its way as it should: one whose
 * fate is unknown or that was refused has something to say. */
export const delivered = (delivery: Delivery) =>
  delivery.state === "sending" || delivery.state === "accepted";

/** Whether a message went to its agent, or is going: one waiting, removed
 * from the queue or refused never did. */
export const went = (
  delivery: Delivery,
): delivery is Extract<Delivery, { state: "sending" | "accepted" | "unknown" }> =>
  delivery.state === "sending" || delivery.state === "accepted" || delivery.state === "unknown";

/** A message of the person's that Stop took back for their box, going back
 * (`returning`) or gone back (`dropped`), as its journal or the quark keeping
 * it says: it was never sent, and its words are the box's. */
export const givenBack = (
  message: Pick<JournalMessage, "from" | "delivery" | "schedule" | "remote">,
): boolean =>
  message.from.kind === "person" &&
  !message.schedule &&
  !message.remote &&
  (message.delivery.state === "returning" || message.delivery.state === "dropped");

/** The person's messages Stop may have come before their agent read, by ID:
 * each steered into a turn that ended stopped (`cancelled` or `interrupted`)
 * with nothing the agent said or did in that turn after it. An engine says it
 * took a steer once it queued it, before its model read it, so Stop's own
 * take-back never sees these. A subagent's work after it says nothing of the
 * agent's reading. */
export function maybeUnread(entries: readonly Entry[]): Set<string> {
  /** By turn: the person's steers into it with nothing of it after them yet. */
  const waiting = new Map<string, string[]>();
  const unread = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "message") {
      const { delivery } = entry;
      if (
        delivery.state === "accepted" &&
        delivery.steered &&
        delivery.turn &&
        entry.from.kind === "person" &&
        !entry.schedule &&
        !entry.remote
      )
        waiting.set(delivery.turn, [...(waiting.get(delivery.turn) ?? []), entry.id]);
    } else if (entry.kind === "turn") {
      if (entry.outcome === "cancelled" || entry.outcome === "interrupted")
        for (const id of waiting.get(entry.id) ?? []) unread.add(id);
      waiting.delete(entry.id);
    } else if (
      (entry.kind === "reply" ||
        entry.kind === "thought" ||
        entry.kind === "tool" ||
        entry.kind === "plan" ||
        entry.kind === "proposal" ||
        entry.kind === "page") &&
      entry.turn &&
      !("parent" in entry && entry.parent)
    )
      waiting.delete(entry.turn);
  }
  return unread;
}

/** The turn an entry belongs to: a message's is the one it was sent as or
 * into, and one waiting, or that never went, has none. */
export function turnOf(entry: Entry): string | null | undefined {
  if (entry.kind === "message") return "turn" in entry.delivery ? entry.delivery.turn : undefined;
  return "turn" in entry ? entry.turn : undefined;
}

/** Entries whose changes affect controls or placement. Text growth is absent
 * from these subsets, so those consumers keep the same value per word. */
export interface EntryFacts {
  messages: Extract<Entry, { kind: "message" }>[];
  answers: Extract<Entry, { kind: "answer" | "tool" }>[];
  /** Questions an agent answered rather than the person, by their card's ID. */
  answeredByAgents: Extract<Entry, { kind: "asked" }>[];
  structure: Entry[];
}

const facts = new WeakMap<readonly Entry[], EntryFacts>();

const lastFacts = new WeakMap<Entry, EntryFacts>();

export function entryFacts(entries: readonly Entry[]): EntryFacts {
  const known = facts.get(entries);
  if (known) return known;
  const first = entries[0];
  const before = first && lastFacts.get(first);
  const next: EntryFacts = { messages: [], answers: [], answeredByAgents: [], structure: [] };
  for (const [index, entry] of entries.entries()) {
    if (entry.kind === "message") next.messages.push(entry);
    if (entry.kind === "answer" || entry.kind === "tool") next.answers.push(entry);
    if (entry.kind === "asked" && entry.answeredBy !== undefined) next.answeredByAgents.push(entry);
    const old = before?.structure[index];
    // maybeUnread reads presence, ownership and ordering, never reply text.
    next.structure.push(
      entry.kind === "reply" &&
        old?.kind === "reply" &&
        old.id === entry.id &&
        old.turn === entry.turn &&
        old.parent === entry.parent
        ? old
        : entry,
    );
  }
  const retain = <A>(old: A[] | undefined, value: A[]): A[] =>
    old?.length === value.length && value.every((item, index) => item === old[index]) ? old : value;
  next.messages = retain(before?.messages, next.messages);
  next.answers = retain(before?.answers, next.answers);
  next.answeredByAgents = retain(before?.answeredByAgents, next.answeredByAgents);
  next.structure = retain(before?.structure, next.structure);
  facts.set(entries, next);
  if (first) lastFacts.set(first, next);
  return next;
}
