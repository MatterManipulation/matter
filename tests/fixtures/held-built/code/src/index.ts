import { defineQuark, Gluons, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";

const Pinned = Gluons.of("pinned");

/** Offers its pinned threads as gluons, each named by its id. */
export default defineQuark({
  services: [Pinned],
  start: Effect.succeed([
    implement(Pinned, {
      find: () => Effect.succeed({ items: [], more: false }),
      describe: ({ id }) => Effect.succeed({ title: `Pinned ${id}` }),
    }),
  ]),
});
