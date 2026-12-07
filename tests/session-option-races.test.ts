import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import { expect } from "vitest";
import type { EngineOption } from "../src/agent/drivers/engine.ts";
import { engineOptions } from "../src/agent/engine-options.ts";
import { ENGINES } from "../src/agent/engines.ts";
import { changeSession } from "../src/home/agent-sessions.ts";
import type { AdvertisedOptions } from "../src/home/engine-options.ts";
import type { Entry } from "../src/home/transcript.ts";
import { atHome, wholeFiles } from "./home.ts";
import { sessionHarness, textOf } from "./session-harness.ts";
import { gate } from "./session-port-helpers.ts";
import { catalogue } from "./session-scenarios.ts";
import { tempFolder } from "./temp-folder.ts";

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

for (const engine of ["claude", "codex"] as const)
  it.effect(`${engine} sessions supply the catalogue on connect and option updates`, () =>
    Effect.gen(function* () {
      const observed = yield* Queue.unbounded<AdvertisedOptions>();
      const home = yield* Effect.promise(() => tempFolder("session-catalogue"));
      const service = yield* engineOptions(home, engine, "1", {
        installed: () => true,
        program: () => ({ by: "person", version: "1", path: "/usr/local/bin/agent" }),
        needsSignIn: () => false,
        signedOut: Effect.void,
        ready: Effect.succeed(true),
        prepare: () => Effect.void,
        probe: () => Effect.die("A session supplies these options"),
        changed: () => {},
        log: () => {},
      });
      yield* service.load();
      let current = { ...catalogue, mode: ENGINES[engine].modes.own };
      const h = yield* sessionHarness(
        { session: () => Effect.succeed({ catalogue: Effect.sync(() => current) }) },
        {
          deps: {
            engine,
            advertised: (value) =>
              service
                .observe(value)
                .pipe(Effect.andThen(Queue.offer(observed, value)), Effect.asVoid),
          },
        },
      );
      yield* h.session.open();
      const c = yield* h.opened;
      yield* Queue.take(observed);
      expect((yield* service.read("listing")).options[0]?.current).toBe("opus");
      current = {
        ...current,
        options: [
          {
            id: "model",
            name: "Model",
            current: "sonnet",
            values: [{ value: "sonnet", name: "Sonnet" }],
          },
        ],
      };
      yield* c.emit({ kind: "catalogue" });
      yield* Queue.take(observed);
      expect((yield* service.read("listing")).options[0]?.current).toBe("sonnet");
      expect(yield* Queue.size(c.prompts)).toBe(0);
    }).pipe(Effect.provide(wholeFiles)),
  );

it.effect(
  "a session its engine hasn't started offers that engine's catalogue, starts nothing for it, and a pick there is what its first turn runs on",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        { deps: { catalogue: () => Effect.succeed({ options: catalogue.options }) } },
      );
      const resting = yield* h.whenView((view) => view.options.length > 0);
      expect(resting.options.map((option) => option.id)).toEqual(["model"]);
      expect(resting.connection.state).toBe("stopped");
      yield* h.session.setOption("model", "sonnet");
      expect(h.saved().choices).toEqual({ model: "sonnet" });
      yield* h.session.send({ text: "go" });
      yield* h.opened;
      const ready = yield* h.whenView(
        (view) =>
          view.connection.state === "ready" &&
          view.options.find((option) => option.id === "model")?.current === "sonnet",
      );
      expect(ready.options.find((option) => option.id === "model")?.choice).toBeUndefined();
    }),
);

it.effect(
  "before its first turn, a choice nobody picked shows the engine's own, not the last session's",
  () =>
    Effect.gen(function* () {
      const lastRan = {
        id: "model",
        name: "Model",
        current: "opus",
        values: [
          { value: "default", name: "Default" },
          { value: "opus", name: "Opus" },
        ],
      };
      const h = yield* sessionHarness(
        {},
        { deps: { catalogue: () => Effect.succeed({ options: [lastRan] }) } },
      );
      const resting = yield* h.whenView((view) => view.options.length > 0);
      expect(resting.options[0]?.current).toBe("default");
    }),
);

