import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect } from "vitest";
import { mcpApp } from "../src/agent/drivers/engine.ts";
import { applyToolReport } from "../src/agent/tool-calls.ts";
import {
  type Delivery,
  type Entry,
  Transcript,
  type TranscriptFile,
  transcriptFile,
} from "../src/home/transcript.ts";
import { CARD_DATA_LIMIT, toolCard } from "../src/sdk/cards.ts";
import { APP_RESULT_LIMIT } from "../src/sdk/mcp-apps.ts";
import { diskGate } from "./session-scenarios.ts";
import { tempFolder } from "./temp-folder.ts";

import { line, memoryFile, WRITE_FAILED } from "./transcript-file.ts";

it.effect("an entry is written before it is kept, and a refused write keeps nothing", () =>
  Effect.gen(function* () {
    const { file, value } = memoryFile();
    const transcript = yield* Transcript.open(value);
    yield* transcript.put({ kind: "note", id: "n1", at: 1, text: "hello", tone: "info" });
    expect(file.text).toBe(line({ kind: "note", id: "n1", at: 1, text: "hello", tone: "info" }));
    file.refusing = true;
    yield* Effect.map(
      Effect.flip(transcript.put({ kind: "note", id: "n2", at: 1, text: "lost", tone: "info" })),
      (failure) => expect(failure).toMatchObject(WRITE_FAILED),
    );
    expect(transcript.list().map((entry) => entry.id)).toEqual(["n1"]);
  }),
);

it.effect("a later record replaces an entry in its first place", () =>
  Effect.gen(function* () {
    const { value } = memoryFile(
      [
        line({ kind: "agent", engine: "claude", id: "a1", at: 1, turn: null, text: "Hel" }),
        line({ kind: "note", id: "n1", at: 1, text: "between", tone: "info" }),
        line({ kind: "agent", engine: "claude", id: "a1", at: 1, turn: null, text: "Hello" }),
      ].join(""),
    );
    const transcript = yield* Transcript.open(value);
    expect(transcript.list()).toEqual([
      { kind: "agent", id: "a1", at: 1, turn: null, text: "Hello", engine: "claude" },
      { kind: "note", id: "n1", at: 1, text: "between", tone: "info" },
    ]);
  }),
);

it.effect("a message moves to the end as it leaves the queue, and reads there after a reopen", () =>
  Effect.gen(function* () {
    const { value } = memoryFile();
    const transcript = yield* Transcript.open(value);
    const message = (id: string, delivery: Delivery): Entry => ({
      kind: "user",
      id,
      at: 1,
      text: id,
      delivery,
    });
    const queued = (position: number): Delivery => ({
      state: "queued",
      position: [position],
    });
    yield* transcript.put(message("u1", queued(1)));
    yield* transcript.put(message("u2", queued(2)));
    yield* transcript.put({
      kind: "agent",
      engine: "claude",
      id: "a0",
      at: 1,
      turn: null,
      text: "meanwhile",
    });
    yield* transcript.put(message("u1", { state: "sending", turn: "t-u1" }));
    const order = (entries: Entry[]) => entries.map((entry) => entry.id);
    expect(order(transcript.list())).toEqual(["u2", "a0", "u1"]);
    expect(order(transcript.queued())).toEqual(["u2"]);
    const reopened = yield* Transcript.open(value);
    expect(order(reopened.list())).toEqual(["u2", "a0", "u1"]);
  }),
);

it.effect(
  "a turn a message typed elsewhere started ends as interrupted after a crash; a turn it was taken into isn't its to end",
  () =>
    Effect.gen(function* () {
      const typed = { kind: "user", at: 1, remote: true } as const;
      const { value } = memoryFile(
        line({
          ...typed,
          id: "u1",
          delivery: { state: "accepted", turn: "e1" },
          text: "From my phone",
        }) +
          line({ kind: "start", id: "s-e1", at: 1, turn: "e1", engine: "claude" }) +
          line({
            ...typed,
            id: "u2",
            delivery: { state: "accepted", turn: "r2" },
            text: "And this",
          }),
      );
      const transcript = yield* Transcript.open(value);
      expect(transcript.list().filter((entry) => entry.kind === "turn")).toMatchObject([
        { id: "e1", outcome: "interrupted" },
      ]);
    }),
);

