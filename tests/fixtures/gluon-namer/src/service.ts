import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

const ref = Schema.Struct({
  quark: Schema.Struct({ id: Schema.String, installation: Schema.String, title: Schema.String }),
  kind: Schema.String,
  id: Schema.String,
  title: Schema.String,
});

export const Name = defineService("name", {
  /** Holds the item the calling agent names. */
  hold: {
    input: { quark: Schema.String, kind: Schema.String, id: Schema.String },
    output: ref,
    tool: { title: "Hold an item", description: "Holds the item you name, of any quark." },
  },
});
