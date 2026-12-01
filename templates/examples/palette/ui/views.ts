import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

/** A new window, as search opens the quark, starts at the list; a palette
 * entry opens one document. */
export const views = defineViews({
  documents: { title: "Documents", params: Schema.Struct({}) },
  document: {
    title: "Document",
    params: Schema.Struct({ id: Schema.String }),
    parent: "documents",
  },
});
