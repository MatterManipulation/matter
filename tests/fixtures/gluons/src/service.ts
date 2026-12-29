import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

const id = { id: Schema.String };
export const notesService = defineService("workspace", {
  add: {
    input: { title: Schema.String },
    output: Schema.Struct(id),
    tool: { title: "Add", description: "Adds a note." },
  },
  rename: { input: { ...id, title: Schema.String } },
  unreachable: { input: id },
  release: {},
});
