import { expect, test } from "vitest";
import { publicEntries } from "../src/agent/public-agent.ts";
import {
  appendToolOutput,
  applyToolReport,
  TOOL_TEXT_LIMIT,
  toolCallId,
  toolEntryId,
} from "../src/agent/tool-calls.ts";
import { invalidEntry } from "../src/home/transcript.ts";
import { rowsOf } from "../src/ui/conversation/flow.ts";

const call = { id: "s1:t1", turn: "turn-1", at: 5, engine: "claude" as const, session: "s1" };

test("a short session keeps its stored tool record id, including at the transcript's bound", () => {
  expect(toolEntryId("s1", "t1")).toBe("s1:t1");
  const session = "😀".repeat(253);
  expect(toolEntryId(session, "t1")).toBe(`${session}:t1`);
});

test.each([
  [216, "f4713c2e8f0a573d312d6ef335f5e14fdb37edeccc7ec813eaca68d3addfc418"],
  [1_000, "68fe9c9f499dd1a6bf07c6f737c2b6a8118cca37877336ee0f2674209554d3c6"],
] as const)(
  "a %i-character session has stable, distinct tool record ids the transcript can read",
  (length, digest) => {
    const session = "s".repeat(length);
    const tool = "00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002";
    const id = toolEntryId(session, tool);
    expect([...id].length).toBeLessThanOrEqual(256);
    expect(invalidEntry(applyToolReport(undefined, {}, { ...call, id, session }))).toBeUndefined();
    expect(toolEntryId(session, tool)).toBe(id);
    expect(id).toBe(`${digest}:${tool}`);
    expect(toolEntryId(`${session.slice(0, -1)}x`, tool)).not.toBe(id);
    expect(toolEntryId(session, `${tool.slice(0, -1)}3`)).not.toBe(id);
  },
);

test("a tool record yields its call only for the session that made its exact id", () => {
  expect(toolCallId("C:/sessions/pi.jsonl", "C:/sessions/pi.jsonl:turn/call")).toBe("turn/call");
  const session = "s".repeat(216);
  const call = "turn/00000000-0000-4000-8000-000000000001";
  const id = `f4713c2e8f0a573d312d6ef335f5e14fdb37edeccc7ec813eaca68d3addfc418:${call}`;
  expect(toolCallId(session, id)).toBe(call);
  expect(toolCallId(`${session.slice(0, -1)}x`, id)).toBeUndefined();
  expect(toolCallId("other", "C:/sessions/pi.jsonl:turn/call")).toBeUndefined();
});

test.each([
  ["read", "Read a file"],
  ["edit", "Edit a file"],
  ["delete", "Delete a file"],
  ["move", "Move a file"],
  ["search", "Search files"],
  ["execute", "Run a command"],
  ["think", "Start a subagent"],
  ["fetch", "Use the web"],
  ["other", "Use a tool"],
] as const)("a %s call without a title reads in the person's words", (toolKind, title) => {
  expect(applyToolReport(undefined, { toolKind }, call).title).toBe(title);
  expect(applyToolReport(undefined, { toolKind, title: toolKind }, call).title).toBe(title);
  expect(applyToolReport(undefined, { toolKind, title: "Check my notes" }, call).title).toBe(
    "Check my notes",
  );
});

test("a tool call keeps what it does, its input, its files and its result; each report replaces only what it carries", () => {
  const started = applyToolReport(
    undefined,
    {
      title: "Read config.ts",
      status: "in_progress",
      toolKind: "read",
      input: '{"path":"config.ts"}',
      locations: [{ path: "/w/config.ts", line: 3 }],
    },
    call,
  );
  expect(started).toEqual({
    kind: "tool",
    id: "s1:t1",
    at: 5,
    turn: "turn-1",
    title: "Read config.ts",
    status: "in_progress",
    toolKind: "read",
    input: '{"path":"config.ts"}',
    inputChars: 20,
    locations: [{ path: "/w/config.ts", line: 3 }],
    engine: "claude",
  });
  const ended = applyToolReport(started, { status: "completed", output: "export {}" }, call);
  expect(ended).toMatchObject({
    title: "Read config.ts",
    toolKind: "read",
    status: "completed",
    output: "export {}",
    outputChars: 9,
    locations: [{ path: "/w/config.ts", line: 3 }],
  });
});

