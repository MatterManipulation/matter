import { defineQuark, Gluons, implement } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { count } from "../../contract-provider/public/count.js";
import { shelf } from "../../gluon-provider/public/shelf.js";
import { Hold } from "./service.js";

export default defineQuark({
  services: [Hold],
  uses: [shelf.v1],
  start: Effect.gen(function* () {
    const items = yield* shelf.v1;
    return [
      implement(Hold, {
        put: ({ name }) =>
          items
            .put({ name })
            .pipe(Effect.flatMap(({ id }) => Gluons.ref(shelf.v1, "shelf-item", id))),
        hold: ({ kind, id }) => Gluons.ref(shelf.v1, kind, id),
        // Past the types and with the version provided here, as a quark's
        // code can be: only main is left to refuse it.
        stray: ({ id }) =>
          Gluons.ref(count.v1 as unknown as typeof shelf.v1, "shelf-item", id).pipe(
            Effect.provideService(count.v1 as unknown as Context.Service<never, object>, {}),
            Effect.map(() => "held"),
            Effect.catchCause((cause) =>
              Effect.succeed(String((Cause.squash(cause) as { message?: unknown }).message)),
            ),
          ),
      }),
    ];
  }),
});
