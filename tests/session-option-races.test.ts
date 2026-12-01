import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import { CHOICE_MS } from "../src/agent/engine-session.ts";
import { changeSession } from "../src/home/agent-sessions.ts";
import { atHome } from "./home.ts";
import { sessionHarness, textOf } from "./session-harness.ts";
import { gate } from "./session-port-helpers.ts";

const values = (...items: string[]) => items.map((value) => ({ value, name: value }));
const model = { id: "model", name: "Model", current: "opus", values: values("opus", "sonnet") };
const effort = { id: "effort", name: "Effort", current: "high", values: values("low", "high") };
const optionsHarness = (options: Parameters<typeof sessionHarness>[1] = {}, alsoSets = false) =>
  Effect.gen(function* () {
    const state = yield* Ref.make([model, effort]);
    const applied = yield* Queue.unbounded<readonly [string, string]>();
    const h = yield* sessionHarness(
      {
        session: () =>
          Effect.gen(function* () {
            // Each process starts from its engine defaults, then receives saved choices.
            yield* Ref.set(state, [model, effort]);
            return {
              catalogue: Ref.get(state).pipe(
                Effect.map((options) => ({
                  mode: "bypassPermissions",
                  modes: [{ id: "bypassPermissions", name: "Full access" }],
                  options,
                  commands: [],
                  images: true,
                })),
              ),
              setOption: (option) =>
                Effect.gen(function* () {
                  yield* Queue.offer(applied, [option.id, option.value]);
                  yield* Ref.update(state, (list) =>
                    list.map((o) => ({
                      ...o,
                      current:
                        o.id === option.id
                          ? option.value
                          : alsoSets && option.id === "model" && o.id === "effort"
                            ? "low"
                            : o.current,
                    })),
                  );
                }),
            };
          }),
      },
      options,
    );
    return {
      h,
      applied,
      change: (c: import("./fake-engine.ts").FakeConnection, options: (typeof model)[]) =>
        Ref.set(state, options).pipe(Effect.andThen(c.emit({ kind: "catalogue" }))),
    };
  });

it.effect(
  "a choice the engine never answers ends its connection, so the choice fails and nothing waits on it",
  () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            setOption: () => Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never)),
          }),
      });
      yield* h.session.open();
      const c = yield* h.opened;
      const setting = yield* Effect.forkScoped(
        Effect.result(h.session.setOption("model", "sonnet")),
      );
      yield* Deferred.await(asked);
      yield* TestClock.adjust(CHOICE_MS);
      expect((yield* Fiber.join(setting))._tag).toBe("Failure");
      expect(yield* Deferred.isDone(c.released)).toBe(true);
      expect((yield* h.session.view).options[0]?.choice).toMatchObject({
        state: "failed",
        value: "sonnet",
      });
    }),
);

it.effect(
  "a saved choice the engine stops offering as it changes its options waits for a new one",
  () =>
    Effect.gen(function* () {
      const x = yield* optionsHarness({ saved: { choices: { effort: "high" } } });
      yield* x.h.session.open();
      const c = yield* x.h.opened;
      yield* x.change(c, [model, { ...effort, current: "low", values: values("low", "medium") }]);
      yield* x.h.whenView((v) => v.connection.state === "needsChoice");
      expect(
        (yield* x.h.session.view).options.find((o) => o.id === "effort")?.choice,
      ).toMatchObject({
        state: "failed",
        value: "high",
        problem: { code: "AGENT_OPTION_UNAVAILABLE" },
      });
      yield* x.change(c, [model, { ...effort, current: "low", values: values("default", "low") }]);
      yield* x.h.whenSaved(
        (f) =>
          f.advertised?.options
            .find((o) => o.id === "effort")
            ?.values.some((v) => v.value === "default") === true,
      );
      yield* x.h.session.setOption("effort", "default");
      expect(yield* Queue.take(x.applied)).toEqual(["effort", "default"]);
    }),
);

it.effect(
  "an option the engine moves itself is saved where it is, so a reconnect doesn't bring the old value back",
  () =>
    Effect.gen(function* () {
      const x = yield* optionsHarness({ saved: { choices: { effort: "high" } } });
      yield* x.h.session.open();
      const c = yield* x.h.opened;
      yield* x.change(c, [model, { ...effort, current: "low" }]);
      yield* x.h.whenSaved((f) => f.choices.effort === "low");
      yield* x.h.session.reconnect();
      expect(yield* Queue.take(x.applied)).toEqual(["effort", "low"]);
      expect((yield* x.h.session.view).options.find((o) => o.id === "effort")?.current).toBe("low");
    }),
);

