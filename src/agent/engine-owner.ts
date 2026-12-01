import * as Context from "effect/Context";
import type { QuarkAgentKey } from "./protocol.ts";

/** The conversation that owns a launch, carried into the driver's scoped fibers. */
export const EngineOwner = Context.Reference<QuarkAgentKey | undefined>("@matter/EngineOwner", {
  defaultValue: () => undefined,
});
