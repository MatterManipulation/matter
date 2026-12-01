import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

export const views = defineViews({
  shelf: { title: "Shelf", params: Schema.Struct({}) },
  item: { title: "Item", params: Schema.Struct({ id: Schema.String }) },
  "shelf-item": { title: "Item", gluon: { place: "item" } },
});
