import { defineQuark, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { count } from "../../contract-provider/public/count.js";
import { Total } from "./service.js";

export default defineQuark({
  services: [Total],
  uses: [count.v1],
  start: Effect.gen(function* () {
    const provider = yield* count.v1;
    return [
      implement(Total, {
        read: () => provider.add({ by: 3 }).pipe(Effect.andThen(provider.read())),
      }),
    ];
  }),
});
