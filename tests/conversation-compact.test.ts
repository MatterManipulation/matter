import { expect, test } from "vitest";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import { suggestsCompact } from "../src/ui/conversation/compact.ts";

const HOUR = 60 * 60 * 1000;
const turn = (at: number): AgentEntry => ({ kind: "turn", id: `t${at}`, at, outcome: "completed" });
const compaction = (at: number): AgentEntry => ({
  kind: "compaction",
  id: `c${at}`,
  at,
  turn: null,
  state: "done",
});

test.each([
  {
    case: "a large context whose last turn ended over an hour ago",
    used: 250_000,
    entries: [turn(0)],
    now: HOUR + 1,
    suggests: true,
  },
  {
    case: "a turn running now, the last one over an hour ago",
    used: 250_000,
    entries: [turn(0)],
    running: true,
    now: 2 * HOUR,
    suggests: false,
  },
  { case: "a small context", used: 150_000, entries: [turn(0)], now: 2 * HOUR, suggests: false },
  {
    case: "a turn within the hour",
    used: 250_000,
    entries: [turn(0)],
    now: HOUR - 1,
    suggests: false,
  },
  {
    case: "a compaction since the last turn",
    used: 250_000,
    entries: [turn(0), compaction(1)],
    now: 2 * HOUR,
    suggests: false,
  },
  { case: "no turn yet", used: 250_000, entries: [], now: 2 * HOUR, suggests: false },
  {
    case: "no context reported",
    used: undefined,
    entries: [turn(0)],
    now: 2 * HOUR,
    suggests: false,
  },
])(
  "compacting first is suggested for $case: $suggests",
  ({ used, entries, running = false, now, suggests }) => {
    expect(suggestsCompact(used, entries, running, now)).toBe(suggests);
  },
);
