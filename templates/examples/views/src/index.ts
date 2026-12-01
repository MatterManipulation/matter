import { defineQuark, implement, State, Windows } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { views } from "../ui/views.js";
import { readingService } from "./service.js";

/** What the views show. A quark of your own reads or keeps its entries; see the starter. */
const ENTRIES = [
  { id: "quarks", title: "What a quark is", note: "A small app inside Matter." },
  { id: "views", title: "A window's places", note: "Each view is a place an agent can open." },
  { id: "gluons", title: "Using another quark", note: "Only through its contract." },
];

export default defineQuark({
  services: [readingService],
  start: Effect.gen(function* () {
    const state = yield* State.memory(readingService.state, { entries: ENTRIES });
    return [
      implement(readingService, { state, open: ({ id }) => Windows.open(views.entry, { id }) }),
    ];
  }),
});
