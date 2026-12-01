import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import { expect } from "vitest";
import type { EngineOption } from "../src/agent/drivers/engine.ts";
import type { Entry } from "../src/home/transcript.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

/** Claude's way: each model offers its own efforts, and Haiku none. */
const EFFORTS: Record<string, readonly string[]> = {
  opus: ["default", "low", "high", "max"],
  sonnet: ["default", "low", "high"],
  haiku: [],
};
const named = (value: string) => ({ value, name: value[0]?.toUpperCase() + value.slice(1) });
const optionsFor = (model: string, effort: string): EngineOption[] => [
  { id: "model", name: "Model", current: model, values: Object.keys(EFFORTS).map(named) },
  ...((EFFORTS[model] ?? []).length
    ? [{ id: "effort", name: "Effort", current: effort, values: (EFFORTS[model] ?? []).map(named) }]
    : []),
];
const modelHarness = (options: Parameters<typeof sessionHarness>[1] = {}) =>
  Effect.gen(function* () {
    const applied = yield* Queue.unbounded<readonly [string, string]>();
    const h = yield* sessionHarness(
      {
        session: () =>
          Effect.gen(function* () {
            // Each process starts on the engine's own model and effort.
            const state = yield* Ref.make({ model: "opus", effort: "default" });
            return {
              catalogue: Ref.get(state).pipe(
                Effect.map(({ model, effort }) => ({
                  mode: "bypassPermissions",
                  modes: [{ id: "bypassPermissions", name: "Full access" }],
                  options: optionsFor(model, effort),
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
      // The next connect runs on what was kept, with nothing waiting for a pick.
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

it.effect(
  "a model picked during a turn, applied before the next one, takes a choice it doesn't offer back to its default, and says so",
  () =>
    Effect.gen(function* () {
      // Codex takes no choice during a turn: both wait for the next one.
      const { h } = yield* modelHarness({ deps: { engine: "codex" } });
      yield* h.session.send({ text: "go" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* h.session.setOption("effort", "max");
      yield* h.session.setOption("model", "sonnet");
      yield* h.session.send({ text: "next" });
      yield* h.finish(c, p.turn);
      expect(textOf(yield* Queue.take(c.prompts))).toContain("next");
      expect(h.saved().choices).toEqual({ model: "sonnet" });
      expect(noteText(yield* h.whenEntry(isNote))).toBe(
        "Effort is back to its default: Sonnet doesn't offer Max.",
      );
      expect(
        (yield* h.session.view).options.find((option) => option.id === "effort")?.current,
      ).toBe("default");
    }),
);
