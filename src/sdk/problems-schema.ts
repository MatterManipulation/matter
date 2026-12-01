import * as Schema from "effect/Schema";

import { stripObject } from "./build/strip-object.ts";

/** A failure: what happened and the person's next step, which they read,
 * and for agents alone its code, their own next step (`agentGuidance`) and
 * the tools' output behind it (`report`: npm's, the type check's, a
 * schema's), which no screen shows. */
export const problemSchema = stripObject(
  Schema.Struct({
    code: Schema.optional(Schema.String),
    message: Schema.String,
    guidance: Schema.optional(Schema.String),
    agentGuidance: Schema.optional(Schema.String),
    report: Schema.optional(Schema.String),
  }),
);

/** An expected failure as one part of Matter answers another, and as agents
 * read it: the one shape main, the shell and Matter's tools share. */
export const codedFailureSchema = stripObject(
  Schema.Struct({
    ok: Schema.Literal(false),
    code: Schema.String,
    message: Schema.String,
    guidance: Schema.optional(Schema.String),
    /** The person's own words when they declined, for the agent to follow. */
    userNote: Schema.optional(Schema.String),
    report: Schema.optional(Schema.String),
  }),
);
