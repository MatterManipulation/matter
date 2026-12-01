import type { AgentEntry } from "../sdk/agent-entries.ts";

// The fields Matter's phone app keeps of each entry of a conversation, named
// one by one: what the transcript draws of what was said, and nothing that
// reaches anything live (a card, an app, gluons, pictures by address, a
// helper and what it waits on, a task's report). Applied as a conversation is
// kept, and checked as it is read: an entry that isn't exactly its kept form
// drops the record it is in.

type Entry<Kind extends AgentEntry["kind"]> = Extract<AgentEntry, { kind: Kind }>;

/** `entry` with only `keys`, in their order, those it has. */
const only = <T extends object, K extends keyof T>(entry: T, keys: readonly K[]): Pick<T, K> => {
  const kept: Partial<Pick<T, K>> = {};
  for (const key of keys) if (entry[key] !== undefined) kept[key] = entry[key];
  return kept as Pick<T, K>;
};

/** A message's delivery as kept: where it ended; one still on its way isn't kept. */
function deliveryOf(
  delivery: Entry<"message">["delivery"],
): Entry<"message">["delivery"] | undefined {
  switch (delivery.state) {
    case "accepted":
      return only(delivery, ["state", "turn"]);
    case "rejected":
      return only(delivery, ["state", "reason"]);
    case "dropped":
      return { state: "dropped" };
    default:
      return undefined;
  }
}

function messageOf(entry: Entry<"message">): AgentEntry | undefined {
  // A task's report and a call's end tell the agent, and draw as their rows:
  // one that says how the call ended draws as that, its data left out.
  if (entry.task || (entry.report !== undefined && !entry.ended)) return undefined;
  const delivery = deliveryOf(entry.delivery);
  if (!delivery) return undefined;
  return {
    ...only(entry, ["kind", "id", "at", "from", "text"]),
    delivery,
    ...only(entry, ["to", "quark", "writer", "report"]),
    ...(entry.ended ? { ended: only(entry.ended, ["state", "waits", "line"]) } : {}),
    // By name alone: the kept copy shows it, with nothing to open or share.
    ...(entry.attachments
      ? { attachments: entry.attachments.map((each) => only(each, ["id", "name", "title"])) }
      : {}),
  };
}

/**
 * `entry` as the phone keeps it, or none where it isn't kept at all: a
 * helper's own work (`parent`), a card's row, and every entry but the
 * person's and agents' messages, answers, thoughts, tool rows and where
 * turns start and end.
 */
export function keptEntry(entry: AgentEntry): AgentEntry | undefined {
  if ("parent" in entry && entry.parent !== undefined) return undefined;
  switch (entry.kind) {
    case "message":
      return messageOf(entry);
    case "reply":
      return only(entry, ["kind", "id", "at", "turn", "text", "agent", "final"]);
    case "thought":
      return only(entry, ["kind", "id", "at", "turn", "text", "agent"]);
    case "tool":
      return only(entry, [
        "kind",
        "id",
        "at",
        "turn",
        "title",
        "agent",
        "toolKind",
        "input",
        "output",
        "locations",
        "diffs",
        "inputChars",
        "outputChars",
        "status",
      ]);
    case "start":
      return only(entry, ["kind", "id", "at", "turn", "agent"]);
    case "turn":
      return only(entry, ["kind", "id", "at", "agent", "reason", "outcome"]) as AgentEntry;
    default:
      return undefined;
  }
}

/** `value` as text whatever the order of its fields: a record read back
 * holds them in its schema's order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, each: unknown) =>
    each && typeof each === "object" && !Array.isArray(each)
      ? Object.fromEntries(Object.entries(each).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : each,
  );

/** Whether `entry` is exactly as the phone keeps it. */
export const isKeptEntry = (entry: AgentEntry): boolean =>
  canonical(keptEntry(entry)) === canonical(entry);
