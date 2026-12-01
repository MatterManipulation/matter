import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Total = defineService("total", { read: { output: Schema.Int } });
