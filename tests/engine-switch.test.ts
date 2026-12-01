import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { provide as importScope } from "effect/Scope";
import { expect, vi } from "vitest";
import { makeEngineSession } from "../src/agent/engine-session.ts";
import {
  type AgentAccess,
  allowsNoMore,
  carriedMode,
  type EngineId,
  startMode,
} from "../src/agent/engines.ts";
import { afterLimit } from "../src/agent/limits.ts";
import type { PersonAct, ResetLimit } from "../src/agent/protocol.ts";
import { publicSnapshot } from "../src/agent/public-agent.ts";
import type { QuarkAgentOwner } from "../src/agent/quark-sessions.ts";
import { makeQuarkSessions } from "../src/agent/quark-sessions.ts";
import {
  carryMode,
  changeSession,
  loadSession,
  saveChoice,
  saveSession,
} from "../src/home/agent-sessions.ts";
import { conversationFiles } from "../src/home/conversation-files.ts";
import { inHomeFiles } from "../src/home/home-files.ts";
import { agentFiles } from "../src/home/quark-agents.ts";
import type { Entry } from "../src/home/transcript.ts";
import type { LimitFallback } from "../src/sdk/preferences.ts";
import { wholeFiles } from "./home.ts";
import { type ScenarioScript as FakeEngineScript, scenarioEngine } from "./scenario-engine.ts";
import { gate } from "./session-scenarios.ts";
import { tempFolder } from "./temp-folder.ts";

/** A read of one file whose answer is held once it has read, until the
 * test lets it go: a reader that read before a write and acts after it. */
const reading = vi.hoisted(() => ({
  path: undefined as string | undefined,
  read: undefined as (() => void) | undefined,
  release: Promise.resolve(),
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: (async (path: unknown, ...rest: unknown[]) => {
      const text = await (actual.readFile as (...args: unknown[]) => Promise<unknown>)(
        path,
        ...rest,
      );
      if (path === reading.path) {
        reading.path = undefined;
        reading.read?.();
        await reading.release;
      }
      return text;
    }) as typeof actual.readFile,
  };
});
/** Holds the next read of `path` once it has read: `read` once it has, and
 * its answer goes on at `release`. */
const holdRead = (path: string) => {
  const read = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  Object.assign(reading, { path, read: read.resolve, release: release.promise });
  return {
    read: Effect.promise(() => read.promise),
    release: Effect.sync(() => release.resolve()),
  };
};

it.effect(
  "a mode carried to another engine is the same access there, none stays none, and one it has no match for is kept for it to refuse",
  () =>
    Effect.sync(() => {
      expect(carriedMode("claude", "bypassPermissions", "codex")).toBe("agent-full-access");
      expect(carriedMode("claude", "auto", "codex")).toBe("agent");
      expect(carriedMode("claude", "default", "codex")).toBe("read-only");
      expect(carriedMode("claude", "plan", "codex")).toBe("plan");
      expect(carriedMode("codex", "agent-full-access", "claude")).toBe("bypassPermissions");
      expect(carriedMode("codex", "agent", "claude")).toBe("auto");
      expect(carriedMode("codex", "read-only", "claude")).toBe("default");
      expect(carriedMode("codex", "plan", "claude")).toBe("plan");
      expect(carriedMode("claude", undefined, "codex")).toBeUndefined();
      expect(carriedMode("claude", "acceptEdits", "codex")).toBe("acceptEdits");
    }),
);

