import { defineService } from "@matter/sdk";
import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Counter } from "../../provider/public/counter.js";

export const Tally = defineService("tally", {
  total: {
    output: Schema.Int,
    tool: { title: "Read the total", description: "Counter's count now.", read: true },
  },
});

export default defineQuark({
  uses: [Counter.v1],
  services: [Tally],
  start: Effect.gen(function* () {
    // Never waits: calls fail DEPENDENCY_UNAVAILABLE until the provider connects.
    const counter = yield* Counter.v1;
    return [implement(Tally, { total: () => counter.read() })];
  }),
});
