import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { type Conversation, makeConversation } from "../src/agent/conversation.ts";
import { OptionRefused } from "../src/agent/drivers/engine.ts";
import { ConversationMovedOn } from "../src/agent/engine-session/message-errors.ts";
import { afterLimit } from "../src/agent/limits.ts";
import { conversationFiles } from "../src/home/conversation-files.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { LimitFallback } from "../src/sdk/preferences.ts";
import { wholeFiles } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const scenario = Effect.fn("limits.scenario")(function* (
  fallback?: LimitFallback,
  fail?: "move" | "option" | "word",
) {
  const notes: string[] = [];
  const words: { engine: string; text: string; turn: string | undefined }[] = [];
  const resets: unknown[] = [];
  const logs: string[] = [];
  const asked: string[] = [];
  const files = conversationFiles(yield* Effect.promise(() => tempFolder("limits")));
  let model = "original";
  // Where the fallback's work ends: a reset, the word written, or its last log line.
  const done = yield* Deferred.make<void>();
  const end = () => Deferred.doneUnsafe(done, Effect.void);
  const make = (engine: "claude" | "codex") => ({
    view: Effect.sync(() => ({
      engine,
      auth: { state: "unknown" as const },
      connection: { state: "ready" as const },
      options: [{ id: "model", name: "Model", current: model, values: [] }],
      commands: [],
      queued: [],
      approvals: [],
      questions: [],
      running: false,
    })),
    load: () => Effect.void,
    leave: () => Effect.void,
    close: () => Effect.void,
    release: () => Effect.void,
    continueCutOff: () => Effect.void,
    note: (tone: "info" | "problem", text: string) =>
      Effect.sync(() => {
        notes.push(`${tone}: ${text}`);
      }),
    setOption: (_id: string, value: string) =>
      fail === "option"
        ? Effect.fail(
            new OptionRefused({
              message: "A refused choice",
              detail: { report: "Native protocol detail" },
            }),
          )
        : Effect.sync(() => {
            model = value;
          }),
    fromMatter: (message: { text: string }, turn?: string) =>
      fail === "word"
        ? Effect.fail(matterFailureOf({ code: "REFUSED", message: "The conversation moved on." }))
        : Effect.sync(() => {
            words.push({ engine, text: message.text, turn });
            end();
          }),
    // The limited turn is the conversation's last, as nothing came after it here.
    lastIs: (turn: string) =>
      Effect.succeed({
        kind: "turn" as const,
        id: turn,
        at: 0,
        engine,
        outcome: "failed" as const,
      }),
    letGo: () => Effect.void,
    limitOf: (turn: string) =>
      Effect.suspend(() => {
        asked.push(`${engine}:${turn}`);
        return engine === "codex"
          ? Effect.fail(new ConversationMovedOn({ reason: "reset" }))
          : Effect.succeed({ turn, engine, at: 123 });
      }),
  });
  const conversation: Conversation<ReturnType<typeof make>> = yield* makeConversation({
    files,
    changed: () => {},
    make: (engine) =>
      fail === "move" && engine === "codex"
        ? Effect.fail(matterFailureOf({ code: "REFUSED", message: "Codex is unavailable." }))
        : Effect.succeed(make(engine === "codex" ? "codex" : "claude")),
    apply: (engine) => conversation.move(engine),
  });
  yield* conversation.move("claude");
  yield* afterLimit(
    conversation,
    { turn: "limited", engine: "claude" },
    {
      fallback: () => Effect.succeed(fallback),
      continueAt: (reset) => {
        resets.push(reset);
        end();
      },
      log: (line) => {
        logs.push(line);
        if (line.startsWith("It won't continue by itself")) end();
      },
    },
  );
  // The fallback runs in the conversation's background, which closing ends.
  yield* Deferred.await(done);
  yield* conversation.close("done");
  return { notes, words, resets, logs, asked, model };
});

it.effect("without a fallback the limited turn continues at its reset", () =>
  Effect.gen(function* () {
    expect(yield* scenario()).toMatchObject({
      resets: [{ engine: "claude", turn: "limited", at: 123 }],
      notes: [],
      asked: ["claude:limited"],
    });
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a refused fallback move leaves a visible problem and asks the current session for its reset",
  () =>
    Effect.gen(function* () {
      expect(yield* scenario({ engine: "codex", model: "other" }, "move")).toMatchObject({
        notes: ["problem: Codex couldn't take over: Codex is unavailable."],
        resets: [{ engine: "claude", turn: "limited", at: 123 }],
        asked: ["claude:limited"],
      });
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a refused fallback model leaves a visible problem, logs the engine's report and keeps the reset",
  () =>
    Effect.gen(function* () {
      const result = yield* scenario({ engine: "claude", model: "other" }, "option");
      expect(result).toMatchObject({
        notes: ["problem: Claude couldn't take over: A refused choice"],
        resets: [{ engine: "claude", turn: "limited", at: 123 }],
      });
      expect(result.logs.join("\n")).toContain("Native protocol detail");
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("a model fallback on the same engine writes Matter's word and schedules no reset", () =>
  Effect.gen(function* () {
    const result = yield* scenario({ engine: "claude", model: "other" });
    expect(result).toMatchObject({
      model: "other",
      resets: [],
      notes: [],
      asked: [],
      words: [{ engine: "claude", turn: "limited" }],
    });
    expect(result.words[0]?.text).toContain("Claude · other takes over");
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a move whose carry-on word is refused writes a problem and asks the new session, which refuses the old turn",
  () =>
    Effect.gen(function* () {
      const result = yield* scenario({ engine: "codex", model: "other" }, "word");
      expect(result).toMatchObject({
        notes: ["problem: Codex couldn't take over: The conversation moved on."],
        asked: ["codex:limited"],
        resets: [],
        words: [],
      });
      expect(result.logs.at(-1)).toBe(
        `It won't continue by itself: ${new ConversationMovedOn({ reason: "reset" }).message}`,
      );
    }).pipe(Effect.provide(wholeFiles)),
);
