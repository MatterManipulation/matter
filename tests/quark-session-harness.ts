import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { ConversationNeedsEngine } from "../src/agent/conversation-failures.ts";
import type { QuarkAgentChange, QuarkAgentOwner } from "../src/agent/quark-sessions.ts";
import { makeQuarkSessions } from "../src/agent/quark-sessions.ts";
import type { AgentEngine } from "../src/sdk/agents.ts";
import { isCodedFailure } from "../src/sdk/coded-error.ts";
import type { QuarkConversation } from "../src/sdk/conversations.ts";
import type { AgentPreferences } from "../src/sdk/preferences.ts";
import { FakeSession } from "./quark-session-fake.ts";
import { tempFolder } from "./temp-folder.ts";

export const quark = { id: "projects", title: "Projects" };
export const owner = (key: string, installation = "inst-a"): QuarkAgentOwner => ({
  installation,
  key,
  quark,
});

export const setup = Effect.fn("TestQuarkSessions.make")(function* ({
  waiting = false,
  emitMs = 1,
  answerHelper,
  matterEngine = () => "claude",
  preferences,
}: {
  waiting?: boolean;
  emitMs?: number;
  answerHelper?: Parameters<typeof makeQuarkSessions>[0]["answerHelper"];
  /** The engine Matter's own agent runs on now, if one is chosen. */
  matterEngine?: () => AgentEngine | undefined;
  preferences?: AgentPreferences;
} = {}) {
  const home = yield* Effect.promise(() => tempFolder("quark-sessions"));
  const folder = join(home, "work");
  yield* Effect.promise(() => mkdir(folder));
  const made: FakeSession[] = [];
  const descriptors: (() => { instructions?: string })[] = [];
  /** The parent each session was made as: its life's address. */
  const parents: QuarkConversation[] = [];
  const changes: QuarkAgentChange[] = [];
  const reported: string[] = [];
  const sessions = yield* makeQuarkSessions({
    home,
    emitMs,
    restMs: 5,
    ...(preferences ? { preferences: Effect.succeed(preferences) } : {}),
    limited: () => Effect.void,
    // What the engine offers: a model, for choices made while an agent is closed.
    offered: () =>
      Effect.succeed({
        options: [
          {
            id: "model",
            name: "Model",
            current: "sonnet",
            values: [
              { value: "sonnet", name: "Sonnet" },
              { value: "opus", name: "Opus" },
            ],
          },
        ],
      }),
    matterEngine: Effect.suspend(() => {
      const engine = matterEngine();
      return engine ? Effect.succeed(engine) : Effect.fail(new ConversationNeedsEngine({}));
    }),
    // No quark is installed here.
    make: (_owner, descriptor, _token, hooks, { engine, parent }) =>
      Effect.sync(() => {
        descriptors.push(descriptor);
        parents.push(parent);
        const session = new FakeSession(hooks, waiting, engine as "claude" | "codex");
        made.push(session);
        return session;
      }),
    changed: (change) => changes.push(change),
    reported: (_owner, id) => reported.push(id),
    log: () => {},
    // No helpers here.
    answerHelper: answerHelper ?? (() => Effect.void),
    opened: () => Effect.void,
    closing: () => Effect.void,
  });
  const descriptor = { name: "Builder", engine: "claude" as const, folder };
  return { home, folder, made, changes, reported, sessions, descriptor, descriptors, parents };
});

export const code = (
  work: Effect.Effect<unknown, unknown> | (() => Effect.Effect<unknown, unknown>),
) =>
  Effect.suspend(() => (typeof work === "function" ? work() : work)).pipe(
    Effect.match({
      onSuccess: () => "none",
      onFailure: (error) => (isCodedFailure(error) ? error.code : "uncoded"),
    }),
  );
