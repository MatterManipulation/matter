import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const Tally = defineService("tally", {
  total: {
    output: Schema.Int,
    tool: { title: "Read the total", description: "Counter's count now, as a number.", read: true },
  },
});
