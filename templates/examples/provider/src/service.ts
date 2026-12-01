import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const Count = defineService("count", { state: Schema.Struct({ count: Schema.Int }) });