it.effect(
  "opening takes away a card a call drew while it ran, a task's too, under its call or in a row of its own: no answer comes now; an answered one stays",
  () =>
    Effect.gen(function* () {
      const at = {
        quark: { id: "terminal", title: "Terminal" },
        view: "proposal",
        revision: "r1",
        caller: { kind: "matter-agent" as const, address: "matter-agent" },
        call: "call-1",
      };
      const running = toolCard(at, { command: "ls" }, undefined);
      const answered = toolCard(at, { command: "ls" }, { outcome: "ran" });
      const row = (id: string, card: typeof running) =>
        line({
          kind: "card",
          id,
          at: 1,
          turn: "t1",
          owner: { id: "terminal", title: "Terminal" },
          tool: "matter_terminal_propose",
          card,
          engine: "opencode",
        });
      const { value } = memoryFile(
        [
          line({ kind: "start", id: "s1", at: 1, turn: "t1", engine: "claude" }),
          // A task's call returned the task: it is done, its card still runs.
          line({
            kind: "tool",
            engine: "claude",
            id: "s:1",
            at: 1,
            turn: "t1",
            title: "mcp__matter__matter_terminal_propose",
            status: "completed",
            card: running,
          }),
          row("card:c1", running),
          row("card:c2", answered),
          line({ kind: "turn", id: "t1", at: 1, engine: "claude", outcome: "completed" }),
        ].join(""),
      );
      const transcript = yield* Transcript.open(value);
      const call = transcript.list().find((entry) => entry.id === "s:1");
      expect(call?.kind === "tool" && call.card).toBeUndefined();
      expect(call?.kind === "tool" && call.status).toBe("completed");
      const rows = transcript.list().flatMap((entry) => (entry.kind === "card" ? [entry] : []));
      expect(rows.map((entry) => [entry.id, entry.card])).toEqual([
        ["card:c1", undefined],
        ["card:c2", answered],
      ]);
    }),
);

it.effect(
  "opening repairs what a crash left: a torn line, a message sending, a turn that never ended",
  () =>
    Effect.gen(function* () {
      const { file, value } = memoryFile(
        [
          line({
            kind: "user",
            id: "u1",
            at: 1,
            text: "done",
            delivery: { state: "accepted", turn: "t1" },
          }),
          line({ kind: "start", id: "s1", at: 1, turn: "t1", engine: "claude" }),
          line({ kind: "turn", id: "t1", at: 1, engine: "claude", outcome: "completed" }),
          line({
            kind: "user",
            id: "u2",
            at: 1,
            text: "build it",
            delivery: { state: "sending", turn: "t2" },
          }),
          line({ kind: "start", id: "s2", at: 1, turn: "t2", engine: "claude" }),
          line({
            kind: "tool",
            engine: "claude",
            id: "s:1",
            at: 1,
            turn: "t2",
            title: "npm install",
            status: "in_progress",
          }),
          line({
            kind: "tool",
            engine: "claude",
            id: "s:2",
            at: 1,
            turn: "t2",
            title: "read",
            status: "completed",
          }),
          '{"kind":"agent","id":"a2","turn":"t2","te',
        ].join(""),
      );
      const transcript = yield* Transcript.open(value);
      expect(
        transcript
          .list()
          .map((entry) => [
            entry.id,
            entry.kind === "user"
              ? entry.delivery.state
              : entry.kind === "tool"
                ? entry.status
                : entry.kind === "turn"
                  ? entry.outcome
                  : "",
          ]),
      ).toEqual([
        ["u1", "accepted"],
        ["s1", ""],
        ["t1", "completed"],
        ["u2", "unknown"],
        ["s2", ""],
        ["s:1", "interrupted"],
        ["s:2", "completed"],
        ["t2", "interrupted"],
      ]);
      // A crash cut it off: once Matter starts again, it carries on as the person chose.
      expect(transcript.list().at(-1)).toMatchObject({ kind: "turn", id: "t2", cutOff: true });
      // Written again with each entry once, as it now is, without the torn line.
      expect(file.text).toBe(transcript.list().map(line).join(""));
      const reopened = yield* Transcript.open(value);
      expect(reopened.list()).toEqual(transcript.list());
    }),
);

