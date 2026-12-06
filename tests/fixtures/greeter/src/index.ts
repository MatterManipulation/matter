import { Call, defineQuark, implement, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { GREETED_MOST, Greeter } from "./service.js";

export default defineQuark({
  services: [Greeter],
  start: Effect.gen(function* () {
    const state = yield* State.stored(Greeter.state, {
      file: "greeter.json",
      initial: { greeting: "Hello", greeted: [] },
    });
    return [
      implement(Greeter, {
        state,
        screenshot: Effect.fn(function* () {
          yield* Call.attach(
            { text: "caption" },
            { image: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), mimeType: "image/png" },
            {
              image: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]),
              mimeType: "image/png",
              audience: "agent",
            },
          );
          return "value";
        }),
        unknownGluon: () => Call.attach({ gluon: { kind: "missing", id: "one" } }),
        greet: Effect.fn("Greeter.greet")(function* ({ name }) {
          yield* state.change((draft) => {
            draft.greeted = [name, ...draft.greeted.filter((each) => each !== name)].slice(
              0,
              GREETED_MOST,
            );
          });
          const { greeting } = yield* state.get;
          return `${greeting}, ${name}!`;
        }),
      }),
    ];
  }),
});
