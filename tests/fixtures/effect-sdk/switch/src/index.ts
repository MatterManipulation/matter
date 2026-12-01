import { defineQuark, implement, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Switch } from "./service.js";

export default defineQuark({
  services: [Switch],
  start: Effect.gen(function* () {
    const state = yield* State.stored(Switch.state, {
      file: "switch.json",
      initial: { on: false },
    });
    return [implement(Switch, { state, set: ({ on }) => state.set({ on }) })];
  }),
});