it.effect(
  "a message typed in another client ends no turn of Matter's when the conversation opens again",
  () =>
    Effect.gen(function* () {
      const typed: Entry = {
        kind: "user",
        id: "u1",
        at: 1,
        text: "from my phone",
        delivery: { state: "accepted", turn: "t1" },
        remote: true,
      };
      const turn: Entry = {
        kind: "turn",
        id: "t0",
        at: 1,
        engine: "claude",
        outcome: "completed",
        usage: { totalTokens: 3, inputTokens: 1, outputTokens: 2 },
      };
      const { value } = memoryFile([line(turn), line(typed)].join(""));
      const transcript = yield* Transcript.open(value);
      expect(transcript.list()).toEqual([turn, typed]);
    }),
);

it.effect("a conversation that only needs compacting opens on a full disk, left as it was", () =>
  Effect.gen(function* () {
    const text = [
      line({ kind: "agent", engine: "claude", id: "a1", at: 1, turn: null, text: "Hel" }),
      line({ kind: "agent", engine: "claude", id: "a1", at: 1, turn: null, text: "Hello" }),
    ].join("");
    const { file, value } = memoryFile(text);
    file.refusing = true;
    const transcript = yield* Transcript.open(value);
    expect(transcript.list()).toMatchObject([{ id: "a1", text: "Hello" }]);
    expect(file.text).toBe(text);
  }),
);

it.effect(
  "what a crash left is repaired a record at a time when the file can't be written again whole",
  () =>
    Effect.gen(function* () {
      const { file, value } = memoryFile(
        [
          line({
            kind: "user",
            id: "u1",
            at: 1,
            text: "build it",
            delivery: { state: "sending", turn: "t1" },
          }),
          line({ kind: "start", id: "s1", at: 1, turn: "t1", engine: "claude" }),
          // Torn by the crash.
          '{"kind":"agent","id":"a1","turn":"t1","te',
        ].join(""),
      );
      file.refusingWhole = true;
      const transcript = yield* Transcript.open(value);
      expect(
        file.text
          .trimEnd()
          .split("\n")
          .map((record) => JSON.parse(record)),
      ).toEqual([
        {
          kind: "user",
          id: "u1",
          at: 1,
          text: "build it",
          delivery: { state: "sending", turn: "t1" },
        },
        { kind: "start", id: "s1", at: 1, turn: "t1", engine: "claude" },
        ...transcript.list().filter((entry) => entry.kind !== "start"),
      ]);
      yield* transcript.put({ kind: "note", id: "n1", at: 2, text: "after", tone: "info" });
      file.refusingWhole = false;
      const reopened = yield* Transcript.open(value);
      expect(reopened.list()).toMatchObject([
        { id: "u1", delivery: { state: "unknown" } },
        { id: "s1", kind: "start" },
        { id: "t1", kind: "turn", outcome: "interrupted" },
        { id: "n1", text: "after" },
      ]);
    }),
);

it.effect("a repair the disk refuses stops the start, saying what to do", () =>
  Effect.gen(function* () {
    const { file, value } = memoryFile(
      line({
        kind: "user",
        id: "u1",
        at: 1,
        text: "build it",
        delivery: { state: "sending", turn: "t1" },
      }),
    );
    file.refusing = true;
    const refused = yield* Effect.flip(Transcript.open(value));
    // What the disk said is for agents; the person reads that the conversation wasn't repaired.
    expect(refused).toMatchObject({
      code: "TRANSCRIPT_REPAIR_FAILED",
      guidance: expect.any(String),
      detail: { report: expect.stringContaining("ENOSPC") },
    });
    expect((refused as Error).message).not.toContain("ENOSPC");
  }),
);

