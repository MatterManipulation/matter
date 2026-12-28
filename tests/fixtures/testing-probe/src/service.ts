import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Probe = defineService("probe", {
  title: { output: Schema.String },
  /** An environment variable of the quark's process, or null. */
  variable: {
    input: { name: Schema.String },
    output: Schema.NullOr(Schema.String),
    tool: { title: "Read a variable", description: "The process's `name`, or null.", read: true },
  },
  /** Dies of `cause`, as a bug does. */
  brokenWith: {
    input: { cause: Schema.String },
    tool: { title: "Break with", description: "Dies of `cause`, as a bug does." },
  },
  /** Starts work nobody waits for, which dies at once. */
  breakAway: {},
  /** Asks the person `title`, then answers "done". */
  ask: {
    input: { title: Schema.String },
    output: Schema.String,
    permission: "ask",
    tool: { title: "Ask the person", description: "Asks `title`; answers `done` on their yes." },
  },
});
