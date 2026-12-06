import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect, test } from "vitest";
import { engineSelection } from "../src/agent/engine-selection.ts";
import type { EngineId } from "../src/agent/engines.ts";
import { runtime } from "./engine-runtime.ts";
import { gate } from "./session-scenarios.ts";

function selection() {
  const state: {
    current: EngineId;
    saved?: EngineId;
    running: boolean;
    saving?: Promise<void>;
    refuse: boolean;
    started: EngineId[];
    released: number;
  } = {
    current: "claude",
    running: true,
    refuse: false,
    started: [],
    released: 0,
  };
  const service = engineSelection({
    current: () => Effect.sync(() => state.current),
    running: () => Effect.sync(() => state.running),
    save: (engine) =>
      Effect.tryPromise({
        try: async () => {
          await state.saving;
          state.saved = engine;
        },
        catch: (error) => error,
      }),
    apply: (engine) =>
      Effect.try({
        try: () => {
          if (state.refuse) throw new Error("Disk unavailable");
          state.current = engine;
          state.started.push(engine);
        },
        catch: (error) => error,
      }),
    changed: () => {},
    released: () =>
      Effect.sync(() => {
        state.released += 1;
      }),
  });
  const choices = {
    get choice() {
      return service.choice;
    },
    choose: (engine: EngineId) => runtime.runPromise(service.choose(engine)),
    beforeTurn: (engine: EngineId) => runtime.runPromise(service.beforeTurn(engine)),
    close: () => runtime.runPromise(service.close()),
  };
  return { state, choices };
}

test("an engine picked during work is kept and takes over before the next turn", async () => {
  const { state, choices } = selection();
  await choices.choose("codex");
  expect(state.saved).toBe("codex");
  expect(state.current).toBe("claude");
  expect(choices.choice).toEqual({ state: "pending", value: "codex", when: "turn" });
  state.running = false;
  expect(await choices.beforeTurn("claude")).toBe(false);
  expect(state.current).toBe("codex");
  expect(await choices.beforeTurn("codex")).toBe(true);
  expect(choices.choice).toBeUndefined();
});

test("a pending write holds the next turn and the latest engine choice wins", async () => {
  const { state, choices } = selection();
  let written = () => {};
  state.saving = new Promise<void>((resolve) => {
    written = resolve;
  });
  state.running = false;
  const first = choices.choose("codex");
  const second = choices.choose("claude");
  let advanced = false;
  const next = choices.beforeTurn("claude").then((allowed) => {
    advanced = true;
    return allowed;
  });
  await Promise.resolve();
  expect(advanced).toBe(false);
  expect(state.current).toBe("claude");
  written();
  await Promise.all([first, second]);
  expect(await next).toBe(true);
  expect(state.saved).toBe("claude");
  expect(state.current).toBe("claude");
  expect(state.started).toEqual([]);
});

test("a failed switch stays selected and holds further work until another choice", async () => {
  const { state, choices } = selection();
  state.running = false;
  state.refuse = true;
  await expect(choices.choose("codex")).rejects.toThrow();
  expect(state.saved).toBe("codex");
  expect(choices.choice).toMatchObject({
    state: "failed",
    value: "codex",
    problem: { code: "AGENT_ENGINE_REFUSED" },
  });
  expect(await choices.beforeTurn("claude")).toBe(false);
  expect(state.current).toBe("claude");
  await choices.choose("claude");
  expect(choices.choice).toBeUndefined();
  // What the failed switch held goes now, not at the next thing that happens.
  expect(state.released).toBe(1);
  expect(await choices.beforeTurn("claude")).toBe(true);
});

test("closing keeps a write already underway without starting the chosen engine", async () => {
  const { state, choices } = selection();
  let written = () => {};
  state.saving = new Promise<void>((resolve) => {
    written = resolve;
  });
  const choosing = choices.choose("codex");
  state.running = false;
  const closed = choices.close();
  written();
  await Promise.all([choosing, closed]);
  expect(state.saved).toBe("codex");
  expect(state.current).toBe("claude");
  expect(await choices.beforeTurn("claude")).toBe(false);
});

test("an engine choice that cannot be saved never starts it and stays visibly refused", async () => {
  const { state, choices } = selection();
  state.running = false;
  state.saving = Promise.reject(new Error("Read-only disk"));
  await expect(choices.choose("codex")).rejects.toMatchObject({ code: "AGENT_ENGINE_NOT_SAVED" });
  expect(state.saved).toBeUndefined();
  expect(state.started).toEqual([]);
  expect(choices.choice).toMatchObject({
    value: "codex",
    state: "failed",
    problem: { code: "AGENT_ENGINE_NOT_SAVED", report: "Read-only disk" },
  });
  // What the disk said is for agents; the choice says it didn't hold.
  const choice = choices.choice;
  expect(choice?.state === "failed" && choice.problem.message).not.toContain("Read-only");
  expect(await choices.beforeTurn("claude")).toBe(false);
});

test("each pick says where it went: on the engine now, held for the running turn, or replaced by a later pick before it took effect", async () => {
  const { state, choices } = selection();
  // A turn runs: the move waits for its end.
  expect(await choices.choose("codex")).toBe("queued");
  state.running = false;
  expect(await choices.choose("opencode")).toBe("applied");
  expect(state.current).toBe("opencode");
  // Already on it.
  expect(await choices.choose("opencode")).toBe("applied");
  // A second pick while the first is still being saved replaces it.
  let written = () => {};
  state.saving = new Promise<void>((resolve) => {
    written = resolve;
  });
  const first = choices.choose("claude");
  const second = choices.choose("pi");
  written();
  expect(await first).toBe("superseded");
  expect(await second).toBe("applied");
  expect(state.current).toBe("pi");
});

it.effect("closing a session interrupts its wait for an engine selection still being saved", () =>
  Effect.gen(function* () {
    const saving = yield* gate;
    const service = engineSelection({
      current: () => Effect.succeed("claude"),
      running: () => Effect.succeed(false),
      save: () => saving.hold,
      apply: () => Effect.void,
      changed: () => {},
    });
    const choosing = yield* service.choose("codex").pipe(Effect.forkScoped);
    yield* saving.entered;
    const draining = yield* Effect.forkScoped(service.beforeTurn("claude"), {
      startImmediately: true,
    });
    yield* Fiber.interrupt(draining);
    expect(service.choice).toEqual({ state: "applying", value: "codex" });
    yield* saving.release;
    yield* Fiber.join(choosing);
    expect(service.choice).toBeUndefined();
  }),
);