it.effect(
  "opening ends a tool call the engine ran outside any turn: nothing survives a restart",
  () =>
    Effect.gen(function* () {
      const { value } = memoryFile(
        line({
          kind: "tool",
          engine: "claude",
          id: "s:9",
          at: 1,
          turn: null,
          title: "Watch the build",
          status: "in_progress",
        }),
      );
      const transcript = yield* Transcript.open(value);
      expect(transcript.list()).toMatchObject([{ id: "s:9", status: "interrupted" }]);
    }),
);

it.effect(
  "a record this Matter can't read and a damaged line are left out with one note, and stay in the file",
  () =>
    Effect.gen(function* () {
      const text = [
        line({ kind: "note", id: "n1", at: 1, text: "kept", tone: "info" }),
        '{"kind":"sketch","id":"k1","strokes":[]}\n',
        "not json\n",
        line({ kind: "note", id: "n2", at: 2, text: "also kept", tone: "info" }),
      ].join("");
      const { file, value } = memoryFile(text);
      const transcript = yield* Transcript.open(value);
      const notes = transcript.list().filter((entry) => entry.kind === "note");
      expect(notes.map((note) => note.text).slice(0, 2)).toEqual(["kept", "also kept"]);
      expect(notes[2]).toMatchObject({ tone: "problem" });
      // Nothing is lost: all of it is still there, and the note isn't said twice.
      expect(file.text.startsWith(text)).toBe(true);
      const again = yield* Transcript.open(value);
      expect(again.list().filter((entry) => entry.kind === "note")).toHaveLength(3);
    }),
);

it.effect("a damaged line's bytes count as the file's, so a torn tail is cut where it starts", () =>
  Effect.gen(function* () {
    const path = join(
      yield* Effect.promise(() => tempFolder("transcript-bytes")),
      "transcript.jsonl",
    );
    const saved = line({ kind: "note", id: "n1", at: 1, text: "kept", tone: "info" });
    yield* Effect.promise(() =>
      writeFile(
        path,
        Buffer.concat([
          Buffer.from([0xff, 0xfe, 0x0a]),
          Buffer.from(saved),
          Buffer.from('{"kind":'),
        ]),
      ),
    );
    yield* Transcript.open(transcriptFile(path));
    const written = yield* Effect.promise(() => readFile(path));
    expect(written.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xfe, 0x0a]));
    expect(written.toString()).not.toContain('{"kind":\n');
    expect(written.toString().endsWith("}\n")).toBe(true);
  }),
);

it.effect(
  "a record this Matter couldn't read back is refused, not written, so the conversation still opens",
  () =>
    Effect.gen(function* () {
      const { file, value } = memoryFile();
      const transcript = yield* Transcript.open(value);
      const report: Entry = {
        kind: "matter",
        id: "m1",
        at: 1,
        text: "Done",
        quark: { id: "notes", title: "N".repeat(300) },
        delivery: { state: "sending", turn: "t1" },
      };
      // Which field didn't fit is for agents.
      yield* Effect.map(Effect.flip(transcript.put(report)), (failure) =>
        expect(failure).toMatchObject({
          code: "TRANSCRIPT_RECORD_INVALID",
          message: expect.not.stringContaining("quark.title"),
        }),
      );
      expect(file.text).toBe("");
      expect(transcript.get("m1")).toBeUndefined();
      expect((yield* Transcript.open(value)).list()).toEqual([]);
    }),
);

