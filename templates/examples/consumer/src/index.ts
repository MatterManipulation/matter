// Counter's contract is the copy this quark carries in contracts/example-provider/: the provider's public/ folder, its package.json naming the owner (matterQuark), copied again when the provider's contract changes.
import { counter } from "@matter/example-provider/counter";
import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Tally } from "./service.js";

export default defineQuark({
  services: [Tally],
  uses: [counter.v1],
  start: Effect.gen(function* () {
    const count = yield* counter.v1;
    return [implement(Tally, { total: () => count.read() })];
  }),
});
