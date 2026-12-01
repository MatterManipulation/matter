import { defineCommands, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Counter = defineService("counter", {
  value: Schema.Int,
  increment: {},
});
export const commands = defineCommands({
  focus: { title: "Focus the button", keys: ["Alt+F"] },
  increment: { title: "Add one", keys: ["Alt+I"], run: Counter.increment },
});
