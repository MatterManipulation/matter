import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { mcpApp } from "../src/agent/drivers/engine.ts";
import { applyToolReport } from "../src/agent/tool-calls.ts";
import { type Entry, Transcript } from "../src/home/transcript.ts";
import { CARD_DATA_LIMIT, toolCard } from "../src/sdk/cards.ts";
import { APP_RESULT_LIMIT } from "../src/sdk/mcp-apps.ts";

import { line, memoryFile } from "./transcript-file.ts";

it.effect(
  "the chat's records read back as they were written: thinking, subagents, cards, plans, compactions, switches, pages, answers and task reports",
  () =>
    Effect.gen(function* () {
      const records: Entry[] = [
        {
          kind: "user",
          id: "m1",
          at: 1,
          text: "Plan it",
          delivery: { state: "accepted", turn: "t1" },
          schedule: { id: "daily", occurrence: "daily@2026-10-27T09:00" },
        },
        { kind: "start", id: "s-t1", at: 5, turn: "t1", engine: "claude" },
        {
          kind: "thought",
          id: "th1",
          at: 2,
          turn: "t1",
          text: "Reading the plan",
          engine: "claude",
        },
        {
          kind: "tool",
          id: "s:task",
          at: 3,
          turn: "t1",
          title: "Research the lockfile",
          status: "completed",
          engine: "claude",
          subagent: {
            description: "Research the lockfile",
            runs: { engine: "claude" },
            state: "done",
            endedAt: 9000,
          },
        },
        {
          kind: "agent",
          id: "a-sub",
          at: 4,
          turn: "t1",
          parent: "s:task",
          text: "Found it",
          engine: "claude",
        },
        {
          kind: "tool",
          id: "s:graph",
          at: 5,
          turn: "t1",
          title: "Chart the builds",
          status: "completed",
          engine: "claude",
          card: {
            quark: { id: "graph", title: "Graph" },
            view: "chart",
            revision: "r1",
            caller: { kind: "matter-agent", address: "matter-agent" },
            call: "call-graph",
            data: { input: { days: 7 }, result: { points: [] } },
          },
        },
        {
          kind: "tool",
          id: "s:forecast",
          at: 5,
          turn: "t1",
          title: "mcp__weather__forecast",
          status: "completed",
          engine: "codex",
          app: {
            server: "weather",
            digest: "a".repeat(64),
            resource: "ui://weather/forecast",
            session: "s",
            result: { content: [], structuredContent: { c: 21 } },
          },
        },
        {
          kind: "proposal",
          id: "p1",
          at: 6,
          turn: "t1",
          text: "1. Bump",
          state: "open",
          engine: "codex",
        },
        {
          kind: "compaction",
          id: "c1",
          at: 7,
          turn: null,
          state: "done",
          trigger: "auto",
          before: 182_000,
          engine: "codex",
        },
        { kind: "switch", id: "sw1", at: 8, from: "claude", to: "codex" },
        {
          kind: "answer",
          id: "an1",
          at: 8,
          askedAt: 7,
          turn: "t1",
          parent: "s:task",
          call: "s:rm",
          decision: "allow_once",
          engine: "codex",
        },
        {
          kind: "matter",
          id: "matter:t-1",
          at: 8,
          text: "Matter: task t-1 (Outbox: matter_outbox_send) failed; its answer follows.",
          task: {
            id: "t-1",
            owner: { id: "outbox", title: "Outbox" },
            tool: "matter_outbox_send",
            status: "failed",
            reason: "The mail server didn't answer",
          },
          delivery: { state: "accepted", turn: "t1" },
        },
        {
          kind: "matter",
          id: "matter:t-2",
          at: 8,
          text: "Matter: task t-2 (Outbox: matter_outbox_send) finished; its result follows.",
          // A task that finished keeps the card its call shows.
          task: {
            id: "t-2",
            owner: { id: "outbox", title: "Outbox" },
            tool: "matter_outbox_send",
            status: "done",
            card: {
              quark: { id: "outbox", title: "Outbox" },
              view: "sent",
              title: "Sent message",
              revision: "r1",
              caller: { kind: "matter-agent", address: "matter-agent" },
              call: "call-outbox",
              data: { input: { to: "ada@example.com" }, result: { sent: true } },
            },
          },
          delivery: { state: "accepted", turn: "t1" },
        },
        {
          kind: "page",
          id: "pg1",
          at: 9,
          turn: "t1",
          html: "<h1>Hi</h1>",
          height: 120,
          engine: "codex",
        },
        {
          kind: "agent",
          id: "a1",
          at: 10,
          turn: "t1",
          text: "Done",
          engine: "codex",
          final: true,
        },
        { kind: "turn", id: "t1", at: 11, engine: "codex", outcome: "completed" },
      ];
      const { value } = memoryFile();
      const transcript = yield* Transcript.open(value);
      for (const record of records) yield* transcript.put(record);
      const reopened = yield* Transcript.open(value);
      expect(reopened.list()).toEqual(records);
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
      call: "call-chart",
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
