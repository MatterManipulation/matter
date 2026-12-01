import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

export const views = defineViews({
  main: { title: "Greeter", params: Schema.Struct({}) },
});
