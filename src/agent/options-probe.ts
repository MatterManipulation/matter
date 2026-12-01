import * as Effect from "effect/Effect";
import { HOST_LIMITS } from "../sdk/limits.ts";
import type { EngineDriver } from "./drivers/engine.ts";

/** A catalogue reading owns its temporary processes; interruption ends them
 * before returning. Its deadline is the read's alone: whatever the engine
 * needed first was readied before it. */
export const probeOptions = Effect.fn("EngineOptions.probe")(function* (
  driver: Pick<EngineDriver, "catalogue">,
  start: { folder: string; mode: string },
) {
  // This internal read sends no prompt.
  const catalogue = yield* driver.catalogue(start).pipe(Effect.timeout(HOST_LIMITS.agentOptionsMs));
  return {
    options: catalogue.options,
    mode: {
      current: catalogue.mode,
      values: catalogue.modes.map((mode) => ({
        value: mode.id,
        name: mode.name,
        ...(mode.description ? { description: mode.description } : {}),
      })),
    },
  };
});
