// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx
import { useState } from "react";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import type { Row } from "./flow-types.ts";
import { turnAnnouncement } from "./turn-lines.ts";
export function useTurnAnnouncements({
  entries,
  rows,
  name,
}: {
  entries: readonly AgentEntry[];
  rows: readonly Row[];
  name: string;
}) {
  // What a screen reader hears: each turn once its end is written, which
  // comes after all it said, rather than each word as the answer grows; the
  // turns that had ended when the conversation opened aren't said again.
  const [announced, setAnnounced] = useState("");
  const ended = entries.filter((entry) => entry.kind === "turn");
  const [heard, setHeard] = useState(() => new Set(ended.map((entry) => entry.id)));
  const unheard = ended.filter((entry) => !heard.has(entry.id));
  if (unheard.length) {
    setHeard(new Set([...heard, ...unheard.map((entry) => entry.id)]));
    setAnnounced(unheard.map((entry) => turnAnnouncement(rows, entry, name)).join("\n\n"));
  }

  return { announced };
}
