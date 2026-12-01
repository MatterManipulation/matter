import { defineQuark, implement, Quark, Secrets, Settings, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { Keyed, NoKey, settings } from "./service.js";

export default defineQuark({
  services: [Keyed],
  settings,
  start: Effect.gen(function* () {
    const secrets = yield* Secrets;
    const hasKey = Effect.map(secrets.get("key"), Option.isSome);
    const state = yield* State.memory(Keyed.state, { hasKey: yield* hasKey });
    // A key an agent asked the person for arrives here too.
    yield* Quark.background(
      secrets.changes.pipe(
        Stream.runForEach(() => Effect.flatMap(hasKey, (has) => state.set({ hasKey: has }))),
      ),
    );
    return [
      implement(Keyed, {
        state,
        forgetKey: Effect.fn(function* () {
          yield* secrets.remove("key");
          yield* state.set({ hasKey: false });
        }),
        request: Effect.fn(function* () {
          const key = yield* secrets.get("key");
          if (Option.isNone(key)) return yield* new NoKey({});
          // A real service receives Redacted.value(key.value) here; it never reaches the window.
          return yield* Settings.get(settings.reply);
        }),
      }),
    ];
  }),
});
