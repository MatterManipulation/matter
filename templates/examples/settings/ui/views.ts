import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

/** The window's one place. */
export const views = defineViews({
  main: { title: "Keyed service", params: Schema.Struct({}) },
});
