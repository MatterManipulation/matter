import { defineQuark, implement, State } from "@matter/sdk/backend";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Notes } from "./service.js";

/** What version 1 kept: each note as its text alone. */
const Version1 = Schema.Struct({ notes: Schema.Array(Schema.String) });
/** What version 2 kept: each note with when it was added. */
const Version2 = Schema.Struct({
  notes: Schema.Array(Schema.Struct({ text: Schema.String, at: Schema.NullOr(Schema.String) })),
});

/** Decoding that refuses a key the version didn't have: a throw leaves the
 * file as it was and stops the quark from starting. */
const STRICT = { onExcessProperty: "error" } as const;

/** Each step takes a file's data one version up. */
const toVersion2 = (data: unknown): typeof Version2.Type => ({
  notes: Schema.decodeUnknownSync(Version1)(data, STRICT).notes.map((text) => ({ text, at: null })),
});
const toVersion3 = (data: typeof Version2.Type) => ({
  notes: data.notes.map((note) => ({ ...note, pinned: false })),
});

export default defineQuark({
  services: [Notes],
  start: Effect.gen(function* () {
    // Version 2 added when a note was made, version 3 whether it is pinned.
    // A file from version 1 steps to 2, then to 3; one from 2 steps to 3.
    const notes = yield* State.stored(Notes.state, {
      file: "notes.json",
      initial: { notes: [] },
      version: 3,
      migrate: (data, from) =>
        toVersion3(
          from === 1 ? toVersion2(data) : Schema.decodeUnknownSync(Version2)(data, STRICT),
        ),
    });
    return [
      implement(Notes, {
        state: notes,
        notes: () => Effect.map(notes.get, (s) => s.notes),
        add: Effect.fn(function* ({ text }) {
          const note = {
            text: text.trim(),
            at: DateTime.formatIso(yield* DateTime.now),
            pinned: false,
          };
          yield* notes.change((draft) => {
            draft.notes.push(note);
          });
          return note;
        }),
      }),
    ];
  }),
});
