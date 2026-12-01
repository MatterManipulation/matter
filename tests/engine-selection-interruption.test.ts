import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect } from "vitest";
import { engineSelection } from "../src/agent/engine-selection.ts";
import { gate } from "./session-scenarios.ts";

it.effect("closing a session interrupts its wait for an engine selection still being saved", () =>
  Effect.gen(function* () {
    const saving = yield* gate;
    const selection = engineSelection({
      current: () => Effect.succeed("claude"),
      running: () => Effect.succeed(false),
      save: () => saving.hold,
      apply: () => Effect.void,
      changed: () => {},
    });
    const choosing = yield* selection.choose("codex").pipe(Effect.forkScoped);
    yield* saving.entered;
    const draining = yield* Effect.forkScoped(selection.beforeTurn("claude"), {
      startImmediately: true,
    });
    yield* Fiber.interrupt(draining);
    expect(selection.choice).toEqual({ state: "applying", value: "codex" });
    yield* saving.release;
    yield* Fiber.join(choosing);
    expect(selection.choice).toBeUndefined();
  }),
);
