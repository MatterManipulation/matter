import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
export const views = defineViews({
  documents: { title: "Documents", params: Schema.Struct({}) },
  document: { title: "Document", params: Schema.Struct({ id: Schema.String }) },
});
