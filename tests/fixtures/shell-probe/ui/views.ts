import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

export const views = defineViews({
  // A new window opens here, with no params.
  runs: { title: "Runs", params: Schema.Struct({}) },
  ran: { title: "Ran", params: Schema.Struct({ code: Schema.String, folder: Schema.String }) },
});
