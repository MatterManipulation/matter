import { defineService, gluonRefSchema } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const Name = defineService("name", {
  /** Holds the item the calling agent names. */
  hold: {
    input: { quark: Schema.String, kind: Schema.String, id: Schema.String },
    output: gluonRefSchema,
    tool: { title: "Hold an item", description: "Holds the item you name, of any quark." },
  },
});
