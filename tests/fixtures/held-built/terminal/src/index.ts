import { defineQuark, Gluons, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";

const Terminals = Gluons.of("terminal");

/** Offers its terminals as gluons, each named by its id. */
export default defineQuark({
  services: [Terminals],
  start: Effect.succeed([
    implement(Terminals, {
      find: () => Effect.succeed({ items: [], more: false }),
      describe: ({ id }) => Effect.succeed({ title: `Terminal ${id}` }),
    }),
  ]),
});
