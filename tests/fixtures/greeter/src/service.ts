import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

/** The most names the greeter keeps, newest first. */
export const GREETED_MOST = 20;

export const Greeter = defineService("greeter", {
  state: Schema.Struct({
    greeting: Schema.String,
    greeted: Schema.Array(Schema.String).check(Schema.isMaxLength(GREETED_MOST)),
  }),
  screenshot: {
    output: Schema.String,
    // Its picture is for the agent: the model gets it unchanged all the same.
    tool: {
      title: "Screenshot",
      description: "Returns an image.",
      read: true,
      picturesFor: "agent",
    },
  },
  unknownGluon: {
    tool: { title: "Unknown", description: "Attaches an invalid gluon.", read: true },
  },
  greet: {
    input: { name: Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(80)) },
    output: Schema.String,
    tool: {
      title: "Greet someone",
      description: "Greets someone by name and keeps them among the greeted. Answers the greeting.",
    },
  },
});
