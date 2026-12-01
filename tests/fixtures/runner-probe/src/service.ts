import { defineService, personMessageSchema, questionAnswerSchema } from "@matter/sdk";
import * as Schema from "effect/Schema";

/** A day as a person writes it, by the probe's own check, whose words say
 * how to write one. */
const Day = Schema.String.check(
  Schema.makeFilter(
    (text: string) =>
      (/^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text))) ||
      "Use a date like 2026-11-12.",
  ),
);
export const CallIdentity = Schema.Struct({
  own: Schema.NullOr(Schema.String),
  caller: Schema.String,
  agent: Schema.NullOr(Schema.String),
  id: Schema.NullOr(Schema.String),
});
export const Probe = defineService("probe", {
  lastProject: Schema.Struct({ title: Schema.String }),
  createProject: {
    input: { title: Schema.String },
    output: Schema.String,
    tool: { title: "Create project", description: "Answers the project title.", read: true },
  },
  sendOwn: { input: { text: Schema.String } },
  answerQuestion: {
    input: { question: Schema.String, answers: questionAnswerSchema },
    tool: { title: "Answer the scribe", description: "Answers the scribe's open question." },
  },
  /** A day a person typed, as a window sends it. */
  dayOff: { input: { day: Day }, output: Schema.String },
  /** The IDs of the scribe's journal entries, in order. */
  scribeJournal: { output: Schema.Array(Schema.String) },
  // What the person wrote, held as state keeps it until its agent takes it.
  held: Schema.Struct({ message: Schema.NullOr(personMessageSchema) }),
  sendAsPerson: { input: { message: personMessageSchema } },
  countOnce: { input: { key: Schema.String } },
  delivery: Schema.Struct({ count: Schema.Finite }),
  deliver: { input: { addressed: Schema.Boolean, text: Schema.String } },
  tellAt: { input: { id: Schema.String, text: Schema.String } },
  forkAgent: { output: Schema.String },
  provenance: {
    output: CallIdentity,
    tool: {
      title: "Call identity",
      description: "Reads the host-stamped call identity.",
      read: true,
    },
  },
  openAgent: {
    input: {
      key: Schema.String,
      name: Schema.String,
      folder: Schema.String,
      instructions: Schema.optionalKey(Schema.String),
      engine: Schema.optionalKey(Schema.Literals(["claude", "codex"])),
      choices: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      access: Schema.optionalKey(Schema.Literal("read")),
      place: Schema.optionalKey(Schema.String),
    },
  },
  code: { output: Schema.String },
  pick: { output: Schema.String },
  decline: { tool: { title: "Ask to continue", description: "Asks the person to continue." } },
  page: { output: Schema.Unknown },
  event: Schema.Struct({ count: Schema.Finite }),
  identity: {
    output: Schema.String,
    tool: { title: "Caller", description: "Answers the caller's identity.", read: true },
  },
});
