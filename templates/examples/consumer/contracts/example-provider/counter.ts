import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const counter = publicInterface(
  { provider: "example-provider", name: "counter" },
  { v1: { read: { output: Schema.Int }, add: { input: { by: Schema.Int }, output: Schema.Int } } },
);
