// A helper's row on another computer, as the page reads it: its computer in
// its words, what it waits on there, and no opening here.
import { expect, test } from "vitest";
import { publicEntry } from "../src/agent/public-agent.ts";
import type { Entry } from "../src/home/transcript.ts";
import { waitingSubagents } from "../src/ui/conversation/requests.ts";
import {
  cardWords,
  opensItsWork,
  rowLine,
  subagentPreview,
  subagentSays,
} from "../src/ui/conversation/subagent-reading.ts";
import type { ConversationTool } from "../src/ui/conversation/types.ts";

const MAC = {
  id: "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f",
  name: "Mac",
  device: "7c1f2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b",
};

const row = (asks?: "approval" | "input"): Entry => ({
  kind: "tool",
  id: "fake-1:sa1",
  at: 1,
  turn: "t1",
  engine: "claude",
  title: "Fix the build",
  status: "in_progress",
  subagent: {
    helper: { helper: "a".repeat(32), on: MAC },
    description: "Fix the build",
    runs: { engine: "codex", access: "Read only" },
    state: "running",
    ...(asks ? { asks } : {}),
  },
});

const drawn = (entry: Entry) => publicEntry(entry) as ConversationTool;

test("a row on another computer names it, says what it waits on there, and opens nothing here", () => {
  const waiting = drawn(row("approval"));
  expect(waiting.subagent?.asks).toBe("approval");
  const waits = waitingSubagents([], new Map([[waiting.id, waiting]]));
  expect(waits.get(waiting.id)).toBe("approval");
  expect(subagentSays(waiting, waits.get(waiting.id))).toBe("Pending approval · Mac");
  // Its card names the computer once, with its engine.
  expect(cardWords(waiting, "approval", "Read only")).toEqual({
    runsLine: "Codex · Mac · Read only",
    says: "Pending approval",
  });
  const working = drawn(row());
  expect(subagentSays(working, undefined)).toBe("Running · Mac");
  expect(waitingSubagents([], new Map([[working.id, working]])).size).toBe(0);
  // It opens there, or says in the column why it can't.
  expect(opensItsWork(working)).toBe(true);
  // Its steps stay there: started, it reads as working, never as starting.
  expect(
    subagentPreview([working], { kind: "tool", key: working.id, call: working, work: [] }),
  ).toBe("Working");
});

test("its row's line says what it waits on there, and once it ended there, why", () => {
  const waiting = drawn(row("approval"));
  const part = {
    kind: "tool" as const,
    key: waiting.id,
    call: waiting,
    work: [],
    preview: "Working",
  };
  expect(rowLine(part, "approval")).toBe("Pending approval");
  const working = drawn(row());
  // Not waiting, its line is what it does, as its part carries it.
  expect(
    rowLine(
      { kind: "tool", key: working.id, call: working, work: [], preview: "Working" },
      undefined,
    ),
  ).toBe("Working");
  const base = row();
  const ended = drawn({
    ...base,
    status: "completed",
    ...(base.kind === "tool" && base.subagent
      ? {
          subagent: {
            ...base.subagent,
            state: "stopped",
            summary: "Mac was removed here.",
          },
        }
      : {}),
  } as Entry);
  expect(subagentPreview([ended], { kind: "tool", key: ended.id, call: ended, work: [] })).toBe(
    "Mac was removed here.",
  );
});

test("done there, its row's line is its last answer's first line, as home's is", () => {
  const base = row();
  const done = drawn({
    ...base,
    status: "completed",
    output: "**All** green.\n\nEvery suite passed.",
    ...(base.kind === "tool" && base.subagent
      ? { subagent: { ...base.subagent, state: "done", endedAt: 2 } }
      : {}),
  } as Entry);
  expect(subagentPreview([done], { kind: "tool", key: done.id, call: done, work: [] })).toBe(
    "All green.",
  );
});

test("where its computer stands comes before an old wait there: Off here, not Pending approval", () => {
  const base = row("approval");
  // Turned off here while its card waited there: the row keeps its last asks.
  const off = drawn({
    ...base,
    ...(base.kind === "tool" && base.subagent
      ? { subagent: { ...base.subagent, unheard: "off" } }
      : {}),
  } as Entry);
  const waits = waitingSubagents([], new Map([[off.id, off]]));
  expect(waits.size).toBe(0);
  const preview = subagentPreview([off], { kind: "tool", key: off.id, call: off, work: [] });
  expect(preview).toBe("Off here");
  expect(
    rowLine({ kind: "tool", key: off.id, call: off, work: [], preview }, waits.get(off.id)),
  ).toBe("Off here");
});

test("a row whose computer isn't heard says why from its own field, its old wait unshown; heard again, its wait shows again", () => {
  const unheardRow = (unheard: "off" | "unreachable" | "stop"): Entry => {
    const entry = row("approval");
    return entry.kind === "tool" && entry.subagent
      ? { ...entry, subagent: { ...entry.subagent, unheard } }
      : entry;
  };
  for (const [unheard, words] of [
    ["off", "Off here"],
    ["unreachable", "Mac isn't reachable."],
    ["stop", "The stop hasn't reached Mac yet"],
  ] as const) {
    const away = drawn(unheardRow(unheard));
    // Its old "Pending approval" is not shown: where its computer stands is.
    expect(waitingSubagents([], new Map([[away.id, away]])).size).toBe(0);
    expect(cardWords(away, undefined, "Read only").says).toBe(words);
    expect(subagentPreview([away], { kind: "tool", key: away.id, call: away, work: [] })).toBe(
      words,
    );
  }
  // A summary is no sign its computer isn't heard: its wait shows.
  const said = row("approval");
  const summed =
    said.kind === "tool" && said.subagent
      ? drawn({ ...said, subagent: { ...said.subagent, summary: "Running the tests" } })
      : drawn(said);
  expect(waitingSubagents([], new Map([[summed.id, summed]])).get(summed.id)).toBe("approval");
  // Heard again: its wait shows again.
  const back = drawn(row("approval"));
  expect(waitingSubagents([], new Map([[back.id, back]])).get(back.id)).toBe("approval");
});

test("a helper done with no final reply says so on its row; one that answered, its answer", () => {
  const ended = (output: string, summary?: string): ConversationTool =>
    drawn({
      kind: "tool",
      id: "fake-1:sa2",
      at: 1,
      turn: "t1",
      engine: "claude",
      title: "Review",
      status: "completed",
      ...(output ? { output } : {}),
      subagent: {
        helper: "b".repeat(32),
        description: "Review",
        state: "done",
        endedAt: 2,
        ...(summary ? { summary } : {}),
      },
    });
  const line = (call: ConversationTool) =>
    subagentPreview([call], { kind: "tool", key: call.id, call, work: [] });
  expect(line(ended("", "No final reply"))).toBe("No final reply");
  expect(line(ended("All green."))).toBe("All green.");
});
