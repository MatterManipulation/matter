import { defineQuark, implement, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { counter } from "../public/counter.js";
import { Count } from "./service.js";

export default defineQuark({
  services: [Count, counter.v1],
  start: Effect.gen(function* () {
    const count = yield* State.memory(Count.state, { count: 0 });
    const read = Effect.map(count.get, (s) => s.count);
    return [
      implement(Count, { state: count }),
      implement(counter.v1, {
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
