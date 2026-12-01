import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import { type Conversation, makeConversation } from "../src/agent/conversation.ts";
import { type Catalogue, OptionRefused } from "../src/agent/drivers/engine.ts";
import { type EngineSession, makeEngineSession } from "../src/agent/engine-session.ts";
import { afterLimit } from "../src/agent/limits.ts";
import { changeSession } from "../src/home/agent-sessions.ts";
import { conversationFiles } from "../src/home/conversation-files.ts";
import { inHomeFiles } from "../src/home/home-files.ts";
import { fakeEngine } from "./fake-engine.ts";
import { wholeFiles } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

it.effect(
  "automatic fallback survives leaving the limited session and prompts the chosen engine once",
  () =>
    Effect.gen(function* () {
      const inHome = yield* inHomeFiles;
      const files = conversationFiles(
        yield* Effect.promise(() => tempFolder("conversation-limit")),
      );
      const catalogue: Catalogue = {
        mode: "default",
        modes: [
          { id: "default", name: "Default" },
          { id: "read-only", name: "Read only" },
        ],
        options: [
          { id: "model", name: "Model", current: "one", values: [{ value: "one", name: "One" }] },
        ],
        commands: [],
        images: false,
      };
      const claude = yield* fakeEngine({ catalogue });
      const codex = yield* fakeEngine({ engine: "codex", catalogue });
      const resets = yield* Ref.make(0);
      const preferencesAsked = yield* Deferred.make<void>();
      const preferencesRead = yield* Deferred.make<void>();
      const conversation: Conversation<EngineSession> = yield* makeConversation({
        files,
        changed: () => {},
        apply: (engine) => conversation.move(engine),
        make: (engine, transcript, scope) =>
          makeEngineSession({
            engine,
            transcript,
            driver: engine === "claude" ? claude.driver : codex.driver,
            changeSession: (change) => inHome(changeSession(files.session(engine), change)),
            attach: () => Effect.succeed([]),
            keepImages: () => Effect.succeed([]),
            installed: () => true,
            startMode: () => (engine === "claude" ? "default" : "read-only"),
            cwd: files.folder,
            skills: () => Effect.succeed([]),
            beforeTurn: () => conversation.selection.beforeTurn(engine),
            changed: () => {},
            entries: () => {},
            kept: () => {},
            reported: () => {},
            identified: () => Effect.void,
            log: () => {},
            limited: (turn) =>
              afterLimit(conversation, turn, {
                fallback: () =>
                  Deferred.succeed(preferencesAsked, undefined).pipe(
                    Effect.andThen(Deferred.await(preferencesRead)),
                    Effect.as({ engine: "codex" as const, model: "one" }),
                  ),
                continueAt: () => {
                  resets.ref.current += 1;
                },
                log: () => {},
              }).pipe(Effect.provide(wholeFiles)),
          }).pipe(Scope.provide(scope)),
      });
      yield* conversation.move("claude");
      const session = yield* conversation.chosen();
      yield* session.send({ id: "message", text: "Continue the work" });
      const first = yield* Queue.take(claude.opened);
      const prompt = yield* Queue.take(first.prompts);
      yield* first.emit({
        kind: "turn-ended",
        turn: prompt.turn,
        end: { outcome: "failed", cause: "usageLimit" },
      });
      yield* Deferred.await(preferencesAsked);
      // An owner can end the old session while preferences are being read.
      // The continuation still belongs to the conversation that is moving.
      yield* session.leave();
      yield* Deferred.succeed(preferencesRead, undefined);
      const next = yield* Queue.take(codex.opened);
      const continued = yield* Queue.take(next.prompts);
      expect((yield* (yield* conversation.chosen()).view).engine).toBe("codex");
      expect(
        continued.input.some(
          (part) => part.kind === "text" && part.text.includes("Go on where you left off"),
        ),
      ).toBe(true);
      expect(yield* Ref.get(resets)).toBe(0);
      expect(yield* Queue.size(next.prompts)).toBe(0);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a fallback failure records the person's words, logs the native report and keeps the reset",
  () =>
    Effect.gen(function* () {
      const files = conversationFiles(
        yield* Effect.promise(() => tempFolder("conversation-fallback-failed")),
      );
      const notes = yield* Queue.unbounded<string>();
      const resets = yield* Queue.unbounded<{
        at: number;
        turn: string;
        engine: import("../src/agent/engines.ts").EngineId;
      }>();
      const logs: string[] = [];
      const error = new OptionRefused({
        message: "A refused choice",
        detail: { report: "Native protocol detail" },
      });
      const conversation = yield* makeConversation({
        files,
        changed: () => {},
        apply: () => Effect.void,
        make: () =>
          Effect.succeed({
            view: Effect.succeed({
              engine: "claude" as const,
              auth: { state: "unknown" as const },
              connection: { state: "ready" as const },
              options: [],
              commands: [],
              queued: [],
              approvals: [],
              questions: [],
              running: false,
            }),
            load: () => Effect.void,
            leave: () => Effect.void,
            close: () => Effect.void,
            release: () => Effect.void,
            continueCutOff: () => Effect.void,
            setOption: () => Effect.fail(error),
            fromMatter: () => Effect.void,
            note: (_tone: "info" | "problem", text: string) =>
              Queue.offer(notes, text).pipe(Effect.asVoid),
            // The limited turn is still the conversation's last.
            lastIs: (turn: string) =>
              Effect.succeed({
                kind: "turn" as const,
                id: turn,
                at: 0,
                engine: "claude" as const,
                outcome: "failed" as const,
              }),
            limitOf: (turn: string) =>
              Effect.succeed({ at: 1000, turn, engine: "claude" as const }),
            letGo: () => Effect.void,
          }),
      });
      yield* conversation.move("claude");
      yield* afterLimit(
        conversation,
        { turn: "limited-turn", engine: "claude" },
        {
          fallback: () => Effect.succeed({ engine: "claude", model: "another" }),
          continueAt: (reset) => {
            Queue.offerUnsafe(resets, reset);
          },
          log: (text) => logs.push(text),
        },
      );
      expect(yield* Queue.take(notes)).toBe("Claude couldn't take over: A refused choice");
      expect(yield* Queue.take(resets)).toEqual({
        at: 1000,
        turn: "limited-turn",
        engine: "claude",
      });
      expect(logs.join("\n")).toContain("Native protocol detail");
    }).pipe(Effect.provide(wholeFiles)),
);

const LIMIT_CATALOGUE: Catalogue = {
  mode: "default",
  modes: [
    { id: "default", name: "Default" },
    { id: "read-only", name: "Read only" },
  ],
  options: [
    { id: "model", name: "Model", current: "one", values: [{ value: "one", name: "One" }] },
  ],
  commands: [],
  images: false,
};

/** A conversation on Claude, Codex beside it, whose usage limits go to
 * `afterLimit` with `fallback`: the reset it offers is told to `resets`. */
const limitedConversation = Effect.fn(function* (
  fallback: { engine: "codex"; model: string } | undefined,
) {
  const inHome = yield* inHomeFiles;
  const files = conversationFiles(yield* Effect.promise(() => tempFolder("conversation-held")));
  const claude = yield* fakeEngine({ catalogue: LIMIT_CATALOGUE });
  const codex = yield* fakeEngine({ engine: "codex", catalogue: LIMIT_CATALOGUE });
  const resets = yield* Queue.unbounded<{ at: number; turn: string }>();
  const decided = yield* Queue.unbounded<void>();
  const conversation: Conversation<EngineSession> = yield* makeConversation({
    files,
    changed: () => {},
    apply: (engine) => conversation.move(engine),
    make: (engine, transcript, scope) =>
      makeEngineSession({
        engine,
        transcript,
        driver: engine === "claude" ? claude.driver : codex.driver,
        changeSession: (change) => inHome(changeSession(files.session(engine), change)),
        attach: () => Effect.succeed([]),
        keepImages: () => Effect.succeed([]),
        installed: () => true,
        startMode: () => "default",
        cwd: files.folder,
        skills: () => Effect.succeed([]),
        beforeTurn: () => conversation.selection.beforeTurn(engine),
        changed: () => {},
        entries: () => {},
        kept: () => {},
        reported: () => {},
        identified: () => Effect.void,
        log: () => {},
        limited: (turn) =>
          afterLimit(conversation, turn, {
            fallback: () => Effect.succeed(fallback),
            continueAt: (reset) => {
              Queue.offerUnsafe(resets, reset);
            },
            log: () => {},
          }).pipe(Effect.ensuring(Queue.offer(decided, undefined)), Effect.provide(wholeFiles)),
      }).pipe(Scope.provide(scope)),
  });
  yield* conversation.move("claude");
  const session = yield* conversation.chosen();
  // The person's first message runs; their second waits behind it.
  yield* session.send({ id: "first", text: "Write the report" });
  const limited = yield* Queue.take(claude.opened);
  const prompt = yield* Queue.take(limited.prompts);
  yield* session.send({ id: "second", text: "And add a summary" });
  return { conversation, session, claude, codex, limited, turn: prompt.turn, resets, decided };
});

const textIn = (prompt: { input: readonly { kind: string; text?: string }[] }) =>
  prompt.input.flatMap((part) => (part.kind === "text" && part.text ? [part.text] : [])).join("");

it.effect(
  "a usage limit with a fallback: the fallback takes the limited turn first, then the message that waited",
  () =>
    Effect.gen(function* () {
      const c = yield* limitedConversation({ engine: "codex", model: "one" });
      yield* c.limited.emit({
        kind: "turn-ended",
        turn: c.turn,
        end: { outcome: "failed", cause: "usageLimit", resetsAt: Date.now() + 3_600_000 },
      });
      const next = yield* Queue.take(c.codex.opened);
      const goOn = yield* Queue.take(next.prompts);
      expect(textIn(goOn)).toContain("Go on where you left off");
      yield* next.emit({ kind: "turn-ended", turn: goOn.turn, end: { outcome: "completed" } });
      expect(textIn(yield* Queue.take(next.prompts))).toContain("And add a summary");
      // The limited engine was never sent it.
      expect(yield* Queue.size(c.limited.prompts)).toBe(0);
      expect(yield* Queue.size(c.resets)).toBe(0);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a usage limit with a reset and no fallback holds the message that waits, shown to send now, until it continues",
  () =>
    Effect.gen(function* () {
      const c = yield* limitedConversation(undefined);
      const resetsAt = Date.now() + 3_600_000;
      yield* c.limited.emit({
        kind: "turn-ended",
        turn: c.turn,
        end: { outcome: "failed", cause: "usageLimit", resetsAt },
      });
      expect(yield* Queue.take(c.resets)).toMatchObject({ at: resetsAt, turn: c.turn });
      yield* Queue.take(c.decided);
      yield* Effect.repeat(Effect.yieldNow, { times: 50 });
      expect(yield* Queue.size(c.limited.prompts)).toBe(0);
      const view = yield* c.session.view;
      expect(view.queued.map((entry) => entry.id)).toEqual(["second"]);
      expect(view.sendNow).toEqual(["second"]);
      // Continue at reset goes first, then what waited.
      yield* c.session.scheduled({
        text: "continue",
        schedule: { id: "reset", occurrence: "reset-1" },
        continues: { turn: c.turn, engine: "claude" },
      });
      const continued = yield* Queue.take(c.limited.prompts);
      expect(textIn(continued)).toContain("continue");
      expect((yield* c.session.view).sendNow).toEqual([]);
      yield* c.limited.emit({
        kind: "turn-ended",
        turn: continued.turn,
        end: { outcome: "completed" },
      });
      expect(textIn(yield* Queue.take(c.limited.prompts))).toContain("And add a summary");
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("Send now sends what a usage limit holds to the engine as it is", () =>
  Effect.gen(function* () {
    const c = yield* limitedConversation(undefined);
    yield* c.limited.emit({
      kind: "turn-ended",
      turn: c.turn,
      end: { outcome: "failed", cause: "usageLimit", resetsAt: Date.now() + 3_600_000 },
    });
    yield* Queue.take(c.decided);
    yield* Effect.repeat(Effect.yieldNow, { times: 50 });
    expect(yield* Queue.size(c.limited.prompts)).toBe(0);
    yield* c.session.sendNow(["second"]);
    expect(textIn(yield* Queue.take(c.limited.prompts))).toContain("And add a summary");
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect("a usage limit with no reset and no fallback holds nothing: what waits goes", () =>
  Effect.gen(function* () {
    const c = yield* limitedConversation(undefined);
    yield* c.limited.emit({
      kind: "turn-ended",
      turn: c.turn,
      end: { outcome: "failed", cause: "usageLimit" },
    });
    expect(textIn(yield* Queue.take(c.limited.prompts))).toContain("And add a summary");
    expect(yield* Queue.size(c.resets)).toBe(0);
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a usage limit whose reset has passed as its recovery decides holds nothing: what waits goes",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now());
      const c = yield* limitedConversation(undefined);
      yield* c.limited.emit({
        kind: "turn-ended",
        turn: c.turn,
        end: { outcome: "failed", cause: "usageLimit", resetsAt: Date.now() - 60_000 },
      });
      expect(textIn(yield* Queue.take(c.limited.prompts))).toContain("And add a summary");
      expect(yield* Queue.size(c.resets)).toBe(0);
    }).pipe(Effect.provide(wholeFiles)),
);

/** A usage limit on Claude that resets in an hour, its continuation offered;
 * the clock is the session's, from now. */
const limitedForAnHour = Effect.fn(function* () {
  yield* TestClock.setTime(Date.now());
  const c = yield* limitedConversation(undefined);
  const resetsAt = (yield* Clock.currentTimeMillis) + 3_600_000;
  yield* c.limited.emit({
    kind: "turn-ended",
    turn: c.turn,
    end: { outcome: "failed", cause: "usageLimit", resetsAt },
  });
  yield* Queue.take(c.resets);
  yield* Queue.take(c.decided);
  return c;
});

it.effect(
  "a continuation the person cancelled keeps what waits held until the reset, then it goes, with no word to go on",
  () =>
    Effect.gen(function* () {
      // The continuation never comes: the person cancelled it.
      const c = yield* limitedForAnHour();
      // Held while a continuation due at the reset could still go first.
      yield* TestClock.adjust("61 minutes");
      yield* Effect.repeat(Effect.yieldNow, { times: 50 });
      expect(yield* Queue.size(c.limited.prompts)).toBe(0);
      yield* TestClock.adjust("1 minute");
      const next = yield* Queue.take(c.limited.prompts);
      expect(textIn(next)).toContain("And add a summary");
      expect(textIn(next)).not.toContain("continue");
      expect((yield* c.session.view).sendNow).toEqual([]);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("a reset passed while its continuation's run was missed lets what waits go", () =>
  Effect.gen(function* () {
    // The computer slept through the reset: the run was skipped, and the clock jumped.
    const c = yield* limitedForAnHour();
    yield* TestClock.setTime(Date.now() + 2 * 3_600_000);
    expect(textIn(yield* Queue.take(c.limited.prompts))).toContain("And add a summary");
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect("a message given back by Stop and sent again after the reset goes", () =>
  Effect.gen(function* () {
    const c = yield* limitedForAnHour();
    yield* c.session.stop();
    yield* Effect.repeat(Effect.yieldNow, { times: 50 });
    expect((yield* c.session.view).queued).toEqual([]);
    yield* TestClock.adjust("62 minutes");
    yield* c.session.send({ id: "again", text: "And add a summary, please" });
    expect(textIn(yield* Queue.take(c.limited.prompts))).toContain("please");
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect("the continuation that comes as the limit resets still goes ahead of what waited", () =>
  Effect.gen(function* () {
    const c = yield* limitedForAnHour();
    // The scheduler's run, a moment after the reset, from another process.
    yield* TestClock.adjust("60 minutes");
    yield* Effect.repeat(Effect.yieldNow, { times: 50 });
    yield* c.session.scheduled({
      text: "continue",
      schedule: { id: "reset", occurrence: "reset-1" },
      continues: { turn: c.turn, engine: "claude" },
    });
    expect(textIn(yield* Queue.take(c.limited.prompts))).toContain("continue");
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "what a usage limit holds of Matter's own, a helper's report, is what Send now sends",
  () =>
    Effect.gen(function* () {
      const c = yield* limitedForAnHour();
      // Only Matter's report waits: the person's own went back to their box.
      yield* c.session.stop();
      yield* c.session.fromMatter({ kind: "matter", id: "report", text: "The review is done." });
      const view = yield* c.session.view;
      expect(view.queued.map((entry) => entry.id)).toEqual(["report"]);
      expect(view.sendNow).toEqual(["report"]);
      yield* c.session.sendNow(["report"]);
      expect(textIn(yield* Queue.take(c.limited.prompts))).toContain("The review is done.");
    }).pipe(Effect.provide(wholeFiles)),
);
