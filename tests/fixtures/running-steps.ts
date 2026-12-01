import type { AgentEntry } from "../../src/sdk/agent-entries.ts";

export const RUNNING_STEP_LINE = "Read 19 files and thought 19 times · Read note-20.md";

/** Twenty calls, nineteen thoughts between them, with the last call still at work. */
export function twentySteps(): AgentEntry[] {
  const agent = { id: "a", name: "Alice" };
  return [
    {
      kind: "message",
      id: "question",
      at: 1000,
      text: "Count the lines",
      from: { kind: "person" },
      delivery: { state: "accepted", turn: "t" },
    },
    { kind: "start", id: "start", at: 1100, turn: "t" },
    ...Array.from({ length: 20 }, (_, index): AgentEntry[] => {
      const number = String(index + 1).padStart(2, "0");
      return [
        {
          kind: "tool",
          id: `read-${number}`,
          at: 1200 + index * 2,
          turn: "t",
          agent,
          title: `Read note-${number}.md`,
          toolKind: "read",
          status: index === 19 ? "in_progress" : "completed",
          input: `note-${number}.md`,
          output: index === 19 ? undefined : `${index + 1} lines`,
        },
        ...(index === 19
          ? []
          : [
              {
                kind: "thought" as const,
                id: `thought-${number}`,
                at: 1201 + index * 2,
                turn: "t",
                agent,
                text: `Now read note-${String(index + 2).padStart(2, "0")}.md`,
              },
            ]),
      ];
    }).flat(),
  ];
}

export function finishSteps(entries = twentySteps()): AgentEntry[] {
  return [
    ...entries.map((entry) =>
      entry.kind === "tool" ? { ...entry, status: "completed" as const } : entry,
    ),
    {
      kind: "reply",
      id: "answer",
      at: 1400,
      turn: "t",
      agent: { id: "a", name: "Alice" },
      text: "Counted every file.",
    },
    { kind: "turn", id: "t", at: 1500, outcome: "completed" },
  ];
}
