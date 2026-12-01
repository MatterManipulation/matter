import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const terminalsService = defineService("terminals", {
  state: Schema.Struct({ printed: Schema.String }),
  open: {
    output: Schema.Int,
    tool: { title: "Open terminal", description: "Starts and shows a shell." },
  },
  write: { input: { data: Schema.String } },
  which: {
    output: Schema.String,
    tool: { title: "Call ID", description: "Names this call.", read: true },
  },
});
