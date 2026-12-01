import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

export const views = defineViews({
  list: { title: "Notes", params: Schema.Struct({}) },
});
