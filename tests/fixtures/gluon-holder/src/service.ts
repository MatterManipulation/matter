import { defineService, gluonRefSchema } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Hold = defineService("hold", {
  /** Puts an item on the shelf and holds it. */
  put: { input: { name: Schema.String }, output: gluonRefSchema },
  /** Holds an item of `kind` by its id. */
  hold: { input: { kind: Schema.String, id: Schema.String }, output: gluonRefSchema },
  /** Asks for an item of a provider it doesn't use: answers why it can't. */
  stray: { input: { id: Schema.String }, output: Schema.String },
});