it.effect(
  "an engine update while a choice saves does not replace the person's pending choice",
  () =>
    Effect.gen(function* () {
      const x = yield* optionsHarness({ saved: { choices: { effort: "high" } } });
      yield* x.h.session.open();
      const c = yield* x.h.opened;
      const writing = yield* gate;
      x.h.disk.beforeSession = writing.hold;
      const setting = yield* Effect.forkScoped(x.h.session.setOption("effort", "low"));
      yield* writing.entered;
      yield* x.change(c, [model, effort]);
      x.h.disk.beforeSession = undefined;
      yield* writing.release;
      yield* Fiber.join(setting);
      yield* x.h.whenSaved((f) => f.choices.effort === "low");
    }),
);

it.effect("a close waits for the choice still being saved", () =>
  Effect.gen(function* () {
    const x = yield* optionsHarness({ saved: { choices: { effort: "high" } } });
    yield* x.h.session.open();
    const writing = yield* gate;
    x.h.disk.beforeSession = writing.hold;
    const setting = yield* Effect.forkScoped(Effect.result(x.h.session.setOption("effort", "low")));
    yield* writing.entered;
    const closing = yield* Effect.forkScoped(x.h.session.close("Test ended"), {
      startImmediately: true,
    });
    expect(closing.pollUnsafe()).toBeUndefined();
    x.h.disk.beforeSession = undefined;
    yield* writing.release;
    yield* Fiber.join(closing);
    yield* Fiber.join(setting);
    expect(x.h.saved().choices).toEqual({ effort: "low" });
  }),
);

it.effect(
  "switches an engine advertises as its agent closes are written before it has closed, never after",
  () =>
    Effect.gen(function* () {
      const writing = yield* gate;
      let held = false;
      const x = yield* optionsHarness({
        deps: { advertised: () => (held ? Effect.promise(writing.hold) : Effect.void) },
      });
      yield* x.h.session.open();
      const c = yield* x.h.opened;
      const before = x.h.saved().advertised;
      held = true;
      yield* x.change(c, [{ ...model, current: "sonnet" }]);
      yield* writing.entered;
      const closing = yield* Effect.forkScoped(x.h.session.close("Test ended"), {
        startImmediately: true,
      });
      yield* writing.release;
      yield* Fiber.join(closing);
      expect(x.h.saved().advertised).not.toEqual(before);
      const closed = x.h.saved().advertised;
      expect(yield* Deferred.isDone(c.released)).toBe(true);
      expect(x.h.saved().advertised).toEqual(closed);
    }),
);

it.effect("an option the engine moves as another is set is saved where it is too", () =>
  Effect.gen(function* () {
    const x = yield* optionsHarness({ saved: { choices: { effort: "high" } } }, true);
    yield* x.h.session.open();
    yield* x.h.session.setOption("model", "sonnet");
    expect(x.h.saved().choices).toEqual({ model: "sonnet", effort: "low" });
  }),
);

it.effect(
  "a saved choice the engine last showed is its value, not a change waiting for the next connection",
  () =>
    Effect.gen(function* () {
      for (const [current, waits] of [
        ["sonnet", false],
        ["opus", true],
      ] as const) {
        const h = yield* sessionHarness(
          {},
          {
            saved: {
              choices: { model: "sonnet" },
              advertised: { options: [{ ...model, current }] },
            },
          },
        );
        expect(
          (yield* h.session.view).options.find((o) => o.id === "model")?.choice !== undefined,
        ).toBe(waits);
      }
    }),
);

it.effect(
  "resting choices and advertised switches survive a new session owner and apply on connect",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness();
      yield* first.session.open();
      const c = yield* first.opened;
      yield* first.session.rest();
      yield* first.session.setOption("model", "sonnet");
      yield* first.session.setMode("default");
      expect(yield* Deferred.isDone(c.released)).toBe(true);
      const second = yield* sessionHarness({}, { saved: first.saved() });
      expect(
        (yield* second.session.view).options.find((o) => o.id === "model")?.choice,
      ).toMatchObject({ state: "pending", when: "connection", value: "sonnet" });
      expect((yield* second.session.view).mode?.choice).toMatchObject({
        state: "pending",
        value: "default",
      });
      expect(yield* Queue.size(second.engine.opened)).toBe(0);
      yield* second.session.open();
      expect((yield* second.session.view).mode?.current).toBe("default");
      expect((yield* second.session.view).options.find((o) => o.id === "model")).toMatchObject({
        current: "sonnet",
      });
      expect(
        (yield* second.session.view).options.find((o) => o.id === "model")?.choice,
      ).toBeUndefined();
    }),
);