it.effect(
  "a record with a field its kind or state doesn't have is refused whole, never written without it",
  () =>
    Effect.gen(function* () {
      const { file, value } = memoryFile();
      const transcript = yield* Transcript.open(value);
      const sent = {
        kind: "user",
        id: "u1",
        at: 1,
        text: "hi",
        delivery: { state: "accepted", turn: "t1" },
      } as const;
      for (const record of [
        { ...sent, added: true },
        // A place in the queue it has left.
        { ...sent, delivery: { ...sent.delivery, position: [1] } },
        // Removed pre-release shapes: rejected on put and skipped on open.
        { ...sent, delivery: { state: "queued", position: [1], revision: 0 } },
        { ...sent, sentNow: { tool: "read" } },
        {
          kind: "matter",
          id: "m1",
          at: 1,
          text: "hi",
          agent: "Reviewer",
          delivery: { state: "accepted", turn: "t1" },
        },
        {
          kind: "tool",
          id: "s:1",
          at: 1,
          turn: "t1",
          title: "Sub",
          status: "completed",
          engine: "claude",
          subagent: { kind: "explore", state: "done" },
        },
        { kind: "answer", id: "an1", at: 2, turn: "t1", decision: "allow_once", engine: "claude" },
        {
          kind: "asked",
          id: "ak1",
          at: 2,
          turn: "t1",
          reply: { kind: "declined", questions: [] },
          engine: "claude",
        },
        { kind: "turn", id: "t1", at: 2, outcome: "completed" },
        { kind: "turn", id: "t2", at: 2, outcome: "cancelled" },
        { kind: "turn", id: "t3", at: 2, outcome: "failed" },
      ]) {
        yield* Effect.map(Effect.flip(transcript.put(record as Entry)), (failure) =>
          expect(failure).toMatchObject({
            code: "TRANSCRIPT_RECORD_INVALID",
          }),
        );
        const reopened = yield* Transcript.open(memoryFile(`${JSON.stringify(record)}\n`).value);
        expect(reopened.list().filter((entry) => entry.kind !== "note")).toEqual([]);
      }
      expect(file.text).toBe("");
    }),
);

it.effect(
  "a record asked for after another lands after it, however long the file takes with the first",
  () =>
    Effect.gen(function* () {
      const { file, value } = memoryFile();
      let first = true;
      const held = yield* diskGate;
      const slow: TranscriptFile = {
        ...value,
        append: Effect.fn(function* (more) {
          // The first write takes longer than the one asked for after it.
          if (first) {
            first = false;
            yield* Effect.promise(() => held.hold());
          }
          yield* value.append(more);
        }),
      };
      const transcript = yield* Transcript.open(slow);
      const initial = yield* transcript
        .put({
          kind: "agent",
          engine: "claude",
          id: "a1",
          at: 1,
          turn: null,
          text: "Hel",
        })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* held.entered;
      const following = yield* transcript
        .put({
          kind: "agent",
          engine: "claude",
          id: "a1",
          at: 1,
          turn: null,
          text: "Hello",
        })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* held.release;
      yield* Fiber.join(initial);
      yield* Fiber.join(following);
      expect(transcript.get("a1")).toMatchObject({ text: "Hello" });
      expect((yield* Transcript.open(value)).get("a1")).toMatchObject({
        text: "Hello",
      });
      expect(
        file.text.endsWith(
          line({ kind: "agent", id: "a1", at: 1, turn: null, text: "Hello", engine: "claude" }),
        ),
      ).toBe(true);
    }),
);

it.effect("appending flushes to disk on turn ends, and not on intermediate streaming writes", () =>
  Effect.gen(function* () {
    const { value } = memoryFile();
    const synced: Array<{ kind: string; sync: boolean }> = [];
    const watched: TranscriptFile = {
      ...value,
      append: (text, options) => {
        const entry = JSON.parse(text) as { kind: string };
        synced.push({ kind: entry.kind, sync: options?.sync === true });
        return value.append(text, options);
      },
    };
    const transcript = yield* Transcript.open(watched);
    yield* transcript.put({ kind: "start", id: "s1", at: 1, turn: "t1", engine: "claude" });
    yield* transcript.put({
      kind: "agent",
      engine: "claude",
      id: "a1",
      at: 2,
      turn: "t1",
      text: "Working...",
    });
    yield* transcript.put({
      kind: "turn",
      id: "t1",
      at: 3,
      engine: "claude",
      outcome: "completed",
    });
    expect(synced).toEqual([
      { kind: "start", sync: false },
      { kind: "agent", sync: false },
      { kind: "turn", sync: true },
    ]);
  }),
);