/** Claude's way: each model offers its own efforts, and Haiku none. */
const EFFORTS: Record<string, readonly string[]> = {
  opus: ["default", "low", "high", "max"],
  sonnet: ["default", "low", "high"],
  haiku: [],
};
const named = (value: string) => ({ value, name: value[0]?.toUpperCase() + value.slice(1) });
const optionsFor = (modelId: string, effortId: string): EngineOption[] => [
  { id: "model", name: "Model", current: modelId, values: Object.keys(EFFORTS).map(named) },
  ...((EFFORTS[modelId] ?? []).length
    ? [
        {
          id: "effort",
          name: "Effort",
          current: effortId,
          values: (EFFORTS[modelId] ?? []).map(named),
        },
      ]
    : []),
];
const modelHarness = (options: Parameters<typeof sessionHarness>[1] = {}) =>
  Effect.gen(function* () {
    const applied = yield* Queue.unbounded<readonly [string, string]>();
    const h = yield* sessionHarness(
      {
        session: () =>
          Effect.gen(function* () {
            const state = yield* Ref.make({ model: "opus", effort: "default" });
            return {
              catalogue: Ref.get(state).pipe(
                Effect.map(({ model: modelId, effort: effortId }) => ({
                  mode: "bypassPermissions",
                  modes: [{ id: "bypassPermissions", name: "Full access" }],
                  options: optionsFor(modelId, effortId),
                  commands: [],
                  images: true,
                })),
              ),
              setOption: ({ id, value }) =>
                Queue.offer(applied, [id, value]).pipe(
                  Effect.andThen(Ref.update(state, (now) => ({ ...now, [id]: value }))),
                ),
            };
          }),
      },
      options,
    );
    return { h, applied };
  });
const isNote = (entry: Entry) => entry.kind === "note" && entry.tone === "info";
const noteText = (entry: Entry) => (entry.kind === "note" ? entry.text : "");

it.effect(
  "a started conversation's model change takes a choice the new model doesn't offer back to its default, and says so",
  () =>
    Effect.gen(function* () {
      const { h } = yield* modelHarness();
      yield* h.session.open();
      yield* h.session.setOption("effort", "low");
      yield* h.session.setOption("model", "haiku");
      expect(h.saved().choices).toEqual({ model: "haiku" });
      expect((yield* h.session.view).connection.state).toBe("ready");
      expect(noteText(yield* h.whenEntry(isNote))).toBe(
        "Effort is back to its default: Haiku doesn't offer Low.",
      );
      const again = yield* modelHarness({ saved: h.saved() });
      yield* again.h.session.open();
      expect((yield* again.h.session.view).connection.state).toBe("ready");
    }),
);

it.effect(
  "a model that offers the option but not the value takes it to the engine's own value at once",
  () =>
    Effect.gen(function* () {
      const { h, applied } = yield* modelHarness();
      yield* h.session.open();
      yield* h.session.setOption("effort", "max");
      yield* h.session.setOption("model", "sonnet");
      expect((yield* h.session.view).connection.state).toBe("ready");
      expect(h.saved().choices).toEqual({ model: "sonnet" });
      expect(
        (yield* h.session.view).options.find((option) => option.id === "effort")?.current,
      ).toBe("default");
      expect(yield* Queue.takeAll(applied)).toEqual([
        ["effort", "max"],
        ["model", "sonnet"],
        ["effort", "default"],
      ]);
    }),
);

it.effect("a choice the new model offers stays as the person picked it", () =>
  Effect.gen(function* () {
    const { h } = yield* modelHarness();
    yield* h.session.open();
    yield* h.session.setOption("effort", "low");
    yield* h.session.setOption("model", "sonnet");
    expect(h.saved().choices).toEqual({ effort: "low", model: "sonnet" });
  }),
);

it.effect(
  "before its first turn, an effort then a model it doesn't offer: the turn runs on the model, the effort back to its default",
  () =>
    Effect.gen(function* () {
      const { h } = yield* modelHarness({
        deps: { catalogue: () => Effect.succeed({ options: optionsFor("opus", "default") }) },
      });
      yield* h.whenView((view) => view.options.length > 0);
      yield* h.session.setOption("effort", "low");
      yield* h.session.setOption("model", "haiku");
      yield* h.session.send({ text: "go" });
      const c = yield* h.opened;
      expect(textOf(yield* Queue.take(c.prompts))).toBe("go");
      expect((yield* h.session.view).connection.state).toBe("ready");
      expect(h.saved().choices).toEqual({ model: "haiku" });
      expect(noteText(yield* h.whenEntry(isNote))).toBe(
        "Effort is back to its default: Haiku doesn't offer Low.",
      );
    }),
);

it.effect(
  "a saved choice the engine stopped offering, with no model change, still waits for a pick",
  () =>
    Effect.gen(function* () {
      const { h } = yield* modelHarness({ saved: { choices: { effort: "xhigh" } } });
      yield* h.session.open();
      expect((yield* h.session.view).connection).toEqual({
        state: "needsChoice",
        option: "effort",
        saved: "xhigh",
      });
    }),
);