it.effect("a malformed saved advertisement is visible at rest and leaves its file unchanged", () =>
  Effect.gen(function* () {
    const folder = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "g9b-advertisement-"))),
      (folder) => Effect.promise(() => rm(folder, { recursive: true, force: true })),
    );
    const file = join(folder, "session.json");
    const text = JSON.stringify({ choices: {}, advertised: { options: "broken" } });
    yield* Effect.promise(() => writeFile(file, text));
    const x = yield* sessionHarness(
      {},
      { deps: { changeSession: (change) => atHome(folder, changeSession(file, change)) } },
    );
    expect(yield* Effect.promise(() => readFile(file, "utf8"))).toBe(text);
    expect((yield* x.session.view).connection).toMatchObject({
      state: "failed",
      problem: { code: "HOME_FILE_UNREADABLE" },
    });
    expect(yield* Queue.size(x.engine.opened)).toBe(0);
  }),
);

it.effect("Codex choices made during a turn are saved and applied before its next prompt", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { deps: { engine: "codex" } });
    yield* h.session.send({ text: "first" });
    const c = yield* h.opened;
    const p = yield* Queue.take(c.prompts);
    yield* h.session.setOption("model", "sonnet");
    yield* h.session.setMode("default");
    expect(h.saved()).toMatchObject({ choices: { model: "sonnet" }, mode: "default" });
    expect((yield* h.session.view).options.find((o) => o.id === "model")).toMatchObject({
      current: "opus",
      choice: { state: "pending", when: "turn", value: "sonnet" },
    });
    expect((yield* h.session.view).mode?.current).toBe("agent-full-access");
    yield* h.finish(c, p.turn);
    yield* h.session.send({ text: "second" });
    expect(textOf(yield* Queue.take(c.prompts))).toBe("second");
    expect((yield* h.session.view).options.find((o) => o.id === "model")?.current).toBe("sonnet");
    expect((yield* h.session.view).mode?.current).toBe("default");
  }),
);

it.effect("Claude applies choices through its running query without ending the turn", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.send({ text: "work" });
    const c = yield* h.opened;
    yield* Queue.take(c.prompts);
    yield* h.session.setOption("model", "sonnet");
    yield* h.session.setMode("default");
    expect((yield* h.session.view).running).toBe(true);
    expect(h.of("turn")).toEqual([]);
    expect((yield* h.session.view).options.find((o) => o.id === "model")?.current).toBe("sonnet");
    expect((yield* h.session.view).mode?.current).toBe("default");
    expect(h.saved()).toMatchObject({ choices: { model: "sonnet" }, mode: "default" });
    yield* h.session.stop();
  }),
);

it.effect(
  "a deferred choice refused at turn end holds the queue until the person picks again",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        { session: () => Effect.succeed({ setOption: () => Effect.void }) },
        { deps: { engine: "codex" } },
      );
      yield* h.session.send({ text: "first" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* h.session.setOption("model", "sonnet");
      yield* h.session.send({ text: "second" });
      yield* h.finish(c, p.turn);
      yield* h.whenView((v) => v.connection.state === "needsChoice");
      expect(yield* Queue.size(c.prompts)).toBe(0);
      expect((yield* h.session.view).options.find((o) => o.id === "model")?.choice).toMatchObject({
        state: "failed",
        value: "sonnet",
        problem: { code: "AGENT_OPTION_REFUSED" },
      });
      yield* h.session.setOption("model", "opus");
      expect(textOf(yield* Queue.take(c.prompts))).toBe("second");
    }),
);

it.effect(
  "a saved choice refused on reconnect remains selected with a coded failure on that switch",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness();
      yield* first.session.open();
      yield* first.session.rest();
      yield* first.session.setOption("model", "sonnet");
      const second = yield* sessionHarness(
        { session: () => Effect.succeed({ setOption: () => Effect.void }) },
        { saved: first.saved() },
      );
      yield* second.session.open();
      expect(
        (yield* second.session.view).options.find((o) => o.id === "model")?.choice,
      ).toMatchObject({
        state: "failed",
        value: "sonnet",
        problem: { code: "AGENT_OPTION_REFUSED" },
      });
      expect(second.saved().choices).toEqual({ model: "sonnet" });
      expect((yield* second.session.view).connection.state).toBe("needsChoice");
    }),
);
