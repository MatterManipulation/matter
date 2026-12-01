import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { expect } from "vitest";
import {
  agentRequestSchema,
  personActSchema,
  windowAgentRequestSchema,
} from "../src/agent/protocol.ts";
import { subagentInput } from "../src/agent/subagents.ts";
import { STRICT } from "../src/home/file.ts";
import { type AgentSnapshot, agentSnapshotSchema } from "../src/sdk/agent-entries.ts";
import { agentStateSchema } from "../src/sdk/agent-state.ts";

it.effect("a quark's journal snapshot retains optional state and entry details", () =>
  Effect.sync(() => {
    const snapshot = {
      seq: 4,
      state: {
        folder: "/work",
        engine: "codex",
        connection: "ready",
        running: false,
        settled: true,
        optionsProblem: "The engine's choices couldn't be read.",
        options: [],
        waiting: [],
      },
      entries: [
        {
          kind: "asked",
          id: "question",
          at: 2,
          turn: "turn",
          reply: {
            kind: "answered",
            answers: [{ question: "Continue?", chose: ["Yes"] }],
          },
          answeredBy: "Claude",
        },
        {
          kind: "tool",
          id: "subagent",
          at: 1,
          turn: "turn",
          title: "Review",
          status: "completed",
          subagent: { state: "done", endedAt: 3 },
        },
        {
          kind: "message",
          id: "message",
          at: 0,
          from: { kind: "person" },
          text: "Review this folder",
          delivery: { state: "accepted", turn: "turn" },
          context: [{ kind: "file", path: "/work", folder: true }],
        },
        { kind: "turn", id: "turn", at: 4, outcome: "interrupted", cutOff: true },
      ],
    } satisfies AgentSnapshot;
    expect(Schema.decodeUnknownSync(agentSnapshotSchema)(snapshot)).toEqual(snapshot);
  }),
);

it.effect("a quark reads a call's helper on another computer whole", () =>
  Effect.sync(() => {
    const snapshot = {
      seq: 2,
      state: {
        engine: "claude",
        connection: "ready",
        running: true,
        settled: false,
        options: [],
        waiting: [],
      },
      entries: [
        {
          kind: "tool",
          id: "call",
          at: 1,
          turn: "turn",
          title: "Review on the laptop",
          status: "in_progress",
          subagent: {
            helper: {
              helper: "0123456789abcdef0123456789abcdef",
              on: {
                id: "6f1c2a4e-8b3d-4c5e-9f0a-1b2c3d4e5f60",
                name: "Laptop",
                device: "0e9d8c7b-6a5f-4e3d-8c1b-0a9f8e7d6c5b",
              },
            },
            runs: { engine: "codex", access: "Read only", next: "Full access" },
            state: "running",
            asks: "approval",
            unheard: "unreachable",
            startedAt: 1,
          },
        },
      ],
    } satisfies AgentSnapshot;
    expect(Schema.decodeUnknownSync(agentSnapshotSchema)(snapshot)).toEqual(snapshot);
  }),
);

it.effect("agent requests refuse unknown keys and non-finite answers", () =>
  Effect.sync(() => {
    expect(
      Result.isFailure(
        Schema.decodeUnknownResult(agentRequestSchema)({ type: "open", extra: true }, STRICT),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        Schema.decodeUnknownResult(personActSchema)(
          { op: "reply", question: "q", reply: { action: "decline", extra: true } },
          STRICT,
        ),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        Schema.decodeUnknownResult(windowAgentRequestSchema)({ op: "stop", extra: true }, STRICT),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        Schema.decodeUnknownResult(personActSchema)(
          {
            op: "reply",
            question: "q",
            reply: { action: "accept", content: { value: Infinity } },
          },
          STRICT,
        ),
      ),
    ).toBe(true);
  }),
);

it.effect(
  "subagent input, as an engine's call carries it in JSON, counts code points and refuses null",
  () =>
    Effect.sync(() => {
      const input = { engine: "pi", description: "🪐".repeat(200), prompt: "Task" };
      expect(Schema.decodeUnknownSync(subagentInput)(input, STRICT)).toEqual(input);
      const refused = (value: unknown) =>
        Result.isFailure(Schema.decodeUnknownResult(subagentInput)(value, STRICT));
      expect(refused({ ...input, description: `${input.description}🪐` })).toBe(true);
      expect(refused({ ...input, access: null })).toBe(true);
    }),
);

it.effect("a quark reads its agent's state on any engine, with the engines it may move to", () =>
  Effect.sync(() => {
    const engines = [
      {
        id: "pi",
        name: "Pi",
        fork: "anywhere",
        side: true,
        asksEveryTime: true,
        signIn: "external",
        account: "Your providers in ~/.pi/agent",
      },
    ];
    const state = Schema.decodeUnknownSync(agentStateSchema)(
      {
        engine: "pi",
        engines,
        connection: "ready",
        running: false,
        settled: true,
        options: [],
        waiting: [],
      },
      STRICT,
    );
    expect(state).toMatchObject({ engine: "pi", engines });
  }),
);
