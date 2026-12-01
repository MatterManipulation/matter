import { Agents, defineQuark, implement, Person, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { notesService } from "./service.js";
export default defineQuark({
  services: [notesService],
  start: Effect.gen(function* () {
    const state = yield* State.memory(notesService.state, { notes: [] });
    return [
      implement(notesService, {
        state,
        add: Effect.fn(function* ({ text }) {
          yield* Person.confirm({ title: `Add "${text}"?`, confirmLabel: "Add" });
          yield* state.change((draft) => {
            draft.notes.push(text);
          });
          return yield* state.get;
        }),
        engines: () =>
          Effect.map(Agents.engines, (all) =>
            all.map(({ id, name, fork, asksEveryTime }) => ({ id, name, fork, asksEveryTime })),
          ),
      }),
    ];
  }),
});
