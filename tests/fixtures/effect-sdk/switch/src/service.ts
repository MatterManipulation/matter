import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Switch = defineService("switch", {
  state: Schema.Struct({ on: Schema.Boolean }),
  set: {
    input: { on: Schema.Boolean },
    tool: { title: "Set the switch", description: "Turns the switch on or off." },
  },
});
