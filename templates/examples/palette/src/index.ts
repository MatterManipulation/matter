import { defineQuark, implement, Palette, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { views } from "../ui/views.js";
import { Documents } from "./service.js";

export default defineQuark({
  services: [Documents],
  start: Effect.gen(function* () {
    const state = yield* State.memory(Documents.state, { archived: false });
    yield* Palette.publish([
      {
        id: "document:welcome",
        title: "Welcome",
        kind: "Document",
        detail: "Getting started",
        target: Palette.open(views.document, { id: "welcome" }),
        actions: [
          { id: "archive", title: "Archive", target: Palette.run(Documents.archive, undefined) },
        ],
      },
    ]);
    return [
      implement(Documents, {
        state,
        archive: Effect.fn(function* () {
          yield* state.set({ archived: true });
          yield* Palette.publish([]);
        }),
      }),
    ];
  }),
});
