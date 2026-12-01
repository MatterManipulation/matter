import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

/** Its own service beside its contract: whether its allowed action is on. */
export const Grants = defineService("grants", { counting: { output: Schema.Boolean } });
