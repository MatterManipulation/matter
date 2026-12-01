import { randomUUID } from "node:crypto";
import { defineQuark, Gluons, implement, State } from "@matter/sdk/backend";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { Pinned } from "./gluons.js";
import { described, found } from "./notes.js";
import { Missing, notesService } from "./service.js";

export default defineQuark({
  services: [notesService, Pinned],
  start: Effect.gen(function* () {
    const notes = yield* State.stored(notesService.state, {
      file: "notes.json",
      initial: { notes: [] },
    });
    const lane = yield* Semaphore.make(1);
    const noteOf = (id: string) =>
      Effect.flatMap(notes.get, (s) => {
        const note = s.notes.find((n) => n.id === id);
        return note ? Effect.succeed(note) : Effect.fail(new Missing({ id }));
      });
    return [
      implement(notesService, {
        state: notes,
        note: ({ id }) => noteOf(id),
        add: Effect.fn(function* ({ title, text }) {
          const note = {
            id: randomUUID(),
            title,
            text: text ?? "",
            at: DateTime.formatIso(yield* DateTime.now),
          };
          yield* notes.change((draft) => {
            draft.notes.unshift(note);
          });
          yield* Gluons.changed("pinned-note", note.id);
          return note;
        }),
        edit: Effect.fn(function* ({ id, title, text }) {
          yield* noteOf(id);
          yield* notes.change((draft) => {
            const note = draft.notes.find((n) => n.id === id);
            if (!note) return;
            Object.assign(note, { title, text });
          });
          yield* Gluons.changed("pinned-note", id);
        }, lane.withPermit),
        remove: Effect.fn(function* ({ id }) {
          yield* noteOf(id);
          yield* notes.change((draft) => {
            draft.notes = draft.notes.filter((n) => n.id !== id);
          });
          yield* Gluons.changed("pinned-note", id);
        }, lane.withPermit),
      }),
      implement(Pinned, {
        find: ({ query, limit }) => Effect.map(notes.get, (s) => found(s.notes, query, limit)),
        describe: ({ id }) =>
          Effect.map(notes.get, (s) => {
            const note = s.notes.find((n) => n.id === id);
            return note ? described(note) : { gone: true as const };
          }),
      }),
    ];
  }),
});
