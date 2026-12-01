import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

const ref = Schema.Struct({
  quark: Schema.Struct({ id: Schema.String, installation: Schema.String, title: Schema.String }),
  kind: Schema.String,
  id: Schema.String,
  title: Schema.String,
});

export const Hold = defineService("hold", {
  /** Puts an item on the shelf and holds it. */
  put: { input: { name: Schema.String }, output: ref },
  /** Holds an item of `kind` by its id. */
  hold: { input: { kind: Schema.String, id: Schema.String }, output: ref },
  /** Asks for an item of a provider it doesn't use: answers why it can't. */
  stray: { input: { id: Schema.String }, output: Schema.String },
});
