import { defineQuark, Gluons, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { shelf } from "../public/shelf.js";

const Items = Gluons.of("shelf-item");

/** An item's id names it, so it is the same after a restart; an id that
 * starts with "gone" is an item that isn't there any more. */
export default defineQuark({
  services: [shelf.v1, Items],
  start: Effect.succeed([
    implement(shelf.v1, { put: ({ name }) => Effect.succeed({ id: `item-${name}` }) }),
    implement(Items, {
      find: () => Effect.succeed({ items: [], more: false }),
      describe: ({ id }) =>
        Effect.succeed(id.startsWith("gone") ? { gone: true as const } : { title: `Item ${id}` }),
    }),
  ]),
});
