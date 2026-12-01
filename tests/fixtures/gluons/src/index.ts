import { defineQuark, Gluons, implement, State } from "@matter/sdk/backend";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { notesService as Notes } from "./service.js";

const KIND = "pinned-note";
const Pinned = Gluons.of(KIND);
export default defineQuark({
  services: [Notes, Pinned],
  start: Effect.gen(function* () {
    const notes = new Map<string, { title: string; unreachable?: boolean }>();
    const state = yield* State.memory(Notes.state, { finds: [] });
    const release = yield* Deferred.make<void>();
    let next = 0;
    const changed = (id: string) => Gluons.changed(KIND, id);
    return [
      implement(Notes, {
        state,
        add: ({ title }) =>
          Effect.sync(() => {
            const id = `n${++next}`;
            notes.set(id, { title });
            return { id };
          }),
        rename: ({ id, title }) =>
          Effect.sync(() => notes.set(id, { title })).pipe(Effect.andThen(changed(id))),
        touch: ({ id }) => changed(id),
        unreachable: ({ id }) =>
          Effect.sync(() => {
            const note = notes.get(id);
            if (note) note.unreachable = true;
          }).pipe(Effect.andThen(changed(id))),
        remove: ({ id }) => Effect.sync(() => notes.delete(id)).pipe(Effect.andThen(changed(id))),
        renameAll: ({ suffix }) =>
          Effect.sync(() => {
            for (const note of notes.values()) note.title += suffix;
          }).pipe(Effect.andThen(Gluons.changed(KIND))),
        finds: () => Effect.map(state.get, (s) => s.finds),
        release: () => Deferred.succeed(release, undefined).pipe(Effect.asVoid),
      }),
      implement(Pinned, {
        find: Effect.fn(function* ({ query, limit }) {
          yield* state.change((draft) => {
            draft.finds.push(`start ${query ?? ""}`);
          });
          if (query === "slow") yield* Deferred.await(release).pipe(Effect.uninterruptible);
          yield* state.change((draft) => {
            draft.finds.push(`end ${query ?? ""}`);
          });
          const items = [...notes]
            .filter(([, note]) => !query || note.title.includes(query))
            .map(([id, { title }]) => ({ id, title }));
          return { items: items.slice(0, limit), more: items.length > limit };
        }),
        describe: ({ id }) =>
          Effect.sync(() => {
            const note = notes.get(id);
            if (!note) return { gone: true as const };
            if (note.unreachable) throw new Error("Notes unreachable");
            return { title: note.title, status: "Saved" };
          }),
      }),
    ];
  }),
});
