import { defineService } from "@matter/sdk";
import { defineQuark, implement, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Counter } from "../public/counter.js";

/** Its count, as its own window draws it. */
export const Count = defineService("count", { state: Schema.Struct({ count: Schema.Int }) });

export default defineQuark({
  services: [Counter.v1, Count],
  start: Effect.gen(function* () {
    const count = yield* State.stored(Count.state, { file: "count.json", initial: { count: 0 } });
    const read = Effect.map(count.get, (s) => s.count);
    return [
      implement(Count, { state: count }),
      implement(Counter.v1, {
        read: () => read,
        add: ({ by }) =>
          count
            .change((draft) => {
              draft.count += by;
            })
            .pipe(Effect.andThen(read)),
      }),
    ];
  }),
});
