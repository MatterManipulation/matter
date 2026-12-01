import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

const id = { id: Schema.String };
export const notesService = defineService("workspace", {
  state: Schema.Struct({ finds: Schema.Array(Schema.String) }),
  add: {
    input: { title: Schema.String },
    output: Schema.Struct(id),
    tool: { title: "Add", description: "Adds a note." },
  },
  rename: { input: { ...id, title: Schema.String } },
  touch: { input: id },
  unreachable: { input: id },
  remove: { input: id },
  renameAll: { input: { suffix: Schema.String } },
  finds: { output: Schema.Array(Schema.String) },
  release: {},
});