it.effect(
  "changes to one session file asked at once all keep: none writes over one it didn't see",
  () =>
    Effect.gen(function* () {
      const files = conversationFiles(yield* Effect.promise(() => tempFolder("engine-switch")));
      yield* saveSession(files.session("claude"), {
        origin: { kind: "fresh" },
        choices: {},
        mode: "plan",
      });
      // Codex's file from an earlier visit, freer than the person now allows.
      yield* saveSession(files.session("codex"), {
        origin: { kind: "fresh" },
        choices: {},
        mode: "agent-full-access",
      });
      // As the usage-limit fallback saves its model while the person's switch
      // carries the mode, and another choice lands beside them.
      yield* Effect.all(
        [
          saveChoice(files, "codex", "model", "gpt-fallback"),
          saveChoice(files, "codex", "effort", "low"),
          carryMode(files, "claude", "codex"),
        ],
        { concurrency: "unbounded" },
      );
      expect(yield* loadSession(files.session("codex"))).toEqual({
        origin: { kind: "fresh" },
        choices: { model: "gpt-fallback", effort: "low" },
        mode: "plan",
      });
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a mode allows no more than another when it is the same, the read-only one, any under full access, or a lower step of how agents work; one Matter doesn't rank allows more than the rest",
  () =>
    Effect.sync(() => {
      expect(allowsNoMore("claude", "plan", "default")).toBe(true);
      expect(allowsNoMore("claude", "default", "auto")).toBe(true);
      expect(allowsNoMore("claude", "default", "acceptEdits")).toBe(false);
      expect(allowsNoMore("claude", "auto", "acceptEdits")).toBe(false);
      expect(allowsNoMore("claude", "acceptEdits", "bypassPermissions")).toBe(true);
      expect(allowsNoMore("claude", "acceptEdits", "acceptEdits")).toBe(true);
      expect(allowsNoMore("claude", "bypassPermissions", "plan")).toBe(false);
      expect(allowsNoMore("claude", "auto", "default")).toBe(false);
      expect(allowsNoMore("claude", "acceptEdits", "auto")).toBe(false);
      expect(allowsNoMore("codex", "agent", "read-only")).toBe(false);
      expect(allowsNoMore("pi", "own", "read-only")).toBe(false);
    }),
);

it.effect(
  "a conversation moved while it plans takes the mode it planned from along, the same access there",
  () =>
    Effect.gen(function* () {
      const files = conversationFiles(yield* Effect.promise(() => tempFolder("engine-switch")));
      yield* saveSession(files.session("claude"), {
        origin: { kind: "fresh" },
        choices: {},
        mode: "plan",
        beforePlan: "default",
      });
      yield* saveSession(files.session("codex"), {
        origin: { kind: "fresh" },
        choices: {},
        mode: "agent-full-access",
        beforePlan: "agent",
      });
      yield* carryMode(files, "claude", "codex");
      expect(yield* loadSession(files.session("codex"))).toEqual({
        origin: { kind: "fresh" },
        choices: {},
        mode: "plan",
        beforePlan: "read-only",
      });
    }).pipe(Effect.provide(wholeFiles)),
);

/** One of a quark's agents, made on Claude, on real sessions over scripted
 * engines, each session made as the agent process makes it: its session
 * file on that engine, and the agent's one journal. */
const quarkAgent = Effect.fn("TestSwitch.make")(function* (
  scripts: Partial<Record<"claude" | "codex", FakeEngineScript>> = {},
  fallback?: LimitFallback,
  madeAfter: Partial<Record<EngineId, Effect.Effect<void>>> = {},
  /** Held before the fallback is read, as the person's preferences load. */
  fallbackRead: Effect.Effect<void> = Effect.void,
) {
  // The test's own files: what the sessions write shares its lanes.
  const inHome = yield* inHomeFiles;
  const resets: ResetLimit[] = [];
  const logs: string[] = [];
  const news = yield* Queue.unbounded<void>();
  const home = yield* Effect.promise(() => tempFolder("engine-switch"));
  const folder = join(home, "work");
  yield* Effect.promise(() => mkdir(folder));
  const access: AgentAccess = "own";
  const engines = {
    claude: yield* scenarioEngine({
      modes: ["bypassPermissions", "auto", "acceptEdits", "default", "plan"],
      ...scripts.claude,
    }),
    codex: yield* scenarioEngine(
      { modes: ["agent-full-access", "agent", "read-only", "plan"], ...scripts.codex },
      "codex",
    ),
  };
  const sessions = yield* makeQuarkSessions({
    home,
    emitMs: 0,
    restMs: 60_000,
    // Every agent here names its engine.
    matterEngine: Effect.die(new Error("No agent here is made without an engine")),
    offered: () => Effect.succeed({ options: [] }),
    // No helpers here.
    answerHelper: () => Effect.void,
    opened: () => Effect.void,
    closing: () => Effect.void,
    limited: (_address, conversation, turn) =>
      afterLimit(conversation, turn, {
        fallback: () => Effect.as(fallbackRead, fallback),
        continueAt: (reset) => {
          resets.push(reset);
          Queue.offerUnsafe(news, undefined);
        },
        log: (text) => {
          logs.push(text);
          Queue.offerUnsafe(news, undefined);
        },
      }).pipe(Effect.provide(wholeFiles)),
    make: (_owner, _descriptor, _token, hooks, { engine, journal, files, scope }) =>
      Effect.gen(function* () {
        yield* madeAfter[engine] ?? Effect.void;
        const path = files.session(engine);
        return yield* makeEngineSession({
          engine,
          transcript: journal,
          attach: () => Effect.succeed([]),
          keepImages: () => Effect.succeed([]),
          changeSession: (change) => inHome(changeSession(path, change)),
          installed: () => true,
          startMode: () => startMode(engine, access),
          driver: engines[engine as "claude" | "codex"].driver,
          endpoint: { url: "http://127.0.0.1:1/mcp", token: "t" },
          cwd: folder,
          beforeTurn: () => hooks.beforeTurn(engine),
          changed: () => {
            hooks.changed();
            Queue.offerUnsafe(news, undefined);
          },
          entries: (entries) => {
            hooks.entries(entries);
            Queue.offerUnsafe(news, undefined);
          },
          log: () => {},
          reported: hooks.reported,
          kept: hooks.kept,
          ...(hooks.limited ? { limited: hooks.limited } : {}),
          identified: () => Effect.void,
          skills: () => Effect.succeed([]),
        }).pipe(importScope(scope));
      }),
    changed: () => {
      Queue.offerUnsafe(news, undefined);
    },
    reported: () => {},
    log: () => {},
  });
  const agent: QuarkAgentOwner = {
    installation: "inst-a",
    key: "builder",
    quark: { id: "projects", title: "Projects" },
  };
  yield* Effect.addFinalizer(() =>
    sessions.closeInstallation(agent.installation).pipe(Effect.orDie),
  );
  const descriptor = { name: "Builder", engine: "claude" as const, folder };
  yield* sessions.get(agent, descriptor, "t");
  const snapshot = () => sessions.snapshotOf(agent);
  const when = (
    matches: (current: Effect.Success<ReturnType<typeof snapshot>>) => boolean,
  ): Effect.Effect<void, unknown> =>
    Effect.gen(function* () {
      if (matches(yield* snapshot())) return;
      yield* Queue.take(news);
      yield* when(matches);
    });
  const act = (done: PersonAct) =>
    Effect.gen(function* () {
      const current = yield* snapshot();
      return yield* sessions.deliver(
        { kind: "quark", installation: agent.installation, key: agent.key, record: current.record },
        { kind: "act", act: done },
      );
    });
  return {
    sessions,
    agent,
    descriptor,
    engines,
    resets,
    logs,
    when,
    files: agentFiles(home, agent.installation, agent.key),
    snapshot,
    setMode: (mode: string) => act({ op: "set-mode", mode }),
    act,
    say: (id: string, text: string) => sessions.send(agent, { id, text, from: { kind: "person" } }),
    settled: () => when((s) => s.settled),
  };
});

/** What was said, by whom, and where the conversation moved, in order. */
const story = (entries: readonly Entry[]) =>
  entries.flatMap((entry) =>
    entry.kind === "user"
      ? [`person: ${entry.text}`]
      : entry.kind === "agent"
        ? [`${entry.engine}: ${entry.text}`]
        : entry.kind === "switch"
          ? [`${entry.from} → ${entry.to}`]
          : [],
  );

it.effect(
  "a quark's agent moves to another engine between turns: one journal, a line where it moved, and the new engine reads what it missed",
  () =>
    Effect.gen(function* () {
      const { sessions, agent, descriptor, engines, snapshot, say, settled } = yield* quarkAgent({
        codex: {
          prompt: (turn) =>
            Effect.gen(function* () {
              yield* turn.say("Lisbon.");
              return "completed" as const;
            }),
        },
      });
      yield* say("m1", "Plan a trip");
      yield* settled();
      // Moved away and back before Codex did anything: the conversation never moved.
      yield* sessions.switchEngine(agent, "codex");
      yield* sessions.switchEngine(agent, "claude");
      yield* sessions.switchEngine(agent, "codex");
      expect(publicSnapshot(yield* snapshot()).state.engine).toBe("codex");
      expect(story((yield* snapshot()).entries)).toEqual([
        "person: Plan a trip",
        "claude: echo: Plan a trip",
      ]);
      yield* say("m2", "Where to?");
      yield* settled();
      const [prompt] = engines.codex.record.prompts;
      expect(prompt).toContain("Plan a trip");
      expect(prompt).toContain("echo: Plan a trip");
      expect(prompt?.endsWith("Where to?")).toBe(true);
      // Opened again, it is on the engine it moved to, with every engine's work in its journal.
      yield* sessions.closeInstallation(agent.installation);
      const reopened = yield* sessions.get(agent, descriptor, "t");
      expect(reopened.view.engine).toBe("codex");
      // The list says so too, beside the engine it was made on.
      expect(
        (yield* sessions.list(agent.installation)).map(({ key, descriptor, engine }) => [
          key,
          descriptor.engine,
          engine,
        ]),
      ).toEqual([[agent.key, "claude", "codex"]]);
      expect(story(reopened.entries)).toEqual([
        "person: Plan a trip",
        "claude: echo: Plan a trip",
        "claude → codex",
        "person: Where to?",
        "codex: Lisbon.",
      ]);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a move connects the agent to its new engine with no message, so that engine's own switches show before its first turn there",
  () =>
    Effect.gen(function* () {
      const { sessions, agent, engines, when, say, settled } = yield* quarkAgent();
      yield* say("m1", "One");
      yield* settled();
      expect(engines.codex.record.starts).toEqual([]);
      yield* sessions.switchEngine(agent, "codex");
      yield* engines.codex.when(() => engines.codex.record.starts.length === 1);
      yield* when((s) => s.view.options.some((option) => option.id === "model"));
      expect(engines.codex.record.prompts).toEqual([]);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a move asked while a turn runs waits for the turn's end, and the next message goes on the new engine",
  () =>
    Effect.gen(function* () {
      const finishing = yield* gate;
      const { sessions, agent, engines, snapshot, when, say } = yield* quarkAgent({
        claude: {
          prompt: (turn) =>
            Effect.gen(function* () {
              yield* finishing.hold;
              yield* turn.say("Done.");
              return "completed" as const;
            }),
        },
      });
      yield* say("m1", "Long job");
      yield* when((s) => s.view.running);
      yield* sessions.switchEngine(agent, "codex");
      expect(publicSnapshot(yield* snapshot()).state).toMatchObject({
        engine: "claude",
        engineChoice: { state: "pending", value: "codex", when: "turn" },
      });
      yield* finishing.release;
      yield* when((s) => !s.view.running);
      yield* say("m2", "Next");
      yield* engines.codex.when(() => engines.codex.record.prompts.length === 1);
      expect(engines.codex.record.prompts[0]?.endsWith("Next")).toBe(true);
      expect(engines.claude.record.prompts).toEqual(["Long job"]);
      const state = publicSnapshot(yield* snapshot()).state;
      expect(state.engine).toBe("codex");
      expect(state.engineChoice).toBeUndefined();
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "coming back to an engine takes its session there up again, in the mode carried back, never a freer one it had",
  () =>
    Effect.gen(function* () {
      const { sessions, agent, engines, files, say, settled, setMode } = yield* quarkAgent();
      yield* say("m1", "One");
      yield* settled();
      yield* setMode("bypassPermissions");
      yield* sessions.switchEngine(agent, "codex");
      yield* say("m2", "Two");
      yield* settled();
      expect(engines.codex.record.starts[0]?.mode).toBe("agent-full-access");
      // The person narrows it on Codex, then moves it back.
      yield* setMode("plan");
      yield* sessions.switchEngine(agent, "claude");
      yield* say("m3", "Three");
      yield* settled();
      expect(engines.claude.record.starts.at(-1)).toMatchObject({
        resume: "fake-1",
        mode: "plan",
      });
      // A session file per engine, named for its engine, the one it was made on included.
      expect((yield* Effect.promise(() => readdir(files.folder))).sort()).toEqual([
        "agent.json",
        "engine.json",
        "session.claude.json",
        "session.codex.json",
        "transcript.jsonl",
      ]);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a mode the person narrows on the engine left while the next is being made is the one the next opens in",
  () =>
    Effect.gen(function* () {
      // Codex's make narrows Claude's mode before it returns, as the person
      // would while it is made: Claude still takes the switch.
      let narrow: Effect.Effect<void, unknown> = Effect.void;
      const { sessions, agent, files, say, settled, setMode } = yield* quarkAgent({}, undefined, {
        codex: Effect.suspend(() => narrow).pipe(Effect.orDie),
      });
      yield* say("m1", "One");
      yield* settled();
      yield* setMode("bypassPermissions");
      narrow = Effect.asVoid(setMode("plan"));
      yield* sessions.switchEngine(agent, "codex");
      expect((yield* loadSession(files.session("codex"))).mode).toBe("plan");
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a choice saved beside the session's own change of its file keeps, and so does that change",
  () =>
    Effect.gen(function* () {
      const { files, say, settled, setMode } = yield* quarkAgent();
      yield* say("m1", "One");
      yield* settled();
      // The session reads its file to save the mode, and the usage-limit
      // fallback's model is saved before the session writes.
      const held = holdRead(files.session("claude"));
      const moded = yield* setMode("plan").pipe(Effect.forkScoped({ startImmediately: true }));
      yield* held.read;
      const chosen = yield* saveChoice(files, "claude", "model", "fallback-model").pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* held.release;
      yield* Fiber.join(moded);
      yield* Fiber.join(chosen);
      expect(yield* loadSession(files.session("claude"))).toMatchObject({
        choices: { model: "fallback-model" },
        mode: "plan",
      });
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "the Plan switch puts a conversation in its engine's plan mode, and off, back in the mode it planned from",
  () =>
    Effect.gen(function* () {
      const { engines, snapshot, say, settled, setMode, act } = yield* quarkAgent();
      yield* say("m1", "One");
      yield* settled();
      yield* setMode("acceptEdits");
      yield* act({ op: "plan", on: true });
      expect(engines.claude.record.mode).toBe("plan");
      yield* act({ op: "plan", on: false });
      expect(engines.claude.record.mode).toBe("acceptEdits");
      // Off while it doesn't plan, its mode stays.
      yield* act({ op: "plan", on: false });
      expect((yield* snapshot()).view.mode?.current).toBe("acceptEdits");
      // Planning from a mode never chosen, it goes to how the person chose agents work.
      const fresh = yield* quarkAgent();
      yield* fresh.say("m1", "One");
      yield* fresh.settled();
      yield* fresh.act({ op: "plan", on: true });
      yield* fresh.act({ op: "plan", on: false });
      expect(fresh.engines.claude.record.mode).toBe("bypassPermissions");
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "a mode the new engine has no match for holds the agent for the person's pick, and nothing goes until then",
  () =>
    Effect.gen(function* () {
      const { sessions, agent, engines, snapshot, when, say, settled, setMode } =
        yield* quarkAgent();
      yield* say("m1", "One");
      yield* settled();
      yield* setMode("acceptEdits");
      yield* sessions.switchEngine(agent, "codex");
      yield* say("m2", "Two");
      yield* when((s) => s.view.connection.state === "needsChoice");
      expect((yield* snapshot()).view.connection).toEqual({
        state: "needsChoice",
        option: "mode",
        saved: "acceptEdits",
      });
      expect((yield* snapshot()).view.mode?.choice).toMatchObject({
        state: "failed",
        value: "acceptEdits",
        problem: { code: "MODE_REFUSED" },
      });
      expect(engines.codex.record.prompts).toEqual([]);
      yield* setMode("read-only");
      yield* engines.codex.when(() => engines.codex.record.prompts.length === 1);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("a move picked during a turn outlives a quit before it applies, its mode carried", () =>
  Effect.gen(function* () {
    const { sessions, agent, descriptor, files, when, say, setMode } = yield* quarkAgent({
      claude: { prompt: () => Effect.never },
    });
    yield* say("m1", "Long job");
    yield* when((s) => s.view.running);
    yield* setMode("default");
    yield* sessions.switchEngine(agent, "codex");
    yield* sessions.closeInstallation(agent.installation);
    const reopened = yield* sessions.get(agent, descriptor, "t");
    expect(reopened.view.engine).toBe("codex");
    expect((yield* loadSession(files.session("codex"))).mode).toBe("read-only");
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect.each(["the person's picker", "its quark"])(
  "a move with a model, by %s, saves that model for the engine it moves to, and on its own engine picks it",
  (by) =>
    Effect.gen(function* () {
      const { sessions, agent, files, snapshot, when } = yield* quarkAgent({ codex: gpt });
      // The window's request, or the quark's own through `QuarkAgent.switchEngine`.
      const move = (engine: "codex", model: string) =>
        by === "its quark"
          ? sessions.switchEngine(agent, engine, model)
          : Effect.gen(function* () {
              const { record } = yield* snapshot();
              return yield* sessions.deliver(
                { kind: "quark", installation: agent.installation, key: agent.key, record },
                { kind: "window", request: { op: "switch-engine", engine, model } },
              );
            });
      yield* move("codex", "gpt-b");
      yield* when((s) => s.view.engine === "codex");
      expect((yield* loadSession(files.session("codex"))).choices.model).toBe("gpt-b");
      // Once Codex shows its switches, as the picker draws them.
      yield* when((s) => s.view.options.some((option) => option.id === "model"));
      yield* move("codex", "gpt-a");
      expect((yield* loadSession(files.session("codex"))).choices.model).toBe("gpt-a");
    }).pipe(Effect.provide(wholeFiles)),
);

/** A turn the plan's usage limit stops, its engine having said when that limit resets. */
const RESET = 1_790_000_000_000;
const limitReached: NonNullable<FakeEngineScript["prompt"]> = () =>
  Effect.succeed({ outcome: "failed", cause: "usageLimit", resetsAt: RESET });
const gpt = { options: [{ id: "model", current: "gpt-a", values: ["gpt-a", "gpt-b"] }] };

it.effect(
  "the person's fallback takes over a conversation its plan's limit stopped: its engine and model, and Matter's word to go on",
  () =>
    Effect.gen(function* () {
      const { engines, files, snapshot, say, resets } = yield* quarkAgent(
        { claude: { prompt: limitReached }, codex: gpt },
        { engine: "codex", model: "gpt-b" },
      );
      yield* say("m1", "Plan a trip");
      yield* engines.codex.when(() => engines.codex.record.prompts.length === 1);
      expect((yield* snapshot()).view.engine).toBe("codex");
      expect((yield* loadSession(files.session("codex"))).choices.model).toBe("gpt-b");
      expect(engines.codex.record.prompts[0]).toContain("Go on where you left off");
      // Taken over, it doesn't continue at the reset as well.
      expect(resets).toEqual([]);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "with no fallback, or on it already, a conversation its plan's limit stopped continues at the reset its engine read",
  () =>
    Effect.gen(function* () {
      const waiting = yield* quarkAgent({ claude: { prompt: limitReached } });
      yield* waiting.say("m1", "Plan a trip");
      yield* waiting.settled();
      const ended = (yield* waiting.snapshot()).entries.findLast((entry) => entry.kind === "turn");
      yield* waiting.when(() => waiting.resets.length === 1);
      expect(waiting.resets).toEqual([{ at: RESET, turn: ended?.id, engine: "claude" }]);
      // Its fallback is where it already runs: nothing to take it over.
      const onIt = yield* quarkAgent(
        { claude: { prompt: limitReached } },
        { engine: "claude", model: "opus" },
      );
      yield* onIt.say("m1", "Plan a trip");
      yield* onIt.settled();
      yield* onIt.when(() => onIt.resets.length === 1);
      expect(story((yield* onIt.snapshot()).entries)).toEqual(["person: Plan a trip"]);
    }).pipe(Effect.provide(wholeFiles)),
);

/** A turn the plan's usage limit stops the first time, and one that ends after. */
const limitedOnce = (): FakeEngineScript["prompt"] => {
  let limited = false;
  return (turn) =>
    Effect.gen(function* () {
      if (limited) return "completed" as const;
      limited = true;
      return yield* limitReached(turn);
    });
};

it.effect(
  "a fallback acts only on the turn the limit ended: once the person moved the conversation while it was read, it does nothing",
  () =>
    Effect.gen(function* () {
      const reading = yield* gate;
      const { engines, files, sessions, agent, logs, resets, say, when, settled } =
        yield* quarkAgent(
          { claude: { prompt: limitedOnce() }, codex: gpt },
          { engine: "codex", model: "gpt-b" },
          {},
          reading.hold,
        );
      yield* say("m1", "Plan a trip");
      yield* reading.entered;
      // The person moves it to Codex themselves while the fallback is read.
      yield* sessions.switchEngine(agent, "codex");
      yield* when((s) => s.view.engine === "codex");
      yield* reading.release;
      yield* when(() => logs.some((line) => line.includes("before its fallback")));
      yield* settled();
      // The fallback never acted: the person's Codex and its model aren't its to change.
      expect(logs.filter((line) => line.startsWith("Its fallback"))).toEqual([]);
      expect((yield* loadSession(files.session("codex"))).choices.model).not.toBe("gpt-b");
      expect(engines.codex.record.prompts.join("\n")).not.toContain("Go on where you left off");
      expect(resets).toEqual([]);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "the person's message while the fallback's model is being set waits for it: Matter's word to go on goes first, then theirs",
  () =>
    Effect.gen(function* () {
      const model = yield* gate;
      const sameEngine = yield* quarkAgent(
        {
          claude: {
            prompt: limitedOnce(),
            setsOptionAfter: model.hold,
          },
        },
        { engine: "claude", model: "sonnet" },
      );
      yield* sameEngine.say("m1", "Plan a trip");
      yield* sameEngine.engines.claude.when(
        () => sameEngine.engines.claude.record.prompts.length === 1,
      );
      yield* model.entered;
      // Its message waits behind the model change, as the person's would.
      const said = yield* sameEngine
        .say("m2", "Never mind, new work")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* model.release;
      yield* Fiber.join(said);
      yield* sameEngine.engines.claude.when(
        () => sameEngine.engines.claude.record.prompts.length === 3,
      );
      yield* sameEngine.settled();
      const [, goOn, theirs] = sameEngine.engines.claude.record.prompts;
      expect(goOn).toContain("Go on where you left off");
      expect(theirs?.endsWith("Never mind, new work")).toBe(true);
      expect(story((yield* sameEngine.snapshot()).entries)).toEqual([
        "person: Plan a trip",
        "person: Never mind, new work",
      ]);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "the person's message while the conversation moves to the fallback's engine waits for it: Matter's word to go on goes first there, then theirs",
  () =>
    Effect.gen(function* () {
      const reaching = yield* gate;
      const otherEngine = yield* quarkAgent(
        { claude: { prompt: limitedOnce() }, codex: gpt },
        { engine: "codex", model: "gpt-b" },
        { codex: reaching.hold },
      );
      yield* otherEngine.say("m1", "Plan a trip");
      yield* otherEngine.engines.claude.when(
        () => otherEngine.engines.claude.record.prompts.length === 1,
      );
      yield* reaching.entered;
      const written = yield* otherEngine
        .say("m2", "Never mind, new work")
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* reaching.release;
      yield* Fiber.join(written);
      yield* otherEngine.when((s) => s.view.engine === "codex");
      yield* otherEngine.engines.codex.when(
        () => otherEngine.engines.codex.record.prompts.length === 2,
      );
      yield* otherEngine.settled();
      // The limited engine was sent only the turn its limit ended.
      expect(otherEngine.engines.claude.record.prompts).toHaveLength(1);
      const [goOn, theirs] = otherEngine.engines.codex.record.prompts;
      expect(goOn).toContain("Go on where you left off");
      expect(theirs?.endsWith("Never mind, new work")).toBe(true);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "once a conversation stopped by its plan's limit moves to another engine, continuing at that limit's reset is refused: it goes on there",
  () =>
    Effect.gen(function* () {
      const { sessions, agent, snapshot, when, say, settled, resets } = yield* quarkAgent({
        claude: { prompt: limitReached },
      });
      yield* say("m1", "Plan a trip");
      yield* settled();
      yield* when(() => resets.length === 1);
      const ended = (yield* snapshot()).entries.findLast((entry) => entry.kind === "turn");
      yield* sessions.switchEngine(agent, "codex");
      yield* when((s) => s.view.engine === "codex");
      expect(
        yield* Effect.flip(
          sessions.deliver(
            {
              kind: "quark",
              installation: agent.installation,
              key: agent.key,
              record: (yield* snapshot()).record,
            },
            { kind: "limit", turn: ended?.id ?? "" },
          ),
        ),
      ).toMatchObject({ code: "CONVERSATION_MOVED_ON" });
    }).pipe(Effect.provide(wholeFiles)),
);
