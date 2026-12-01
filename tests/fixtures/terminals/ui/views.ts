import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

export const views = defineViews({
  list: { title: "Terminals", params: Schema.Struct({}) },
  terminal: {
    title: "Terminal",
    params: Schema.Struct({ id: Schema.Int.check(Schema.isGreaterThan(0)) }),
  },
});
