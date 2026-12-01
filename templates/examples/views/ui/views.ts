import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

/** The window's places. A new window opens at the first, with no params, so
 * its params are optional. An agent opens one with matter_window_open, its
 * params checked against these schemas before anything opens. */
export const views = defineViews({
  list: { title: "Reading list", params: Schema.Struct({}) },
  entry: { title: "Entry", params: Schema.Struct({ id: Schema.String }) },
});
