import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

export const views = defineViews({
  list: { title: "Notes", params: Schema.Struct({}) },
  note: { title: "Note", params: Schema.Struct({ id: Schema.String }) },
  "pinned-note": { title: "Note", gluon: { place: "note" } },
});