it.effect("transcriptFile flushes turn ends and whole rewrites on disk cleanly", () =>
  Effect.gen(function* () {
    const path = join(
      yield* Effect.promise(() => tempFolder("transcript-durable")),
      "transcript.jsonl",
    );
    const first = yield* Transcript.open(transcriptFile(path));
    yield* first.put({
      kind: "agent",
      engine: "claude",
      id: "a1",
      at: 1,
      turn: "t1",
      text: "Hel",
    });
    yield* first.put({
      kind: "agent",
      engine: "claude",
      id: "a1",
      at: 2,
      turn: "t1",
      text: "Hello",
    });
    yield* first.put({
      kind: "turn",
      id: "t1",
      at: 3,
      engine: "claude",
      outcome: "completed",
    });
    // Reopening compacts the duplicate streaming record via durable replace().
    const reopened = yield* Transcript.open(transcriptFile(path));
    expect(reopened.list()).toHaveLength(2);
    const lines = (yield* Effect.promise(() => readFile(path, "utf8"))).trim().split("\n");
    expect(lines).toHaveLength(2);
  }),
);

it.effect(
  "start records require engine, crash repair copies it onto interrupted turns, and stored tool cards require call",
  () =>
    Effect.gen(function* () {
      const { value: openStart } = memoryFile(
        `${JSON.stringify({ kind: "start", id: "s1", at: 1, turn: "t1", engine: "codex" })}\n`,
      );
      const repaired = yield* Transcript.open(openStart);
      expect(repaired.list().find((entry) => entry.kind === "turn")).toMatchObject({
        kind: "turn",
        id: "t1",
        engine: "codex",
        outcome: "interrupted",
        cutOff: true,
      });

      const { value: legacyStart } = memoryFile(
        `${JSON.stringify({ kind: "start", id: "s1", at: 1, turn: "t1" })}\n`,
      );
      const refusedStart = yield* Transcript.open(legacyStart);
      expect(refusedStart.list().some((entry) => entry.id === "damaged-lines")).toBe(true);
      expect(refusedStart.list().some((entry) => entry.kind === "start")).toBe(false);

      const { value: legacyInterrupted } = memoryFile(
        `${JSON.stringify({ kind: "turn", id: "t1", at: 1, outcome: "interrupted", cutOff: true })}\n`,
      );
      const refusedTurn = yield* Transcript.open(legacyInterrupted);
      expect(refusedTurn.list().some((entry) => entry.id === "damaged-lines")).toBe(true);
      expect(refusedTurn.list().some((entry) => entry.kind === "turn")).toBe(false);

      const { value: legacyCard } = memoryFile(
        `${JSON.stringify({
          kind: "tool",
          id: "c1",
          at: 1,
          turn: "t1",
          title: "Run",
          status: "completed",
          engine: "claude",
          card: {
            quark: { id: "terminal", title: "Terminal" },
            view: "proposal",
            revision: "r1",
            caller: { kind: "matter-agent", address: "matter-agent" },
          },
        })}\n`,
      );
      const refusedCard = yield* Transcript.open(legacyCard);
      expect(refusedCard.list().some((entry) => entry.id === "damaged-lines")).toBe(true);
      expect(refusedCard.list().some((entry) => entry.kind === "tool")).toBe(false);
    }),
);

it.effect(
  "a restart stops what was left running: an engine's background subagent and a compaction, never a helper's row, which its own conversation says",
  () =>
    Effect.gen(function* () {
      const { value } = memoryFile(
        line({
          kind: "tool",
          engine: "claude",
          id: "s:task",
          at: 1,
          turn: null,
          title: "Watch the logs",
          status: "completed",
          subagent: { description: "Watch the logs", state: "running" },
        }) +
          line({
            kind: "compaction",
            engine: "claude",
            id: "c1",
            at: 2,
            turn: null,
            state: "running",
          }) +
          line({
            kind: "proposal",
            engine: "claude",
            id: "p1",
            at: 3,
            turn: "t0",
            text: "Plan",
            state: "open",
          }) +
          line({ kind: "turn", id: "t0", at: 4, engine: "claude", outcome: "completed" }) +
          line({
            kind: "tool",
            engine: "claude",
            id: "s:helper",
            at: 5,
            turn: null,
            title: "Review",
            status: "completed",
            subagent: { helper: "a".repeat(32), description: "Review", state: "running" },
          }),
      );
      const transcript = yield* Transcript.open(value);
      expect(transcript.list()).toMatchObject([
        { id: "s:task", status: "completed", subagent: { state: "stopped" } },
        { id: "c1", state: "failed" },
        { id: "p1", state: "open" },
        { id: "t0", outcome: "completed" },
        { id: "s:helper", subagent: { state: "running" } },
      ]);
    }),
);

