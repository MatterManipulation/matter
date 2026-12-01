import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Counter = publicInterface(
  { provider: "example-provider", name: "counter" },
  { v1: { read: { output: Schema.Int }, add: { input: { by: Schema.Int }, output: Schema.Int } } },
);
