import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

/** The window's one place, the list, which Matter's search opens. */
export const views = defineViews({
  list: { title: "List", params: Schema.Struct({}) },
});
