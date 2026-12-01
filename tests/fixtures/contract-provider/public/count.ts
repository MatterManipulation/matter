import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const count = publicInterface(
  { provider: "contract-provider", name: "count" },
  {
    v1: {
      read: { output: Schema.Int },
      add: { input: { by: Schema.Int }, output: Schema.Int },
    },
  },
);
