import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

/** Its own view `terminals` has the name of Terminal's, as two quarks' views may. */
export const views = defineViews({
  thread: {
    title: "Thread",
    params: Schema.Struct({ terminal: Schema.optionalKey(Schema.String) }),
  },
  terminals: { title: "Terminals in use", params: Schema.Struct({}) },
  pin: { title: "Pinned thread", params: Schema.Struct({ id: Schema.String }) },
  pinned: { title: "Pinned thread", gluon: { place: "pin" } },
});
