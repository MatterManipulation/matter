import { defineQuark, implement, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Counter, commands } from "./service.js";

export default defineQuark({
  services: [Counter],
  commands,
  start: Effect.gen(function* () {
    const value = yield* State.memory(Counter.value, 0);
    return [
      implement(Counter, {
        value,
        increment: Effect.fn(function* () {
          yield* value.set((yield* value.get) + 1);
        }),
      }),
    ];
  }),
});
