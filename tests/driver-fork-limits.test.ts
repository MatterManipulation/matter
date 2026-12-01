import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { antigravityDriver } from "../src/agent/drivers/antigravity.ts";
import { claudeDriver } from "../src/agent/drivers/claude.ts";
import { codexDriver } from "../src/agent/drivers/codex.ts";
import { type EngineDriver, EngineLauncher } from "../src/agent/drivers/engine.ts";
import { makeOpenCodeDriver } from "../src/agent/drivers/opencode.ts";
import { piDriver } from "../src/agent/drivers/pi.ts";
import { unusedClaudeSdk } from "./fake-engine.ts";

// The table says where an engine forks before any driver is built, for the
// picker and a quark's fork check (`limits.fork`); every engine's driver has
// a fork, which Antigravity's refuses, as its `none` says.
it.effect("every engine's driver has a fork, as the engines table says", () =>
  Effect.gen(function* () {
    const env = {};
    const drivers: readonly EngineDriver[] = yield* Effect.all([
      claudeDriver({
        executable: "/claude",
        version: "2.1.319",
        env,
        identifying: yield* Semaphore.make(1),
        sdk: unusedClaudeSdk,
      }),
      codexDriver({ binary: "/codex", version: "0.167.0", env }),
      makeOpenCodeDriver({ binary: "/opencode", version: "2.2.6", env }),
      piDriver({ binary: "/pi", version: "1.5.0", env, sessions: "/sessions" }),
      antigravityDriver({
        binary: "/agy",
        env,
        temps: "/agy-temps",
        brain: "/agy-brain",
        limits: () => Effect.succeed(undefined),
      }),
    ]).pipe(
      // Building a driver starts nothing.
      Effect.provideService(EngineLauncher, {
        launch: () => Effect.die(new Error("No engine starts as its driver is built")),
      }),
    );
    expect(drivers.map((driver) => [driver.engine, driver.fork !== undefined])).toEqual([
      ["claude", true],
      ["codex", true],
      ["opencode", true],
      ["pi", true],
      ["antigravity", true],
    ]);
  }),
);
