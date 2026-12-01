import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const Provider = publicInterface(
  { provider: "one-card-provider", name: "counter" },
  {
    v1: { increment: { output: Schema.Finite, permission: "act" } },
  },
);
