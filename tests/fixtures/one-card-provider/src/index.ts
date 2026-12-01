import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Provider } from "../public/index.js";
export default defineQuark({
  services: [Provider.v1],
  start: Effect.sync(() => {
    let count = 0;
    return [implement(Provider.v1, { increment: () => Effect.sync(() => ++count) })];
  }),
});