it.effect("a call's card keeps its data only within the cap, and a record past it is refused", () =>
  Effect.gen(function* () {
    const shown = {
      quark: { id: "graph", title: "Graph" },
      view: "chart",
      revision: "r1",
      caller: { kind: "own-agent" as const, key: "builder" },
      call: "call-1",
    };
    const big = "x".repeat(CARD_DATA_LIMIT);
    expect(toolCard(shown, { days: 7 }, { points: [] })).toEqual({
      ...shown,
      data: { input: { days: 7 }, result: { points: [] } },
    });
    // Too large to keep: the card stays, saying so, rather than a cut that can't parse.
    expect(toolCard(shown, { days: 7 }, { note: big })).toEqual(shown);
    const call = (card: Extract<Entry, { kind: "tool" }>["card"]): Entry => ({
      kind: "tool",
      id: "s:chart",
      at: 1,
      turn: null,
      title: "Chart",
      status: "completed",
      engine: "claude",
      card,
    });
    const { value } = memoryFile();
    const transcript = yield* Transcript.open(value);
    yield* Effect.map(
      Effect.flip(transcript.put(call({ ...shown, data: { input: {}, result: { note: big } } }))),
      (failure) => expect(failure).toMatchObject({ code: "TRANSCRIPT_RECORD_INVALID" }),
    );
    yield* transcript.put(call(toolCard(shown, { days: 7 }, { note: big })));
    expect((yield* Transcript.open(value)).list()).toEqual([call(shown)]);
  }),
);

it.effect(
  "a call's app keeps its result only within the cap, and a record past it is refused",
  () =>
    Effect.gen(function* () {
      const call = (app: Extract<Entry, { kind: "tool" }>["app"]): Entry => ({
        kind: "tool",
        id: "s:forecast",
        at: 1,
        turn: "t1",
        title: "Forecast",
        status: "completed",
        engine: "claude",
        app,
      });
      const reported = mcpApp("weather", "a".repeat(64), "ui://weather/forecast");
      if (!reported) throw new Error("Expected an external app");
      const app = {
        server: reported.server,
        digest: reported.digest,
        resource: reported.resource,
        session: "s",
      };
      const big = { content: [{ type: "text", text: "x".repeat(APP_RESULT_LIMIT) }] };
      const { value } = memoryFile();
      const transcript = yield* Transcript.open(value);
      yield* Effect.map(Effect.flip(transcript.put(call({ ...app, result: big }))), (failure) =>
        expect(failure).toMatchObject({
          code: "TRANSCRIPT_RECORD_INVALID",
        }),
      );
      // What the engine reported past the cap stays out, and the app is kept.
      const kept = applyToolReport(
        undefined,
        { app: reported, result: big, status: "completed" },
        {
          id: "s:forecast",
          turn: "t1",
          at: 1,
          engine: "claude",
          session: "s",
        },
      );
      expect(kept.app).toEqual(app);
      // A result alone, with no app, is no part of the record.
      expect(
        applyToolReport(
          undefined,
          { result: { content: [] } },
          {
            id: "s:x",
            turn: "t1",
            at: 1,
            engine: "claude",
            session: "s",
          },
        ),
      ).not.toHaveProperty("app");
      yield* transcript.put(call({ ...app, result: { content: [] } }));
      // Opened again, the call reads as written (its turn, never ended, is closed as interrupted).
      const reopened = (yield* Transcript.open(value)).list();
      expect(reopened.filter((entry) => entry.kind === "tool")).toEqual([
        call({ ...app, result: { content: [] } }),
      ]);
    }),
);