test("a call new to the conversation is a subagent's when it says so", () => {
  expect(
    applyToolReport(undefined, { title: "Search" }, { ...call, parent: "s1:task" }),
  ).toMatchObject({ parent: "s1:task", title: "Search", status: "pending" });
});

test("input and output past the cap are cut but counted whole", () => {
  const long = "x".repeat(TOOL_TEXT_LIMIT + 10);
  const entry = applyToolReport(undefined, { input: long, output: long }, call);
  expect(entry.input).toHaveLength(TOOL_TEXT_LIMIT);
  expect(entry.inputChars).toBe(TOOL_TEXT_LIMIT + 10);
  expect(entry.outputChars).toBe(TOOL_TEXT_LIMIT + 10);
});

test("an edit too large to keep whole isn't kept at all, so no cut side reads as removed", () => {
  const entry = applyToolReport(
    undefined,
    {
      diffs: [
        { path: "/w/small.ts", before: "a", after: "b" },
        { path: "/w/huge.ts", before: null, after: "y".repeat(40_000) },
      ],
    },
    call,
  );
  expect(entry.diffs).toEqual([{ path: "/w/small.ts", before: "a", after: "b" }]);
});

test("a command's output streams in chunks, kept up to the cap and counted after it", () => {
  let entry = applyToolReport(undefined, { title: "npm test", status: "in_progress" }, call);
  entry = appendToolOutput(entry, "PASS a\n");
  entry = appendToolOutput(entry, "PASS b\n");
  expect(entry).toMatchObject({ output: "PASS a\nPASS b\n", outputChars: 14 });
  entry = appendToolOutput(entry, "z".repeat(TOOL_TEXT_LIMIT));
  const kept = entry.output;
  entry = appendToolOutput(entry, "after the cap");
  expect(entry.output).toBe(kept);
  expect(entry.outputChars).toBe(14 + TOOL_TEXT_LIMIT + 13);
});

test("successive call reports keep one running work line across intervening thoughts", () => {
  const entries = Array.from({ length: 3 }, (_, index) => {
    const record = { ...call, id: `read-${index}`, at: index * 2 };
    return [
      applyToolReport(
        undefined,
        {
          title: `Read note-${index}.md`,
          toolKind: "read",
          status: index === 2 ? "in_progress" : "completed",
        },
        record,
      ),
      ...(index === 2
        ? []
        : [
            {
              kind: "thought" as const,
              engine: "claude" as const,
              id: `think-${index}`,
              at: index * 2 + 1,
              turn: "turn-1",
              text: "Next file",
            },
          ]),
    ];
  }).flat();
  const [row] = rowsOf(publicEntries(entries)).filter((row) => row.kind === "agent");
  expect(row?.parts).toHaveLength(1);
  const firstKey = row?.parts[0]?.key;
  const updated = entries.map((entry) =>
    entry.kind === "tool" && entry.id === "read-2"
      ? applyToolReport(
          entry,
          { title: "Read final.md", output: "Reading the last file" },
          { ...call, id: entry.id, at: entry.at },
        )
      : entry,
  );
  const [next] = rowsOf(publicEntries(updated)).filter((row) => row.kind === "agent");
  expect(next?.parts).toHaveLength(1);
  expect(next?.parts[0]?.key).toBe(firstKey);
  const run = next?.parts[0];
  expect(run?.kind === "tools" && run.parts.at(-1)).toMatchObject({
    kind: "tool",
    call: { title: "Read final.md", output: "Reading the last file", status: "in_progress" },
  });
});
