import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import { expect } from "vitest";
import { ModeRefused } from "../src/agent/drivers/engine.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

it.effect("two switch changes made at once are both saved", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.open();
    yield* Effect.all([h.session.setOption("model", "sonnet"), h.session.setMode("default")], {
      concurrency: 2,
    });
    expect(h.saved()).toMatchObject({ mode: "default", choices: { model: "sonnet" } });
  }),
);

it.effect(
  "a mode or switch that cannot be saved fails on its switch without changing the engine",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();
      h.disk.refusingSession = true;
      expect(yield* Effect.flip(h.session.setMode("default"))).toMatchObject({
        code: "AGENT_CHOICE_NOT_SAVED",
      });
      expect(yield* Effect.flip(h.session.setOption("model", "sonnet"))).toMatchObject({
        code: "AGENT_CHOICE_NOT_SAVED",
      });
      const view = yield* h.session.view;
      expect(view.mode).toMatchObject({
        current: "bypassPermissions",
        choice: { state: "failed", value: "default", problem: { code: "AGENT_CHOICE_NOT_SAVED" } },
      });
      expect(view.options.find((option) => option.id === "model")?.choice).toMatchObject({
        state: "failed",
        value: "sonnet",
        problem: { code: "AGENT_CHOICE_NOT_SAVED" },
      });
      expect(h.saved().choices).toEqual({});
      expect(h.saved().mode).toBeUndefined();
      const choice = view.mode?.choice;
      expect(choice?.state === "failed" && choice.problem).toMatchObject({
        report: expect.stringContaining("ENOSPC"),
      });
      expect(choice?.state === "failed" && choice.problem.message).not.toContain("ENOSPC");
      expect(h.logs.some((line) => line.includes("ENOSPC"))).toBe(true);
      h.disk.refusingSession = false;
    }),
);

it.effect(
  "a saved choice the engine no longer offers waits for another before anything is sent",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { saved: { choices: { model: "haiku" } } });
      yield* h.session.open();
      expect((yield* h.session.view).connection).toEqual({
        state: "needsChoice",
        option: "model",
        saved: "haiku",
      });
      const choice = (yield* h.session.view).options.find(
        (option) => option.id === "model",
      )?.choice;
      expect(choice?.state === "failed" && choice.problem.message).toBe(
        "Claude doesn't offer this choice.",
      );
      const connection = yield* h.opened;
      yield* h.session.send({ text: "hi" });
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      expect((yield* h.session.view).queued.map((message) => message.text)).toEqual(["hi"]);
      yield* h.session.setOption("model", "sonnet");
      expect(h.saved().choices).toEqual({ model: "sonnet" });
      expect(textOf(yield* Queue.take(connection.prompts))).toBe("hi");
      expect((yield* h.session.view).options.find((option) => option.id === "model")?.current).toBe(
        "sonnet",
      );
    }),
);

it.effect("an invalid choice is refused before changing the engine or the saved mode", () =>
  Effect.gen(function* () {
    const long = "m".repeat(300);
    const h = yield* sessionHarness({
      catalogue: {
        mode: "bypassPermissions",
        modes: ["bypassPermissions", long].map((id) => ({ id, name: id })),
        options: [],
        commands: [],
        images: false,
      },
    });
    yield* h.session.open();
    expect(yield* Effect.flip(h.session.setMode(long))).toMatchObject({
      code: "AGENT_SESSION_INVALID",
    });
    expect(h.saved().mode).toBeUndefined();
    expect((yield* h.session.view).mode).toMatchObject({
      current: "bypassPermissions",
      choice: { state: "failed", value: long, problem: { code: "AGENT_SESSION_INVALID" } },
    });
  }),
);

it.effect("a switch the engine refuses keeps the requested value and exposes its failure", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({
      session: () => Effect.succeed({ setOption: () => Effect.void }),
    });
    yield* h.session.open();
    expect(yield* Effect.flip(h.session.setOption("model", "sonnet"))).toMatchObject({
      code: "AGENT_OPTION_REFUSED",
      detail: { report: expect.stringContaining("kept another value") },
    });
    expect(h.saved().choices).toEqual({ model: "sonnet" });
    const model = (yield* h.session.view).options.find((option) => option.id === "model");
    expect(model).toMatchObject({
      current: "opus",
      choice: { state: "failed", value: "sonnet", problem: { code: "AGENT_OPTION_REFUSED" } },
    });
    expect(model?.choice?.state === "failed" && model.choice.problem.message).not.toContain(
      "kept another value",
    );
  }),
);

it.effect(
  "a start mode the engine won't take waits for another, and nothing is sent meanwhile",
  () =>
    Effect.gen(function* () {
      const catalogue = {
        mode: "acceptEdits",
        modes: ["default", "auto", "acceptEdits"].map((id) => ({ id, name: id })),
        options: [],
        commands: [],
        images: false,
      };
      const h = yield* sessionHarness(
        {
          catalogue,
          session: () =>
            Effect.gen(function* () {
              const mode = yield* Ref.make("acceptEdits");
              return {
                catalogue: Ref.get(mode).pipe(Effect.map((mode) => ({ ...catalogue, mode }))),
                setMode: (value: string) =>
                  value === "auto"
                    ? Effect.fail(new ModeRefused({ message: "It went to acceptEdits instead" }))
                    : Ref.set(mode, value),
              };
            }),
        },
        { access: "decides" },
      );
      yield* h.session.open();
      expect((yield* h.session.view).connection).toEqual({
        state: "needsChoice",
        option: "mode",
        saved: "auto",
      });
      expect((yield* h.session.view).mode?.choice).toMatchObject({
        state: "failed",
        value: "auto",
        problem: { code: "MODE_REFUSED" },
      });
      yield* h.session.send({ text: "go" });
      const connection = yield* h.opened;
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      yield* h.session.setMode("default");
      yield* h.whenView((view) => view.connection.state === "ready");
      const next = yield* h.opened;
      expect(textOf(yield* Queue.take(next.prompts))).toBe("go");
    }),
);
