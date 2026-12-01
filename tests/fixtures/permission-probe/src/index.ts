import { defineQuark, implement, Person, State } from "@matter/sdk/backend";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { Probe } from "./service.js";

export default defineQuark({
  services: [Probe],
  start: Effect.gen(function* () {
    const entered = yield* State.memory(Probe.entered, { value: false });
    const released = yield* Deferred.make<void>();
    return [
      implement(Probe, {
        entered,
        hold: Effect.fn(function* ({ confirm }) {
          yield* entered.set({ value: true });
          yield* Deferred.await(released);
          if (confirm) yield* Person.confirm({ title: "Continue?", confirmLabel: "Continue" });
          return "done";
        }),
        release: () => Deferred.succeed(released, undefined).pipe(Effect.asVoid),
      }),
    ];
  }),
});
