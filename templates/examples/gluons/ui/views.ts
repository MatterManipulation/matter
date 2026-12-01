import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

export const TEXT_MAX = 10000;
export const titleSchema = Schema.NonEmptyString.check(
  Schema.isMaxCodePoints(200),
  Schema.makeFilter((s) => !/\p{Cc}/u.test(s)),
);
export const Note = Schema.Struct({
  id: Schema.String,
  title: titleSchema,
  text: Schema.String.check(Schema.isMaxCodePoints(TEXT_MAX)),
  at: Schema.String,
});
export type Note = typeof Note.Type;

/** The window's places, and the gluon kind other quarks hold: `pinned-note`
 * draws one note wherever it is held, and opens it at its place, `note`. */
export const views = defineViews({
  added: {
    title: "Added note",
    card: {
      input: Schema.Struct({ title: titleSchema, text: Schema.optionalKey(Note.fields.text) }),
      result: Note,
    },
  },
  notes: { title: "Notes", params: Schema.Struct({}) },
  note: { title: "Note", params: Schema.Struct({ id: Schema.String }), parent: "notes" },
  "pinned-note": { title: "Note", gluon: { place: "note" } },
});
