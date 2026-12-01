import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { Note, titleSchema, views } from "../ui/views.js";

export { Note, TEXT_MAX } from "../ui/views.js";

export class Missing extends CodedError<Missing>()("NOTE_NOT_FOUND", {
  fields: { id: Schema.String },
  message: "This note was deleted.",
}) {}
export const notesService = defineService("notes", {
  state: Schema.Struct({ notes: Schema.Array(Note) }),
  add: {
    input: views.added.card.input.fields,
    output: Note,
    tool: {
      title: "Add a note",
      description: "Adds a note and shows it live under the call; answers `{id, title, text, at}`.",
      card: views.added,
    },
  },
  note: {
    input: { id: Schema.String },
    output: Note,
    errors: [Missing],
    tool: {
      title: "Read a note",
      description: "Reads one note by id as `{id, title, text, at}`.",
      read: true,
    },
  },
  edit: {
    input: { id: Schema.String, title: titleSchema, text: Note.fields.text },
    errors: [Missing],
  },
  remove: { input: { id: Schema.String }, errors: [Missing] },
});
