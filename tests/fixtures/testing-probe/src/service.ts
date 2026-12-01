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
  /** Dies, as a bug does. */
  broken: { tool: { title: "Break", description: "Dies, as a bug does." } },
  /** Dies of `cause`, as a bug does. */
  brokenWith: {
    input: { cause: Schema.String },
    tool: { title: "Break with", description: "Dies of `cause`, as a bug does." },
  },
  /** Starts work nobody waits for, which dies at once. */
  breakAway: {},
  /** Waits on work that dies, and so dies of it. */
  breakJoined: {},
  /** Waits until cancelled; its cleanup lets work it forked ask the person. */
  askOnCancel: {},
  /** Asks the person `title`, then answers "done". */
  ask: {
    input: { title: Schema.String },
    output: Schema.String,
    permission: "ask",
    tool: { title: "Ask the person", description: "Asks `title`; answers `done` on their yes." },
  },
});
