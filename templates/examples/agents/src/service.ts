import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
export const Desk = defineService("desk", {
  open: {},
  hand: {
    input: { task: Schema.NonEmptyString.check(Schema.isMaxCodePoints(10000)) },
    tool: {
      title: "Hand Desk a task",
      description: "Hands this quark's agent a task in its own folder. Answers once Desk has it.",
    },
  },
});
