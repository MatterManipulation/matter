import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

/** A note: what it says, when it was added (null for one kept before notes
 * said when), and whether it is pinned to the top. */
export const Note = Schema.Struct({
  text: Schema.String,
  at: Schema.NullOr(Schema.String),
  pinned: Schema.Boolean,
});
export type Note = typeof Note.Type;

export const Notes = defineService("notes", {
  state: Schema.Struct({ notes: Schema.Array(Note) }),
  notes: {
    output: Schema.Array(Note),
    tool: {
      title: "Read the notes",
      description: "Every note, oldest first, as `[{text, at, pinned}]`.",
      read: true,
    },
  },
  add: {
    input: { text: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxCodePoints(500)) },
    output: Note,
    tool: { title: "Add a note", description: "Adds `text` as the newest note, not pinned." },
  },
});
